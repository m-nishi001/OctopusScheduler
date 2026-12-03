/**
 * Worker の HTTP API(`POST /rpc`、`PUT` / `GET /blobs/<module>/<hash>`)のクライアント。
 * やり直し(回数の上限 429・通信の失敗・5xx)は、このファイルの `send` の1か所だけで行う。
 * 429 の例外は外に出さない(呼び出し側の `mapPool` と二重にやり直さないため)。
 * パスワードとトークンは、例外の文にも表示にも出さない。
 */
import { wrapWithAuth } from "../../packages/infrastructures/src/interfaces/auth-envelope";

/** 429 でやり直す最大の回数(1つの要求あたり)。 */
export const MAX_RATE_LIMIT_RETRIES = 5;
/** `Retry-After` が無い・読めないときに待つ秒数。 */
export const DEFAULT_RATE_LIMIT_WAIT_S = 60;
/** 1回に待つ秒数の上限。 */
export const MAX_RATE_LIMIT_WAIT_S = 120;
/** 通信の失敗と 5xx で、やり直すまでに待つ時間(ms)。この回数だけやり直す。 */
export const TRANSIENT_DELAYS_MS: readonly number[] = [1000, 2000];
/** `PUT /blobs` を同時に走らせる数の上限。 */
export const MAX_PARALLEL_BLOB_PUTS = 4;

const TIMEOUT_MS = 180_000;
/** ログアウトを待つ時間の上限。終了を長引かせない。 */
const LOGOUT_TIMEOUT_MS = 10_000;

export const RATE_LIMIT_EXHAUSTED_MESSAGE = "回数の上限が続いています。数分おいて、管理画面を閉じてからもう一度実行してください";
export const UNREACHABLE_MESSAGE = "アプリ URL に接続できません。先にアプリ側の環境構築・デプロイを実行してください";

/** ログインしていない・セッションが無効。残りの投入も失敗するので、全体を中止する。 */
export class AuthError extends Error {}
/** ID かパスワードが違う。同じ入力を送り直さない(続けて間違えるとロックされる)。 */
export class InvalidCredentialsError extends Error {}
/** 失敗が続いてロックされている。 */
export class LoginLockedError extends Error {}

export interface RemoteClientOptions {
  /** {@link normalizeAppUrl} を通した URL。 */
  baseUrl: string;
  /** ログイン済みのトークン(ブラウザの直接反映で、ログインを別の呼び出しで済ませているとき)。 */
  token?: string;
  fetch?: typeof globalThis.fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** 待っていることの表示。 */
  log?: (message: string) => void;
}

export interface LoginMember {
  id: string;
  name: string;
  isAdmin?: boolean;
}

type Verdict<T> = { value: T } | { retry: Error };

interface RpcBody {
  status?: string;
  data?: unknown;
  message?: string;
  retryable?: boolean;
}

const parseBody = (text: string): RpcBody | null => {
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === "object" ? (value as RpcBody) : null;
  } catch {
    return null;
  }
};

/** 同時に走らせる数を絞る。 */
function limiter(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (task) => {
    if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
    try {
      return await task();
    } finally {
      // 待っている人がいれば、枠をそのまま渡す
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

/** Worker の API クライアントを作る。 */
export function createRemoteClient(options: RemoteClientOptions) {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => undefined);
  const putSlot = limiter(MAX_PARALLEL_BLOB_PUTS);
  let token: string | null = options.token ?? null;
  let authFailed = false;
  /** 429 を受けたあと、この時刻まではどの要求も始めない。 */
  let pausedUntil = 0;

  const waitForGate = async (): Promise<void> => {
    for (let wait = pausedUntil - now(); wait > 0; wait = pausedUntil - now()) await sleep(wait);
  };

  const unauthorized = (): AuthError => {
    authFailed = true;
    return new AuthError("ログインが切れたか、管理者の権限がありません。もう一度実行してください");
  };

  /** 1つの要求を送る。`judge` が `retry` を返すか、通信に失敗したときは、少し待ってやり直す。 */
  async function send<T>(path: string, init: RequestInit, judge: (res: Response) => Promise<Verdict<T>>): Promise<T> {
    let limited = 0;
    let failed = 0;
    for (;;) {
      await waitForGate();
      let res: Response | null = null;
      let failure: Error;
      try {
        res = await fetchImpl(`${options.baseUrl}${path}`, { ...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch (e) {
        const cause = (e as { cause?: { code?: string } }).cause?.code;
        failure = new Error(`通信に失敗しました(${cause ?? (e as Error).message})`);
      }
      if (res?.status === 429) {
        await res.arrayBuffer().catch(() => undefined);
        if (limited >= MAX_RATE_LIMIT_RETRIES) throw new Error(RATE_LIMIT_EXHAUSTED_MESSAGE);
        limited++;
        const header = Number(res.headers.get("Retry-After"));
        const seconds = Math.min(Number.isFinite(header) && header > 0 ? header : DEFAULT_RATE_LIMIT_WAIT_S, MAX_RATE_LIMIT_WAIT_S);
        pausedUntil = Math.max(pausedUntil, now() + seconds * 1000);
        log(`アクセスが集中したため、${seconds} 秒待ってから続けます（${limited}/${MAX_RATE_LIMIT_RETRIES} 回目）`);
        continue;
      }
      if (res) {
        try {
          const verdict = await judge(res);
          if ("value" in verdict) return verdict.value;
          failure = verdict.retry;
        } catch (e) {
          // 本文を読んでいる途中で切れたのは、通信の失敗
          if (!(e instanceof TypeError || (e as Error).name === "TimeoutError")) throw e;
          failure = new Error(`通信に失敗しました(${(e as Error).message})`);
        }
      }
      if (failed >= TRANSIENT_DELAYS_MS.length) throw failure!;
      await sleep(TRANSIENT_DELAYS_MS[failed++]);
    }
  }

  async function call<T>(name: string, args: unknown, login: boolean): Promise<T> {
    const body = JSON.stringify({ name, args: login ? args : wrapWithAuth(token, args) });
    return send<T>("/rpc", { method: "POST", headers: { "Content-Type": "application/json" }, body }, async (res) => {
      const parsed = parseBody(await res.text());
      if (res.status === 401) throw unauthorized();
      if (res.status >= 500) return { retry: new Error(`${name}: HTTP ${res.status} ${parsed?.message ?? ""}`.trim()) };
      if (!res.ok) throw new Error(`${name}: HTTP ${res.status} ${parsed?.message ?? ""}`.trim());
      if (!parsed) return { retry: new Error(`${name}: 応答を読めません`) };
      if (parsed.status === "success") return { value: parsed.data as T };
      const message = parsed.message ?? "失敗しました";
      if (!login && message === "Unauthorized") throw unauthorized();
      if (parsed.retryable === false) {
        if (login && message === "Invalid id or password") throw new InvalidCredentialsError(message);
        if (login && message.startsWith("Too many failed attempts")) throw new LoginLockedError(message);
        throw new Error(`${name}: ${message}`);
      }
      return { retry: new Error(`${name}: ${message}`) };
    });
  }

  const blobPath = (module: string, hash: string): string => `/blobs/${encodeURIComponent(module)}/${encodeURIComponent(hash)}`;
  const authHeader = (): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});

  return {
    /** ログイン後のトークン。 */
    get token(): string | null {
      return token;
    },

    /** 認証エラーが一度でも起きたか。 */
    get authFailed(): boolean {
      return authFailed;
    },

    /** ログインの前の疎通の確認。 */
    async checkReachable(): Promise<void> {
      try {
        await send("/", { method: "GET" }, async (res): Promise<Verdict<true>> => {
          await res.arrayBuffer();
          if (res.ok) return { value: true };
          const error = new Error(`HTTP ${res.status}`);
          if (res.status >= 500) return { retry: error };
          throw error;
        });
      } catch (e) {
        throw new Error(`${UNREACHABLE_MESSAGE}(${(e as Error).message})`);
      }
    },

    /** ログインして、以降の要求にトークンを付ける。 */
    async login(id: string, password: string): Promise<LoginMember> {
      const result = await call<{ token: string; member: LoginMember }>("accounts_login", { id, password }, true);
      token = result.token;
      return result.member;
    },

    /**
     * ログインしていれば、セッションを終える(残すと、実行のたびに同じ管理者の古いセッションが押し出される)。
     * 後始末なので、失敗しても例外にせず、やり直しも 429 の待ちもしない。
     */
    async logout(): Promise<void> {
      if (!token) return;
      const ended = token;
      token = null;
      try {
        const res = await fetchImpl(`${options.baseUrl}/rpc`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "accounts_logout", args: { token: ended } }),
          redirect: "manual",
          signal: AbortSignal.timeout(LOGOUT_TIMEOUT_MS),
        });
        await res.arrayBuffer();
      } catch {
        // 残ったセッションは期限で失効する
      }
    },

    /** ログイン済みの RPC。 */
    rpc<T = unknown>(name: string, args?: unknown): Promise<T> {
      return call<T>(name, args, false);
    },

    /** ファイルをバイナリのまま上げる。 */
    putBlob(module: string, hash: string, blob: Blob): Promise<void> {
      return putSlot(async () => {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        await send<true>(
          blobPath(module, hash),
          { method: "PUT", headers: { ...authHeader(), "Content-Type": blob.type || "application/octet-stream" }, body: bytes },
          async (res) => {
            const text = await res.text();
            if (res.ok) return { value: true };
            if (res.status === 401) throw unauthorized();
            const error = new Error(`ファイルの送信に失敗しました(HTTP ${res.status} ${text.slice(0, 200)})`);
            if (res.status >= 500) return { retry: error };
            throw error;
          }
        );
      });
    },

    /** ファイルを取る。サーバーに無ければ null。 */
    getBlob(module: string, hash: string): Promise<Blob | null> {
      return send<Blob | null>(blobPath(module, hash), { method: "GET", headers: authHeader() }, async (res) => {
        const bytes = await res.arrayBuffer();
        if (res.ok) return { value: new Blob([bytes], { type: res.headers.get("Content-Type") ?? "" }) };
        if (res.status === 404) return { value: null };
        if (res.status === 401) throw unauthorized();
        const error = new Error(`ファイルの取得に失敗しました(HTTP ${res.status})`);
        if (res.status >= 500) return { retry: error };
        throw error;
      });
    },
  };
}

export type RemoteClient = ReturnType<typeof createRemoteClient>;
