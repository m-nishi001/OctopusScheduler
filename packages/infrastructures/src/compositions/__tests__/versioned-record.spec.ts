import { describe, expect, it } from "vitest";
import { InMemoryKeyValueStorage } from "../../testing/in-memory-key-value-storage";
import type { ILock } from "../../interfaces/lock";
import { serializeRecord } from "../../interfaces/versioned-record";
import { createHashedBlobStore } from "../hashed-blobs";
import { StorageModule } from "../storage-paths";

const A = "a".repeat(32);
const B = "b".repeat(32);
const FILE = "list.json";
const hashesOf = (data: unknown): string[] => (Array.isArray(data) ? data.map((d) => d.hash) : []);
const items = (...hashes: string[]) => hashes.map((hash) => ({ hash }));
const store = createHashedBlobStore(StorageModule.Quiz);

/** 本物と同じように、同じキーの処理を1つずつ順に走らせるロック。 */
function mutex(): ILock {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    withLock: async <T,>(_k: string, _t: number, fn: () => Promise<T> | T): Promise<T> => {
      const run = tail.then(fn);
      tail = run.catch(() => undefined);
      return run;
    },
  };
}

async function setup(...blobs: string[]) {
  const deps = { storage: new InMemoryKeyValueStorage(), lock: mutex() };
  for (const hash of blobs) await store.put(deps, { hash, dataUrl: "data:image/png;base64,QUJD" });
  const save = (baseVersion: number, data: unknown) =>
    store.saveVersionedRecord(deps, { fileName: FILE, baseVersion, json: JSON.stringify(data) }, hashesOf);
  const text = async () => (await store.getVersionedRecord(deps, { fileName: FILE })).json;
  const existing = async () => (await store.exists(deps, { hashes: [A, B] })).existing.sort();
  return { deps, save, text, existing };
}

const raw = (deps: { storage: InMemoryKeyValueStorage }, value: string) => deps.storage.putText("quiz-game/json/list.json", value, "application/json");

describe("版付きのレコードの保存", () => {
  it("版が一致すれば版を1つ進めて保存し、まだ無いレコードの版は0", async () => {
    const s = await setup(A, B);
    expect(await s.text()).toBeNull();
    expect(await s.save(0, items(A))).toEqual({ result: "saved", version: 1 });
    expect(await s.save(1, items(A, B))).toEqual({ result: "saved", version: 2 });
    expect(await s.text()).toBe(serializeRecord(2, items(A, B)));
  });

  it("版が違えば、現在のレコードを返すだけで、何も書かず何も消さない", async () => {
    const s = await setup(A, B);
    await s.save(0, items(A));
    await s.save(1, items(A, B));
    const before = await s.text();
    expect(await s.save(1, items())).toEqual({ result: "conflict", json: before });
    expect(await s.save(0, items())).toEqual({ result: "conflict", json: before });
    expect(await s.save(5, items())).toEqual({ result: "conflict", json: before });
    expect(await s.text()).toBe(before);
    expect(await s.existing()).toEqual([A, B]);
  });

  it("同じ保存が2回届いても(再送)、2回目も saved で版は進まない", async () => {
    const s = await setup(A);
    await s.save(0, items(A));
    expect(await s.save(0, items(A))).toEqual({ result: "saved", version: 1 });
    expect(await s.text()).toBe(serializeRecord(1, items(A)));
  });

  it("同じ版を元にした並行の保存は、片方だけが成功する", async () => {
    const s = await setup(A, B);
    const results = await Promise.all([s.save(0, items(A)), s.save(0, items(B))]);
    expect(results.map((r) => r.result).sort()).toEqual(["conflict", "saved"]);
  });

  it("参照するファイルが無ければ何も書かずに missing-blobs を返す(確認のあとに別の保存が消した場合も同じ)", async () => {
    const s = await setup(A);
    await s.save(0, items(A));
    expect((await s.existing()).includes(A)).toBe(true);
    await s.save(1, items()); // 別の端末の保存で A が消える
    expect(await s.save(2, items(A))).toEqual({ result: "missing-blobs", hashes: [A] });
    expect(await s.text()).toBe(serializeRecord(2, items()));
  });

  it("消すのは、前の版が参照して新しい版が参照しないファイルだけ。ファイルの一覧は1回だけ取る", async () => {
    const s = await setup(A, B);
    await s.save(0, items(A));
    let lists = 0;
    const list = s.deps.storage.listByPrefix.bind(s.deps.storage);
    s.deps.storage.listByPrefix = (prefix) => (lists++, list(prefix));
    await s.save(1, items());
    expect(lists).toBe(1);
    expect(await s.existing()).toEqual([B]);
  });

  it("ファイルの削除に失敗しても、保存は成功(残るのは孤立ファイル)", async () => {
    const s = await setup(A);
    await s.save(0, items(A));
    s.deps.storage.deleteMany = async () => {
      throw new Error("drive down");
    };
    expect(await s.save(1, items())).toEqual({ result: "saved", version: 2 });
    expect(await s.text()).toBe(serializeRecord(2, items()));
  });

  it.each([JSON.stringify({ updatedAt: 1, data: [] }), "{broken", "[]", JSON.stringify({ version: -1, data: [] }), JSON.stringify({ version: 0, data: [] }), ""])(
    "形式の違うレコード(%j)は、空と扱わず、読むのも保存するのも断る",
    async (value) => {
      const s = await setup(A);
      await raw(s.deps, value);
      await expect(s.text()).rejects.toThrow(/record/i);
      await expect(s.save(0, items(A))).rejects.toThrow(/record/i);
      expect(await s.deps.storage.getContentAsText("quiz-game/json/list.json")).toBe(value);
    }
  );

  it("読み取りの失敗は例外(版0と取り違えて上書きしない)", async () => {
    const s = await setup(A);
    await s.save(0, items(A));
    s.deps.storage.getContentAsText = async () => {
      throw new Error("read failed");
    };
    await expect(s.save(0, items())).rejects.toThrow("read failed");
    await expect(s.text()).rejects.toThrow("read failed");
  });

  it("baseVersion と json が正しくなければ断る", async () => {
    const s = await setup();
    await expect(s.save(-1, [])).rejects.toThrow(/baseVersion/);
    await expect(store.saveVersionedRecord(s.deps, { fileName: FILE, baseVersion: 0, json: "{" }, hashesOf)).rejects.toThrow(/JSON/);
  });
});
