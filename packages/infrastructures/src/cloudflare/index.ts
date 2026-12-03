/**
 * Cloudflare Worker のエントリポイント。
 *
 * GAS版(gas/index.ts)と異なり、esbuildのbanner/footerによるグローバル関数
 * 生成は不要(Workersは通常のESMを実行できるため)。各機能パッケージが
 * `server/endpoints.ts` からexportする `X_HANDLERS`/`X_PREFIX` を直接importし、
 * `${prefix}_${name}` をキーとするルートテーブルを組み立てて `/rpc` へのPOSTを
 * ディスパッチする。このキー形式は `createTypedApiClient` がクライアント側で
 * 生成する呼び出し名(`interfaces/typed-api-client.ts`)と完全に一致する。
 *
 * 静的アセット(Vueクライアント)は `env.ASSETS` バインディング経由でそのまま
 * 配信する(GASの `doGet`/HtmlService に相当)。
 */
import "reflect-metadata";
import { container } from "tsyringe";
import { registerCloudflareInfrastructures } from "./container";
import { runWithRequestEnv } from "./request-context";
import type { CloudflareEnv } from "./env";
import { withSimulatedLatency } from "./simulated-latency";
import { corsPreflight, withCors } from "./cors";
import { allowRequest, clientKey, limiterKindForRpc, tooManyRequests } from "./rate-limit";

import { QUIZ_GAME_PREFIX, QUIZ_GAME_HANDLERS } from "@octopus/game-quiz/server";
import { JACKPOT_GAME_PREFIX, JACKPOT_GAME_HANDLERS } from "@octopus/game-jackpot/server";
import { OCTOPUS_SCHEDULER_PREFIX, OCTOPUS_SCHEDULER_HANDLERS } from "@octopus/app-scheduler/server";
import { ACCOUNTS_PREFIX, ACCOUNTS_HANDLERS } from "@octopus/accounts/server";
import { isAdminSession } from "@octopus/accounts/secure";
import { SESSION_HUB_PREFIX, SESSION_HUB_HANDLERS, resolveKvDeps } from "@octopus/session-hub/server";
import { ISessionHubBackendToken } from "@octopus/session-hub/backend";
import { createDoBackend } from "./session-hub-backend";
import { currentEnv } from "./request-context";
import { BLOBS_PATH_PREFIX, createBlobRoute } from "./blob-route";
import { createHashedBlobStore, StorageModule } from "../compositions";
import { IKeyValueStorageToken } from "../interfaces";
import type { IKeyValueStorage } from "../interfaces";

// Durable Object クラスは Worker のエントリから export する(wrangler.toml の class_name と一致させる)。
export { SessionRoom } from "./session-room";

type Handler = (args: unknown) => Promise<string>;

const ROUTES: Record<string, Handler> = {};

function mount(prefix: string, handlers: Record<string, Handler>): void {
  for (const [name, fn] of Object.entries(handlers)) {
    ROUTES[`${prefix}_${name}`] = fn;
  }
}

mount(QUIZ_GAME_PREFIX, QUIZ_GAME_HANDLERS);
mount(JACKPOT_GAME_PREFIX, JACKPOT_GAME_HANDLERS);
mount(OCTOPUS_SCHEDULER_PREFIX, OCTOPUS_SCHEDULER_HANDLERS);
mount(ACCOUNTS_PREFIX, ACCOUNTS_HANDLERS);
mount(SESSION_HUB_PREFIX, SESSION_HUB_HANDLERS);

registerCloudflareInfrastructures();

// session-hub: セッション1件を1つの Durable Object が担当する(WebSocket push・直列実行)。
// バインディング(SESSION_ROOM)が無い環境では動かさず、設定の不足を明示する。
const doBackend = createDoBackend(resolveKvDeps);
container.register(ISessionHubBackendToken, {
  useFactory: () => {
    if (!currentEnv().SESSION_ROOM) {
      throw new Error("Durable Object のバインディング SESSION_ROOM が未設定です（wrangler.toml を wrangler.example.toml と見比べてください）");
    }
    return doBackend;
  },
});

// ファイルの送受信(`/blobs/<module>/<hash>`)。base64 の JSON(`/rpc`)ではなく、バイナリのまま送る。
const handleBlob = createBlobRoute({
  isAdmin: isAdminSession,
  storage: () => container.resolve<IKeyValueStorage>(IKeyValueStorageToken),
  stores: {
    [StorageModule.Scheduler]: createHashedBlobStore(StorageModule.Scheduler),
    [StorageModule.Jackpot]: createHashedBlobStore(StorageModule.Jackpot),
    [StorageModule.Quiz]: createHashedBlobStore(StorageModule.Quiz),
  },
});

interface RpcRequestBody {
  name: string;
  args?: unknown;
}

async function handleRpc(request: Request, env: CloudflareEnv): Promise<Response> {
  let body: RpcRequestBody;
  try {
    body = await request.json<RpcRequestBody>();
  } catch {
    return Response.json({ status: "error", message: "Invalid JSON body" }, { status: 400 });
  }

  // R2/D1 に触る前に弾く(無差別アクセスでの操作数増加と総当たりを抑える)。
  if (!(await allowRequest(env, limiterKindForRpc(body.name), clientKey(request)))) return tooManyRequests();

  const handler = ROUTES[body.name];
  if (!handler) {
    return Response.json({ status: "error", message: `Unknown endpoint: ${body.name}` }, { status: 404 });
  }

  const responseJson = await handler(body.args);
  return new Response(responseJson, { headers: { "Content-Type": "application/json" } });
}

const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** `/ws/<sessionId>` の WebSocket 接続を、そのセッションの Durable Object へ転送する。 */
async function handleWebSocket(request: Request, env: CloudflareEnv, sessionId: string): Promise<Response> {
  if (!env.SESSION_ROOM) return new Response("WebSocket is not available", { status: 501 });
  if (!SESSION_ID_PATTERN.test(sessionId)) return new Response("Bad session id", { status: 400 });
  if (!(await allowRequest(env, "public", clientKey(request)))) return tooManyRequests();
  if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket upgrade", { status: 426 });
  const stub = env.SESSION_ROOM.get(env.SESSION_ROOM.idFromName(sessionId));
  const forwarded = new Request("https://session-room/ws", request);
  return stub.fetch(forwarded);
}

async function withCorsOnAll(request: Request, env: CloudflareEnv, run: () => Promise<Response>): Promise<Response> {
  let response: Response;
  try {
    response = await run();
  } catch (e) {
    console.error(e);
    response = new Response("Internal Server Error", { status: 500 });
  }
  return withCors(request, response, env);
}

export default {
  async fetch(request: Request, env: CloudflareEnv, _ctx: ExecutionContext): Promise<Response> {
    // ローカルの負荷テストでだけ、R2 / D1 に本番相当の遅延を足す(環境変数が無ければ素通し)。
    // 許可オリジンの preflight はレート制限・ルーティングより前に返す。
    const preflight = corsPreflight(request, env);
    if (preflight) return preflight;
    // 最外層で CORS ヘッダを付ける(401/400/413/429/500 にも付く)。
    return withCorsOnAll(request, env, () => runWithRequestEnv(withSimulatedLatency(env), async () => {
      const url = new URL(request.url);
      if (url.pathname === "/rpc" && request.method === "POST") {
        return handleRpc(request, env);
      }
      if (url.pathname.startsWith(BLOBS_PATH_PREFIX)) {
        // R2 に触る前に弾く(`/rpc` と同じ)。
        if (!(await allowRequest(env, "public", clientKey(request)))) return tooManyRequests();
        return handleBlob(request);
      }
      if (url.pathname.startsWith("/ws/")) {
        return handleWebSocket(request, env, decodeURIComponent(url.pathname.slice("/ws/".length)));
      }
      return env.ASSETS.fetch(request);
    }));
  },
};
