/**
 * 1端末ぶんのセッション接続。入室・リロード復帰・更新の購読・コマンド発行・状態公開を担う。
 *
 * フレームワーク非依存(Vue からは use-session-connection.ts で購読する)。
 * 更新の受け取り方は SessionTransport に任せるので、ポーリングでも WebSocket でも同じ。
 *
 * 保証:
 *   - ホストのコマンド適用は seq 順・1回だけ(リロードしても二重適用しない。適用済み seq を永続化)
 *   - 古すぎるコマンド(maxCommandAgeMs 超)はホストでは適用せず破棄する(リロード中に溜まった操作の暴走防止)
 *   - コマンド発行は通信失敗時に同じ requestId で再送する(サーバ側で重複排除される)
 *   - 状態公開は最新のものだけ送る(連続更新を間引く)
 */
import type { SessionHubApi } from "../../server/session-hub-api-contract";
import type { DataCategory } from "../../shared/ws-protocol";
import { parseHubErrorCode } from "../../shared/hub-error";
import type { HubErrorCode } from "../../shared/hub-error";
import type {
  GetAnswersResult,
  RemoveAnswerResult,
  ListParticipantsResult,
  OpenRoundResult,
  DiscardRoundResult,
  RoundOption,
  RoundSummary,
  SubmitAnswerResult,
  IssueCommandResult,
  JoinOperatorArgs,
  JoinResult,
  PollArgs,
  PollResult,
} from "../../shared/protocol";
import type { JackpotDrawInput, JackpotSkipInput, JackpotPlan, JackpotPlanInput, JackpotState, QuizRoundResult, ResultsView } from "../../shared/results";
import type {
  ClientInput,
  Command,
  DeviceRole,
  PresenceView,
  RoomState,
  SessionInfo,
} from "../../shared/session-types";
import {
  clearCredentials,
  loadCredentials,
  saveCredentials,
} from "./device-store";
import type { DeviceStore, StoredCredentials } from "./device-store";
import { TransportUnavailableError } from "./transport";
import type { SessionTransport, TransportSource } from "./transport";

export type ConnectionPhase =
  | "idle"
  | "joining"
  | "connected"
  /** 通信失敗が続いている(再試行中)。 */
  | "reconnecting"
  /** セッションが終了/期限切れ/存在しない。 */
  | "ended"
  /** 端末の認証が無効(入室し直しが必要)。 */
  | "unauthorized"
  /** ホストを別の端末に引き継がれた(この端末はもうコマンドを適用しない)。 */
  | "replaced";

export interface ConnectionState {
  phase: ConnectionPhase;
  role: DeviceRole | null;
  session: SessionInfo | null;
  deviceId: string | null;
  roomState: RoomState | null;
  presence: PresenceView | null;
  headSeq: number;
  /** 運営端末にだけ届く、回答ラウンドの進行(回答数など)。 */
  round: RoundSummary | null;
  /** 管理端末のコンソール表示用の直近コマンド(新しいものが後ろ)。 */
  recentCommands: Command[];
  failureCount: number;
  lastError: string | null;
  lastErrorCode: HubErrorCode | null;
  /** サーバ時刻 - 端末時刻(ms)。締切の表示を端末時計のずれに依存させないために使う。 */
  serverOffsetMs: number;
  /** 古すぎて適用しなかったコマンドの累計(ホスト)。 */
  skippedCommands: number;
}

export interface ConnectionOptions {
  api: SessionHubApi;
  store: DeviceStore;
  transport: SessionTransport;
  now?: () => number;
  newRequestId?: () => string;
  /** ホスト(副ホストを含む)で、これより古いコマンドは適用しない。 */
  maxCommandAgeMs?: number;
  /** issue の通信失敗時の再送回数。 */
  issueRetries?: number;
  issueRetryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const RECENT_COMMANDS_LIMIT = 30;
/** 状態の公開に失敗したときの再試行の待ち時間（最初の値と上限）。 */
const PUBLISH_RETRY_BASE_MS = 1_000;
const PUBLISH_RETRY_MAX_MS = 10_000;
const FATAL_CODES: ReadonlySet<HubErrorCode> = new Set(["SESSION_CLOSED", "SESSION_NOT_FOUND", "DEVICE_UNAUTHORIZED"]);

/** 届いたコマンドを自分の画面に適用する役割(主ホストと副ホスト)。適用済みの seq はリロードを跨いで保持する。 */
const appliesCommands = (role: DeviceRole): boolean => role === "host" || role === "mirror";

const defaultRequestId = (): string =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 10)}`;

function errorInfo(error: unknown): { message: string; code: HubErrorCode | null } {
  const message = error instanceof Error ? error.message : String(error);
  return { message, code: parseHubErrorCode(message) };
}

/**
 * セッションへの接続1つの状態機械。入室・復帰・更新の受信・コマンド発行・状態公開と、切断時の再接続を扱う。
 * 画面は `state`(購読できる状態)だけを見ればよい。転送方式(WebSocket / ポーリング)は差し替えられる。
 */
export class SessionConnection implements TransportSource {
  private current: ConnectionState = {
    phase: "idle",
    role: null,
    session: null,
    deviceId: null,
    roomState: null,
    presence: null,
    headSeq: 0,
    round: null,
    recentCommands: [],
    failureCount: 0,
    lastError: null,
    lastErrorCode: null,
    serverOffsetMs: 0,
    skippedCommands: 0,
  };
  private listeners = new Set<(state: ConnectionState) => void>();
  private dataUpdatedListeners = new Set<(categories: DataCategory[]) => void>();
  private commandHandler: ((command: Command) => void | Promise<void>) | null = null;

  private updateChain: Promise<void> = Promise.resolve();
  private readonly pendingDeviceIds = new Map<string, string>();
  private creds: StoredCredentials | null = null;
  private sinceSeq = 0;
  private stateVersion = 0;

  private publishing = false;
  /** 公開の再試行の予約と、連続して失敗した回数（待ち時間を延ばすため）。 */
  private publishRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private publishFailures = 0;
  private pendingPublish: { data: Record<string, unknown>; clientInput: ClientInput[] } | null = null;
  private publishWaiters: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];

  private readonly now: () => number;
  private readonly newRequestId: () => string;
  private readonly maxCommandAgeMs: number;
  private readonly issueRetries: number;
  private readonly issueRetryDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly opts: ConnectionOptions) {
    this.now = opts.now ?? (() => Date.now());
    this.newRequestId = opts.newRequestId ?? defaultRequestId;
    this.maxCommandAgeMs = opts.maxCommandAgeMs ?? 30_000;
    this.issueRetries = opts.issueRetries ?? 2;
    this.issueRetryDelayMs = opts.issueRetryDelayMs ?? 500;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  get state(): ConnectionState {
    return this.current;
  }

  /**
   * この端末が入室している(復帰しようとしている)セッションのID。`state.session` と違い、復帰を始めた直後
   * (サーバーの返事の前)から分かる。入室していなければ null。
   */
  get joinedSessionId(): string | null {
    return this.creds?.sessionId ?? null;
  }

  subscribe(listener: (state: ConnectionState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** サーバーの「データが更新された」通知(WebSocket)を購読する。戻り値は購読解除の関数。 */
  subscribeDataUpdated(listener: (categories: DataCategory[]) => void): () => void {
    this.dataUpdatedListeners.add(listener);
    return () => this.dataUpdatedListeners.delete(listener);
  }

  /** TransportSource: 更新通知を購読者へ流す。1つの購読者の例外は他へ影響させない。 */
  onDataUpdated(categories: DataCategory[]): void {
    for (const l of [...this.dataUpdatedListeners]) {
      try {
        l(categories);
      } catch (error) {
        console.warn("dataUpdated の購読者で例外", error);
      }
    }
  }

  /** ホスト端末: コマンドの適用処理を登録する。seq 順に1件ずつ、完了を待って呼ばれる。 */
  onCommand(handler: (command: Command) => void | Promise<void>): void {
    this.commandHandler = handler;
  }

  private set(patch: Partial<ConnectionState>): void {
    this.current = { ...this.current, ...patch };
    for (const l of [...this.listeners]) l(this.current);
  }

  // ---- 入室 ----

  async joinOperator(args: Omit<JoinOperatorArgs, "deviceId">): Promise<JoinResult> {
    this.set({ phase: "joining", lastError: null, lastErrorCode: null });
    const stored = loadCredentials(this.opts.store, args.role);
    // 端末IDは自分で採番して送る。入室の応答が失われて再送しても、サーバは同じ端末として扱う。
    // 失敗した入室の再試行でも同じIDを使い続けるため、成功するまでインスタンス内に保持する。
    const pendingKey = `${args.sessionId}:${args.role}`;
    const deviceId =
      stored && stored.sessionId === args.sessionId
        ? stored.deviceId
        : this.pendingDeviceIds.get(pendingKey) ?? this.newRequestId();
    this.pendingDeviceIds.set(pendingKey, deviceId);
    try {
      const result = await this.opts.api.joinOperator({ ...args, deviceId });
      this.pendingDeviceIds.delete(pendingKey);
      this.adopt(result, args.label, stored?.sessionId === args.sessionId && stored.deviceId === result.deviceId ? stored.appliedSeq : undefined);
      return result;
    } catch (error) {
      this.failJoin(error);
      throw error;
    }
  }

  /**
   * ログイン済みの参加者として、ポータル公開中のセッションに入る。
   * メンバーはサーバーがログインから決める。保存済みの入室情報があれば同じ端末として復帰を試みる
   * (別のメンバーの情報ならサーバーが新しい端末として扱う)。
   */
  async joinPortal(): Promise<JoinResult> {
    this.set({ phase: "joining", lastError: null, lastErrorCode: null });
    const stored = loadCredentials(this.opts.store, "client");
    try {
      const result = await this.opts.api.joinPortal({ deviceId: stored?.deviceId, token: stored?.token });
      this.adopt(result, "");
      return result;
    } catch (error) {
      this.failJoin(error);
      throw error;
    }
  }

  /**
   * 保存済みの入室情報から復帰する(リロード後)。最初の取得で認証を確かめ、
   * 無効なら 'unauthorized' になる。復帰できる情報が無ければ false。
   */
  resume(role: DeviceRole): boolean {
    const stored = loadCredentials(this.opts.store, role);
    if (!stored) return false;
    this.creds = stored;
    this.sinceSeq = stored.appliedSeq;
    this.stateVersion = 0;
    this.set({
      phase: "joining",
      role: stored.role,
      deviceId: stored.deviceId,
      headSeq: 0,
      lastError: null,
      lastErrorCode: null,
    });
    this.opts.transport.start(this);
    return true;
  }

  private adopt(result: JoinResult, label: string, storedAppliedSeq?: number): void {
    const role = result.role;
    // ホストが新規入室したときは、過去のコマンドを再生しない(現在の head から始める)。
    // リロード復帰で適用済み seq が残っている場合はそこから続ける。
    const startSeq = appliesCommands(role) ? storedAppliedSeq ?? result.head.seq : result.head.seq;
    // 1つのタブは、主ホストか副ホストのどちらか一方。前の役割の入室情報は消す(リロードで前の役割に戻らないように)
    if (role === "host") clearCredentials(this.opts.store, "mirror");
    if (role === "mirror") clearCredentials(this.opts.store, "host");
    this.creds = {
      sessionId: result.session.id,
      deviceId: result.deviceId,
      token: result.token,
      role,
      label,
      appliedSeq: startSeq,
    };
    saveCredentials(this.opts.store, this.creds);
    this.sinceSeq = startSeq;
    this.stateVersion = 0;
    this.set({
      phase: "connected",
      role,
      session: result.session,
      deviceId: result.deviceId,
      headSeq: result.head.seq,
      roomState: result.state ?? null,
      presence: null,
      recentCommands: [],
      failureCount: 0,
      lastError: null,
      lastErrorCode: null,
    });
    this.opts.transport.start(this);
  }

  private failJoin(error: unknown): void {
    const { message, code } = errorInfo(error);
    this.set({ phase: "idle", lastError: message, lastErrorCode: code });
  }

  /** 退室する。保存済みの入室情報も消す(次回は新規入室になる)。 */
  leave(): void {
    this.cancelPublishRetry();
    this.opts.transport.stop();
    if (this.creds) clearCredentials(this.opts.store, this.creds.role);
    this.creds = null;
    this.set({ phase: "idle", role: null, session: null, deviceId: null, roomState: null, presence: null });
  }

  /** 画面を閉じるとき。入室情報は残す(リロード復帰のため)。 */
  dispose(): void {
    this.cancelPublishRetry();
    this.opts.transport.stop();
    this.listeners.clear();
    this.dataUpdatedListeners.clear();
  }

  setVisible(visible: boolean): void {
    this.opts.transport.setVisible(visible);
  }

  // ---- TransportSource ----

  buildPollArgs(): PollArgs {
    const c = this.creds;
    if (!c) throw new Error("not joined");
    return {
      sessionId: c.sessionId,
      deviceId: c.deviceId,
      token: c.token,
      sinceSeq: this.sinceSeq,
      stateVersion: this.stateVersion,
      ackSeq: c.role === "host" ? this.sinceSeq : undefined,
    };
  }

  /**
   * 更新の適用は必ず直列に行う。WebSocket では更新が連続して届くため、先のコマンドの適用中に
   * 次の更新を適用し始めると、コマンドの実行順が崩れる。
   */
  onUpdate(result: PollResult): Promise<void> {
    const run = this.updateChain.then(() => this.applyUpdate(result));
    this.updateChain = run.catch(() => undefined);
    return run;
  }

  private async applyUpdate(result: PollResult): Promise<void> {
    const c = this.creds;
    if (!c) return;

    // 別の端末にホストを引き継がれた。二重に演出が走らないよう、これ以降コマンドは適用せず停止する。
    if (c.role === "host" && result.session.hostDeviceId && result.session.hostDeviceId !== c.deviceId) {
      this.opts.transport.stop();
      clearCredentials(this.opts.store, "host");
      this.rejectPublishWaiters(new Error("[NOT_HOST] 別のホスト端末に引き継がれました"));
      this.set({ phase: "replaced", session: result.session, presence: result.presence, lastError: null, lastErrorCode: null });
      return;
    }

    const localNow = this.now();
    const serverOffsetMs = result.serverTimeMs - localNow;

    let skipped = this.current.skippedCommands;
    if (result.resync) {
      // 取りこぼし: 溜まっていた分は適用せず、現在の head と状態に追従する。
      this.sinceSeq = result.head.seq;
    } else if (appliesCommands(c.role)) {
      for (const cmd of [...result.commands].sort((a, b) => a.seq - b.seq)) {
        if (cmd.seq <= this.sinceSeq) continue;
        const age = result.serverTimeMs - cmd.atMs;
        if (age > this.maxCommandAgeMs) {
          skipped++;
        } else if (this.commandHandler) {
          try {
            await this.commandHandler(cmd);
          } catch {
            // 適用に失敗しても同じコマンドを繰り返さない(二重実行より取りこぼしを選ぶ)
          }
        }
        this.sinceSeq = cmd.seq;
        this.persistApplied();
      }
    } else {
      for (const cmd of result.commands) if (cmd.seq > this.sinceSeq) this.sinceSeq = cmd.seq;
    }
    if (c.role === "client") this.sinceSeq = result.head.seq;

    let recent = this.current.recentCommands;
    if (result.commands.length > 0 && c.role === "admin") {
      const known = new Set(recent.map((r) => r.seq));
      recent = [...recent, ...result.commands.filter((x) => !known.has(x.seq))].slice(-RECENT_COMMANDS_LIMIT);
    }

    if (result.state) this.stateVersion = result.state.version;
    this.persistApplied();

    this.set({
      phase: result.session.status === "closed" ? "ended" : "connected",
      session: result.session,
      headSeq: result.head.seq,
      roomState: result.state ?? this.current.roomState,
      presence: result.presence,
      round: result.round,
      recentCommands: recent,
      failureCount: 0,
      lastError: null,
      lastErrorCode: null,
      serverOffsetMs,
      skippedCommands: skipped,
    });
    if (result.session.status === "closed") this.opts.transport.stop();
    await this.flushPendingPublish();
  }

  onError(error: unknown, consecutiveFailures: number): "retry" | "stop" {
    const { message, code } = errorInfo(error);
    if (code && FATAL_CODES.has(code)) {
      this.set({
        phase: code === "DEVICE_UNAUTHORIZED" ? "unauthorized" : "ended",
        lastError: message,
        lastErrorCode: code,
        failureCount: consecutiveFailures,
      });
      // 無効になった入室情報は残さない(次回は新規入室になる)。
      if (this.creds) clearCredentials(this.opts.store, this.creds.role);
      // 公開待ちの呼び出しが宙に浮かないよう失敗させる。
      this.rejectPublishWaiters(error);
      return "stop";
    }
    this.set({
      phase: consecutiveFailures >= 2 ? "reconnecting" : this.current.phase,
      lastError: message,
      lastErrorCode: code,
      failureCount: consecutiveFailures,
    });
    return "retry";
  }

  /** 公開の再試行を予約する（すでに予約済みなら何もしない）。待ち時間は 1 秒から倍々に延ばし、10 秒まで。 */
  private schedulePublishRetry(): void {
    if (this.publishRetryTimer) return;
    const delay = Math.min(PUBLISH_RETRY_MAX_MS, PUBLISH_RETRY_BASE_MS * 2 ** this.publishFailures);
    this.publishFailures++;
    this.publishRetryTimer = setTimeout(() => {
      this.publishRetryTimer = null;
      void this.flushPendingPublish();
    }, delay);
  }

  private cancelPublishRetry(): void {
    if (this.publishRetryTimer) clearTimeout(this.publishRetryTimer);
    this.publishRetryTimer = null;
    this.publishFailures = 0;
  }

  private rejectPublishWaiters(error: unknown): void {
    this.cancelPublishRetry();
    const waiters = this.publishWaiters;
    this.publishWaiters = [];
    this.pendingPublish = null;
    for (const w of waiters) w.reject(error);
  }

  private persistApplied(): void {
    if (!this.creds || !appliesCommands(this.creds.role)) return;
    if (this.creds.appliedSeq === this.sinceSeq) return;
    this.creds = { ...this.creds, appliedSeq: this.sinceSeq };
    saveCredentials(this.opts.store, this.creds);
  }

  // ---- 操作 ----

  /** コマンドを発行する(管理端末、または許可された参加者入力)。通信失敗は同じ requestId で再送する。 */
  async issue(game: string, type: string, payload?: unknown): Promise<IssueCommandResult> {
    const c = this.creds;
    if (!c) throw new Error("not joined");
    const requestId = this.newRequestId();
    const request = { requestId, game, type, payload };
    let attempt = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      try {
        // 常時接続(WebSocket)があればそちらで送る(RPC より安い)。無い/失敗したら RPC に切り替えて同じ requestId で送る。
        const viaTransport = this.opts.transport.issue?.(request) ?? null;
        if (viaTransport) {
          try {
            return await viaTransport;
          } catch (error) {
            if (!(error instanceof TransportUnavailableError)) throw error;
          }
        }
        const result = await this.opts.api.issueCommand({
          sessionId: c.sessionId,
          deviceId: c.deviceId,
          token: c.token,
          ...request,
        });
        this.opts.transport.kick();
        return result;
      } catch (error) {
        const { code } = errorInfo(error);
        // 業務エラー(権限なし等)は再送しても変わらない。通信失敗だけ再送する。
        if (code || attempt >= this.issueRetries) throw error;
        attempt++;
        await this.sleep(this.issueRetryDelayMs * attempt);
      }
    }
  }

  /** 通信失敗だけを再試行する(業務エラーは即座に投げる)。冪等な操作専用。 */
  private async withNetworkRetry<T>(fn: () => Promise<T>): Promise<T> {
    let attempt = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      try {
        return await fn();
      } catch (error) {
        if (errorInfo(error).code || attempt >= this.issueRetries) throw error;
        attempt++;
        await this.sleep(this.issueRetryDelayMs * attempt);
      }
    }
  }

  private requireCreds(): StoredCredentials {
    if (!this.creds) throw new Error("not joined");
    return this.creds;
  }

  /**
   * 参加者: 回答ラウンドに回答する。先着で1人1回(2回目以降は最初の回答のまま `duplicate`)なので、
   * 通信失敗は同じ内容で安全に再送できる。WebSocket があればそちらで送る(RPC より安い)。
   */
  async answer(key: string, no: number): Promise<SubmitAnswerResult> {
    const c = this.requireCreds();
    const request = { requestId: this.newRequestId(), key, no };
    return this.withNetworkRetry(async () => {
      const viaTransport = this.opts.transport.answer?.(request) ?? null;
      if (viaTransport) {
        try {
          return await viaTransport;
        } catch (error) {
          if (!(error instanceof TransportUnavailableError)) throw error;
        }
      }
      return this.opts.api.submitAnswer({ sessionId: c.sessionId, deviceId: c.deviceId, token: c.token, key, no });
    });
  }

  /** ホスト: 時間を競う一斉回答の受付を開始する(同じラウンドが受付中なら続き、締切済みなら締切済みのまま返る。回答は消えない)。 */
  async openRound(key: string, options: RoundOption[], durationMs: number): Promise<OpenRoundResult> {
    const c = this.requireCreds();
    return this.withNetworkRetry(() =>
      this.opts.api.openRound({ sessionId: c.sessionId, deviceId: c.deviceId, token: c.token, key, options, durationMs })
    );
  }

  /**
   * ホスト: 運営が締め切るまで開き続ける受付(エントリーなど)を開始する。
   * 同じ key が受付中なら続きとして扱い、締切済みなら回答を残したまま再開する。
   */
  async openEntryRound(key: string, options: RoundOption[]): Promise<OpenRoundResult> {
    const c = this.requireCreds();
    return this.withNetworkRetry(() =>
      this.opts.api.openRound({ sessionId: c.sessionId, deviceId: c.deviceId, token: c.token, key, options, mode: "open" })
    );
  }

  /** ホスト/管理: 受付を締め切る(締切済みでも安全)。 */
  async closeRound(key: string): Promise<RoundSummary> {
    const c = this.requireCreds();
    return this.withNetworkRetry(() =>
      this.opts.api.closeRound({ sessionId: c.sessionId, deviceId: c.deviceId, token: c.token, key })
    );
  }

  /** ホスト/管理: 締め切った回答を破棄する(やり直し)。受付中は拒否される。該当が無くても成功する。 */
  async discardRound(key: string): Promise<DiscardRoundResult> {
    const c = this.requireCreds();
    return this.withNetworkRetry(() =>
      this.opts.api.discardRound({ sessionId: c.sessionId, deviceId: c.deviceId, token: c.token, key })
    );
  }

  /** ホスト/管理: そのメンバーの回答(エントリー)を取り消す。ジャックポットに当選済みなら JACKPOT_CONFLICT。 */
  async removeAnswer(key: string, memberId: string): Promise<RemoveAnswerResult> {
    const c = this.requireCreds();
    return this.withNetworkRetry(() =>
      this.opts.api.removeAnswer({ sessionId: c.sessionId, deviceId: c.deviceId, token: c.token, key, memberId })
    );
  }

  /** ホスト/管理: 回答の一覧を取得する。 */
  async getAnswers(key: string): Promise<GetAnswersResult> {
    const c = this.requireCreds();
    return this.withNetworkRetry(() =>
      this.opts.api.getAnswers({ sessionId: c.sessionId, deviceId: c.deviceId, token: c.token, key })
    );
  }

  /** ホスト/管理: このセッションにポータルから入室したメンバーのID一覧(入室した順)。 */
  async listParticipants(): Promise<ListParticipantsResult> {
    const c = this.requireCreds();
    return this.withNetworkRetry(() => this.opts.api.listParticipants({ sessionId: c.sessionId, deviceId: c.deviceId, token: c.token }));
  }

  /** ホスト(管理者): クイズ1ラウンドの結果を保存する。返る rev が変わったときだけ参加者へ通知すればよい。 */
  async putQuizResult(result: QuizRoundResult): Promise<number> {
    const c = this.requireCreds();
    return (await this.withNetworkRetry(() => this.opts.api.putQuizResult({ sessionId: c.sessionId, result }))).rev;
  }

  /** ホスト(管理者): 抽選の状態(未公開の行を含む全件・確変の予定・rev)を読む。 */
  async getJackpotState(): Promise<JackpotState> {
    const c = this.requireCreds();
    return this.withNetworkRetry(() => this.opts.api.getJackpotState({ sessionId: c.sessionId }));
  }

  /** ホスト(管理者): 確変の予定を、まだ無ければ保存する。返るのは保存されている予定。 */
  async ensureJackpotPlan(plan: JackpotPlanInput): Promise<JackpotPlan> {
    const c = this.requireCreds();
    return (await this.withNetworkRetry(() => this.opts.api.ensureJackpotPlan({ sessionId: c.sessionId, plan }))).plan;
  }

  /** ホスト(管理者): 抽選結果を未公開で確定する。矛盾すれば JACKPOT_CONFLICT。再送は成功。返る rev は変わらない(参加者に見えないため)。 */
  async commitJackpotDraw(draw: JackpotDrawInput): Promise<number> {
    const c = this.requireCreds();
    return (await this.withNetworkRetry(() => this.opts.api.commitJackpotDraw({ sessionId: c.sessionId, draw }))).rev;
  }

  /** ホスト(管理者): 確定済みの抽選を公開する。返る rev を参加者へ知らせる。 */
  async revealJackpotDraw(drawId: string): Promise<number> {
    const c = this.requireCreds();
    return (await this.withNetworkRetry(() => this.opts.api.revealJackpotDraw({ sessionId: c.sessionId, drawId }))).rev;
  }

  /** ホスト(管理者): いまの当選者を以降の抽選から外し、同じ抽選の当選者を置き換える(未公開に戻る)。返る rev を参加者へ知らせる。矛盾すれば JACKPOT_CONFLICT。 */
  async skipJackpotWinner(skip: JackpotSkipInput): Promise<number> {
    const c = this.requireCreds();
    return (await this.withNetworkRetry(() => this.opts.api.skipJackpotWinner({ sessionId: c.sessionId, skip }))).rev;
  }

  /** ホスト(管理者): 抽選の結果と確変の予定を消す(クイズの結果はそのまま)。 */
  async resetJackpot(): Promise<number> {
    const c = this.requireCreds();
    return (await this.withNetworkRetry(() => this.opts.api.resetJackpot({ sessionId: c.sessionId }))).rev;
  }

  /** 結果を、ログイン中のメンバー向けの見せ方で取得する(参加者ポータル・ホストの更新番号の復元)。 */
  async getResults(): Promise<ResultsView> {
    const c = this.requireCreds();
    return this.withNetworkRetry(() => this.opts.api.getResults({ sessionId: c.sessionId }));
  }

  /** ホスト: 現在の状態を公開する。連続して呼ばれたら最新のものだけ送る。 */
  publish(data: Record<string, unknown>, clientInput: ClientInput[] = []): Promise<void> {
    if (!this.creds) return Promise.reject(new Error("not joined"));
    return new Promise<void>((resolve, reject) => {
      this.pendingPublish = { data, clientInput };
      this.publishWaiters.push({ resolve, reject });
      void this.flushPendingPublish();
    });
  }

  /**
   * 保留中の公開を送る。成功したら待っていた呼び出しを解決し、その間に新しい公開が
   * 溜まっていれば続けて送る。通信失敗なら保留に戻し、待ち時間を延ばしながら再試行する
   * （即再試行すると障害中に無限ループになるため）。次の更新取得の成功時にも再送する
   * （WebSocket は変化が無いと更新が来ないので、再試行の予約が無いと、静かな部屋で公開が届かないままになる）。
   */
  private async flushPendingPublish(): Promise<void> {
    if (this.publishing || !this.pendingPublish || !this.creds) return;
    this.publishing = true;
    const job = this.pendingPublish;
    this.pendingPublish = null;
    const waiters = this.publishWaiters;
    this.publishWaiters = [];
    const c = this.creds;
    let published = false;
    try {
      const { version } = await this.opts.api.publishState({
        sessionId: c.sessionId,
        deviceId: c.deviceId,
        token: c.token,
        data: job.data,
        clientInput: job.clientInput,
      });
      // 自分が公開した版は取り直さなくてよい。
      this.stateVersion = Math.max(this.stateVersion, version);
      this.set({
        roomState: { version, data: job.data, clientInput: job.clientInput, updatedAtMs: this.now() + this.current.serverOffsetMs },
      });
      for (const w of waiters) w.resolve();
      published = true;
      this.publishFailures = 0;
    } catch (error) {
      if (errorInfo(error).code) {
        for (const w of waiters) w.reject(error);
      } else {
        this.pendingPublish = this.pendingPublish ?? job;
        this.publishWaiters = [...waiters, ...this.publishWaiters];
        this.schedulePublishRetry();
      }
    } finally {
      this.publishing = false;
    }
    if (published && this.pendingPublish) await this.flushPendingPublish();
  }
}
