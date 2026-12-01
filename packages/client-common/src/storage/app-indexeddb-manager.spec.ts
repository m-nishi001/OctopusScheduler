import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const metaMap = vi.hoisted(() => new Map<string, unknown>());
vi.mock("./local-storage-service", () => ({
  LocalStorageService: class {
    async get(id: string) {
      return metaMap.get(id);
    }
    async save(id: string, data: unknown) {
      metaMap.set(id, data);
    }
  },
}));

import {
  APP_DB_NAMES,
  APP_META_DB,
  DeviceResetError,
  clearDatabase,
  ensureDeviceDataFor,
  needsReset,
  readDeviceDataState,
  readSyncGuard,
  resetDeviceData,
  syncGuardMode,
} from "./app-indexeddb-manager";

/** 消した DB の名前を控える indexedDB の代わり。`behavior` で、開けない・応答が無いを作る。 */
function fakeIndexedDb(behavior: (name: string) => "ok" | "error" | "hang" = () => "ok") {
  const cleared: string[] = [];
  const open = (name: string) => {
    const request: Record<string, any> = {};
    queueMicrotask(() => {
      const how = behavior(name);
      if (how === "hang") return;
      if (how === "error") {
        request.error = new Error("broken");
        return request.onerror({ preventDefault() {} });
      }
      request.result = {
        objectStoreNames: ["Store"],
        close() {},
        transaction() {
          const tx: Record<string, any> = { objectStore: () => ({ clear: () => cleared.push(name) }), abort() {} };
          queueMicrotask(() => tx.oncomplete());
          return tx;
        },
      };
      request.onsuccess();
    });
    return request;
  };
  vi.stubGlobal("indexedDB", { open });
  return cleared;
}

beforeEach(() => metaMap.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const state = (instanceId: string | null, wiping = false) => ({ epoch: "e1", instanceId, wiping });

describe("needsReset / syncGuardMode", () => {
  it("未記録・環境違い・消し残しは消し、同じ環境は消さない", () => {
    expect(needsReset(null, "a")).toBe(true);
    expect(needsReset(state("b"), "a")).toBe(true);
    expect(needsReset(state(null), "a")).toBe(true);
    expect(needsReset(state("a", true), "a")).toBe(true);
    expect(needsReset(state("a"), "a")).toBe(false);
  });

  it("消し終えていなければ止め、消したあと同期できるまではサーバー側を採る", () => {
    expect(syncGuardMode(null, undefined)).toBe("normal");
    expect(syncGuardMode(state(null, true), "e1")).toBe("blocked");
    expect(syncGuardMode(state("a"), undefined)).toBe("prefer-remote");
    expect(syncGuardMode(state("a"), "old")).toBe("prefer-remote");
    expect(syncGuardMode(state("a"), "e1")).toBe("normal");
  });
});

describe("ensureDeviceDataFor", () => {
  it("未記録なら全部消してから記録し、同じ環境では消さない", async () => {
    const cleared = fakeIndexedDb();
    await ensureDeviceDataFor("a");
    expect([...cleared].sort()).toEqual([...APP_DB_NAMES].sort());
    expect(await readDeviceDataState()).toMatchObject({ instanceId: "a", wiping: false });
    cleared.length = 0;
    await ensureDeviceDataFor("a");
    expect(cleared).toEqual([]);
    await ensureDeviceDataFor("b");
    expect(cleared).toHaveLength(APP_DB_NAMES.length);
    expect(await readDeviceDataState()).toMatchObject({ instanceId: "b" });
  });

  it("1つでも消せなければ新しい環境を記録せず、同期を止める。次の機会にやり直す", async () => {
    fakeIndexedDb((name) => (name === "quiz-game" ? "error" : "ok"));
    await expect(ensureDeviceDataFor("b")).rejects.toBeInstanceOf(DeviceResetError);
    expect(await readDeviceDataState()).toMatchObject({ instanceId: null, wiping: true });
    expect((await readSyncGuard("quizzes")).mode).toBe("blocked");

    fakeIndexedDb();
    await ensureDeviceDataFor("b");
    expect(await readDeviceDataState()).toMatchObject({ instanceId: "b", wiping: false });
  });

  it("時間内に終わらなければ失敗にする(成功とみなさない)", async () => {
    vi.useFakeTimers();
    fakeIndexedDb((name) => (name === "jackpot-game" ? "hang" : "ok"));
    const result = expect(ensureDeviceDataFor("b")).rejects.toBeInstanceOf(DeviceResetError);
    await vi.advanceTimersByTimeAsync(10_000);
    await result;
    expect(await readDeviceDataState()).toMatchObject({ instanceId: null, wiping: true });
  });

  it("indexedDB が使えなければ失敗にする", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await expect(clearDatabase("quiz-game")).rejects.toThrow();
  });
});

describe("最初の同期の印", () => {
  it("対象ごとに、同期できたら外れる。もう一度消すと、また付く", async () => {
    fakeIndexedDb();
    await resetDeviceData("a");
    const guard = await readSyncGuard("quizzes");
    expect(guard.mode).toBe("prefer-remote");
    await guard.complete();
    expect((await readSyncGuard("quizzes")).mode).toBe("normal");
    expect((await readSyncGuard("jackpot")).mode).toBe("prefer-remote");
    await resetDeviceData(null);
    expect((await readSyncGuard("quizzes")).mode).toBe("prefer-remote");
  });

  it("同期の途中で消されたら、その同期の完了では印は外れない", async () => {
    fakeIndexedDb();
    await resetDeviceData("a");
    const stale = await readSyncGuard("asset");
    await resetDeviceData("b");
    await stale.complete();
    expect((await readSyncGuard("asset")).mode).toBe("prefer-remote");
  });
});

describe("APP_DB_NAMES", () => {
  it("ソースが作るデータベースを、すべて含む", () => {
    const root = fileURLToPath(new URL("../../../../", import.meta.url));
    const sources: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (["node_modules", "dist", "__tests__", "testing"].includes(entry.name)) continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.(ts|vue)$/.test(entry.name) && !entry.name.endsWith(".spec.ts")) sources.push(path);
      }
    };
    for (const top of ["apps", "packages"]) walk(join(root, top));

    const found = new Set<string>();
    const unresolved: string[] = [];
    for (const path of sources) {
      const text = readFileSync(path, "utf8");
      for (const [, arg] of text.matchAll(/new (?:LocalStorageService|BlobRecordStore|VersionedRecordCache|HashedBlobStore)(?:<[^()]*>)?\(\s*([^,()]+),/g)) {
        const literal = /^"(.*)"$/.exec(arg)?.[1] ?? new RegExp(`const ${arg} = "([^"]+)"`).exec(text)?.[1];
        if (literal) found.add(literal);
        else unresolved.push(`${path}: ${arg}`);
      }
      // localforage を直接使うのは LocalStorageService だけ
      if (/localforage\.createInstance/.test(text)) expect(path.endsWith("local-storage-service.ts")).toBe(true);
    }
    // 名前を引数で受け取って渡すだけの場所(sync-engine の入れ物)は除く
    expect(unresolved.filter((u) => !u.endsWith(": dbName") && !u.endsWith(": this.dbName") && !u.endsWith(": APP_META_DB"))).toEqual([]);
    found.delete(APP_META_DB);
    expect([...found].sort()).toEqual([...APP_DB_NAMES].sort());
  });
});
