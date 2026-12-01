/**
 * テスト用の偽の Worker(Node の HTTP サーバー)。`/blobs`・ハッシュのファイルと一覧の保存・名簿の一括反映・
 * 予定イベントの取込・顔写真の検査は、本物の Worker と同じコードを使い、保存先だけをメモリにする。
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { InMemoryKeyValueStorage } from "../../../packages/infrastructures/src/testing/in-memory-key-value-storage";
import { createBlobRoute } from "../../../packages/infrastructures/src/cloudflare/blob-route";
import { createHashedBlobStore } from "../../../packages/infrastructures/src/compositions/hashed-blobs";
import { StorageModule } from "../../../packages/infrastructures/src/compositions/storage-paths";
import { unwrapAuth } from "../../../packages/infrastructures/src/interfaces/auth-envelope";
import { respond } from "../../../packages/infrastructures/src/interfaces/domain-error";
import { applyRosterChange } from "../../../packages/accounts/src/server/roster-domain";
import { existsMemberPhotos, putMemberPhoto } from "../../../packages/accounts/src/server/member-photos";
import type { Member } from "../../../packages/accounts/src/server/accounts-api-contract";
import { applyImportEvents, emptyScheduleRecord } from "../../../apps/app-scheduler/src/server/schedule-events-record";
import { ASSET_RECORD_FILE, assetRecordHashes } from "../../../apps/app-scheduler/src/server/scheduler-api-contract";
import { JACKPOT_RECORD_FILE, MEMBER_EXTRAS_FILE, jackpotRecordHashes } from "../../../packages/game-jackpot/src/server/jackpot-api-contract";
import { QUIZ_RECORD_FILE, quizRecordHashes } from "../../../packages/game-quiz/src/server/quiz-api-contract";

export const ADMIN_ID = "admin";
export const ADMIN_PASSWORD = "test-password-1234";
export const TOKEN = "fake-session-token";

/** 受け取った要求の記録。`name` は RPC の名前か、`PUT /blobs/...` のようなパス。 */
export interface Call {
  name: string;
  args?: unknown;
}

/** 本来の処理の代わりに返す応答。 */
export interface Override {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
}

/** 偽の Worker を起動する。 */
export async function startFakeWorker() {
  const storage = new InMemoryKeyValueStorage();
  const deps = { storage };
  const stores = {
    [StorageModule.Scheduler]: createHashedBlobStore(StorageModule.Scheduler),
    [StorageModule.Jackpot]: createHashedBlobStore(StorageModule.Jackpot),
    [StorageModule.Quiz]: createHashedBlobStore(StorageModule.Quiz),
  };
  const state = {
    members: [{ id: ADMIN_ID, name: "管理者", isAdmin: true }] as Member[],
    schedule: emptyScheduleRecord(),
    loginFailures: 0,
  };
  const calls: Call[] = [];
  let intercept: (call: Call) => Override | undefined = () => undefined;

  const blobRoute = createBlobRoute({ isAdmin: async (token) => token === TOKEN, storage: () => storage, stores });

  const record = (module: keyof typeof stores, fileName: string, hashesOf: (data: unknown) => string[]) => ({
    get: () => stores[module].getRecord(deps, { fileName }),
    save: (args: { json: string }) => stores[module].saveRecord(deps, { fileName, json: args.json }, hashesOf),
    exists: (args: { hashes: string[] }) => stores[module].exists(deps, args),
  });
  const assets = record(StorageModule.Scheduler, ASSET_RECORD_FILE, assetRecordHashes);
  /** 版付きのレコード1件の読み書き。 */
  const versioned = (module: keyof typeof stores, fileName: string, hashesOf: (data: unknown) => string[]) => ({
    get: () => stores[module].getVersionedRecord(deps, { fileName }),
    save: (args: { baseVersion: number; json: string }) => stores[module].saveVersionedRecord(deps, { fileName, ...args }, hashesOf),
    exists: (args: { hashes: string[] }) => stores[module].exists(deps, args),
  });
  const jackpot = versioned(StorageModule.Jackpot, JACKPOT_RECORD_FILE, jackpotRecordHashes);
  const memberExtras = versioned(StorageModule.Jackpot, MEMBER_EXTRAS_FILE, () => []);
  const quiz = versioned(StorageModule.Quiz, QUIZ_RECORD_FILE, quizRecordHashes);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handlers: Record<string, (args: any) => unknown> = {
    accounts_listAccounts: () => state.members,
    accounts_applyRoster: (args) => {
      const change = applyRosterChange(state.members, { ...args, actorId: ADMIN_ID }, () => crypto.randomUUID());
      state.members = change.next;
      return { upserted: args.upserts.length, deleted: args.deleteIds.length };
    },
    accounts_existsMemberPhotos: (args) => existsMemberPhotos(deps, args.hashes),
    accounts_putMemberPhoto: (args) => putMemberPhoto(deps, args),
    octopusScheduler_getAssetRecord: assets.get,
    octopusScheduler_saveAssetRecord: assets.save,
    octopusScheduler_existsAssetBlobs: assets.exists,
    octopusScheduler_getScheduleEvents: () => state.schedule,
    octopusScheduler_importScheduleEvents: (args) => {
      state.schedule = applyImportEvents(state.schedule, args.upserts, args.deleteIds);
      return state.schedule;
    },
    jackpotGame_getRecord: jackpot.get,
    jackpotGame_saveRecord: jackpot.save,
    jackpotGame_existsBlobs: jackpot.exists,
    jackpotGame_getMemberExtras: memberExtras.get,
    jackpotGame_saveMemberExtras: memberExtras.save,
    quizGame_getRecord: quiz.get,
    quizGame_saveRecord: quiz.save,
    quizGame_existsBlobs: quiz.exists,
  };

  const failure = (message: string, retryable = false) => JSON.stringify({ status: "error", message, retryable });

  async function rpc(name: string, raw: unknown): Promise<string> {
    const { token, args } = unwrapAuth(raw);
    if (name === "accounts_login") {
      const { id, password } = args as { id: string; password: string };
      if (state.loginFailures >= 5) return failure("Too many failed attempts. Please try again later.");
      const member = state.members.find((m) => m.id === id);
      if (!member || password !== ADMIN_PASSWORD) {
        state.loginFailures++;
        return failure("Invalid id or password");
      }
      state.loginFailures = 0;
      return JSON.stringify({ status: "success", data: { token: TOKEN, member, instanceId: "fake-instance" } });
    }
    // 本物と同じく、誰でも呼べて、無効なトークンでも成功する
    if (name === "accounts_logout") return respond(() => undefined);
    if (token !== TOKEN) return failure("Unauthorized");
    const handler = handlers[name];
    if (!handler) return failure(`Unknown endpoint: ${name}`);
    return respond(() => handler(args));
  }

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      void (async () => {
        const body = Buffer.concat(chunks);
        const path = req.url ?? "/";
        const request = path === "/rpc" ? (JSON.parse(body.toString("utf8")) as { name: string; args?: unknown }) : null;
        const call: Call = request ? { name: request.name, args: unwrapAuth(request.args).args } : { name: `${req.method} ${path}` };
        calls.push(call);
        const override = intercept(call);
        if (override) {
          res.writeHead(override.status ?? 200, override.headers);
          res.end(override.body ?? "");
          return;
        }
        if (request) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(await rpc(request.name, request.args));
        } else if (path.startsWith("/blobs/")) {
          const response = await blobRoute(
            new Request(`http://fake${path}`, {
              method: req.method,
              headers: req.headers as Record<string, string>,
              body: req.method === "PUT" ? body : undefined,
            })
          );
          res.writeHead(response.status, Object.fromEntries(response.headers));
          res.end(Buffer.from(await response.arrayBuffer()));
        } else {
          res.writeHead(200, { "Content-Type": "text/html" });
          res.end("<!doctype html>");
        }
      })().catch((e) => {
        res.writeHead(500);
        res.end(String(e));
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  const readRecord = async (get: () => Promise<{ json: string | null }>) => {
    const { json } = await get();
    return json ? JSON.parse(json) : null;
  };

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    state,
    calls,
    /** 名前が一致する要求の記録。 */
    callsOf: (name: string | RegExp) => calls.filter((c) => (typeof name === "string" ? c.name === name : name.test(c.name))),
    setIntercept(next: typeof intercept) {
      intercept = next;
    },
    records: {
      assets: () => readRecord(assets.get),
      jackpot: () => readRecord(jackpot.get),
      quiz: () => readRecord(quiz.get),
      extras: () => readRecord(memberExtras.get),
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
