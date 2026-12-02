import "reflect-metadata";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryKeyValueStorage } from "@octopus/infrastructures/testing";
import { createHashedBlobStore, StorageModule } from "@octopus/infrastructures/compositions";
import { eventBus } from "@octopus/client-common/events/event-bus";
import { LocalStorageService } from "@octopus/client-common/storage/local-storage-service";
import { putItem, StaleEditError } from "../put-item";
import { NO_BLOBS, ServerRecord, VersionedRecordCache } from "../server-record";
import { HashedBlobStore } from "../hashed-blobs";

type Item = { id: string; v: string; hash?: string };
type Data = Item[];

const H = "a".repeat(32);
const FILE = "list.json";
const store = createHashedBlobStore(StorageModule.Quiz);
const hashesOf = (data: unknown) => (data as Data).flatMap((i) => (i.hash ? [i.hash] : []));

let deviceSeq = 0;

/** 応答を、テストが解放するまで止める栓。 */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

function makeServer() {
  const deps = { storage: new InMemoryKeyValueStorage() };
  const remote = {
    read: vi.fn(async () => (await store.getVersionedRecord(deps, { fileName: FILE })).json),
    save: vi.fn(async (a: { baseVersion: number; json: string }) => store.saveVersionedRecord(deps, { fileName: FILE, ...a }, hashesOf)),
  };
  const blobs = {
    exists: vi.fn(async (hashes: string[]) => (await store.exists(deps, { hashes })).existing),
    put: vi.fn(async (hash: string, _blob: Blob) => store.put(deps, { hash, dataUrl: "data:image/png;base64,QUJD" })),
    get: vi.fn(async (hash: string) => ((await store.get(deps, { hash })).dataUrl ? new Blob(["ABC"]) : null)),
  };
  const data = async (): Promise<Data> => JSON.parse((await store.getVersionedRecord(deps, { fileName: FILE })).json!).data;
  return { deps, remote, blobs, data };
}

/** 端末1台分(控えの保存先は端末ごとに別)。 */
function makeDevice(server: ReturnType<typeof makeServer>) {
  const n = ++deviceSeq;
  const cache = new VersionedRecordCache<Data>(`sr-test-${n}`, "Data");
  const local = new HashedBlobStore(`sr-test-${n}-blobs`, "Blobs");
  const record = new ServerRecord<Data>({
    kind: `test-${n}`,
    cache,
    local,
    remote: { record: server.remote, blobs: server.blobs },
    decode: (d) => (d ?? []) as Data,
    hashesOf,
  });
  return { record, cache, local, kind: `test-${n}` };
}

const put = (id: string, seen: Item | undefined, next: Item | undefined) => (cur: Data) => putItem(cur, id, seen, next);
const add = (item: Item) => put(item.id, undefined, item);

describe("ServerRecord.commit(サーバーが正の保存)", () => {
  let server: ReturnType<typeof makeServer>;
  beforeEach(() => {
    server = makeServer();
  });

  it("サーバーの応答が返るまで commit は完了せず、控えも変わらない", async () => {
    const d = makeDevice(server);
    const held = gate();
    const reached = gate();
    const save = server.remote.save.getMockImplementation()!;
    server.remote.save.mockImplementationOnce(async (a) => {
      reached.open();
      await held.opened;
      return save(a);
    });
    let done = false;
    const committing = d.record.commit(add({ id: "a", v: "1" })).then(() => (done = true));
    await reached.opened;
    expect(done).toBe(false);
    expect(await d.record.cached()).toBeNull();
    held.open();
    await committing;
    expect(await d.record.cached()).toEqual({ version: 1, data: [{ id: "a", v: "1" }] });
  });

  it.each(["read", "save"] as const)("%s の通信が失敗したら reject し、控えは変わらない", async (op) => {
    const d = makeDevice(server);
    await d.record.commit(add({ id: "a", v: "1" }));
    const before = await d.record.cached();
    server.remote[op].mockRejectedValueOnce(new Error("offline"));
    await expect(d.record.commit(add({ id: "b", v: "1" }))).rejects.toThrow("offline");
    expect(await d.record.cached()).toEqual(before);
    expect(await server.data()).toEqual([{ id: "a", v: "1" }]);
  });

  it("空の控え・古い控えの端末が追加しても、ほかの項目は残る", async () => {
    const one = makeDevice(server);
    const stale = makeDevice(server);
    await stale.record.pull(); // 空の控え
    await one.record.commit(add({ id: "a", v: "1" }));
    await stale.record.commit(add({ id: "b", v: "1" }));
    await one.record.commit(add({ id: "c", v: "1" })); // b を知らない古い控え
    expect((await server.data()).map((i) => i.id)).toEqual(["a", "b", "c"]);
  });

  it("保存の直前に他の人が保存しても(conflict)、別の項目なら当て直して両方残る", async () => {
    const one = makeDevice(server);
    const two = makeDevice(server);
    await one.record.commit(add({ id: "a", v: "1" }));
    const save = server.remote.save.getMockImplementation()!;
    server.remote.save.mockImplementationOnce(async (args) => {
      await two.record.commit(add({ id: "b", v: "2" }));
      return save(args);
    });
    await one.record.commit(put("a", { id: "a", v: "1" }, { id: "a", v: "1'" }));
    expect(await server.data()).toEqual([
      { id: "a", v: "1'" },
      { id: "b", v: "2" },
    ]);
  });

  it.each([
    ["編集×編集", { id: "a", v: "other" }, { id: "a", v: "mine" }],
    ["編集×削除", undefined, { id: "a", v: "mine" }],
    ["削除×編集", { id: "a", v: "other" }, undefined],
  ])("%s は StaleEditError で、サーバーは上書きされず、控えには最新が入る", async (_name, theirs, mine) => {
    const one = makeDevice(server);
    const two = makeDevice(server);
    const seen = { id: "a", v: "1" };
    await one.record.commit(add(seen));
    await two.record.commit(put("a", seen, theirs));
    server.remote.save.mockClear();
    await expect(one.record.commit(put("a", seen, mine))).rejects.toBeInstanceOf(StaleEditError);
    expect(server.remote.save).not.toHaveBeenCalled();
    expect(await server.data()).toEqual(theirs ? [theirs] : []);
    expect((await one.record.cached())!.data).toEqual(theirs ? [theirs] : []);
  });

  it("応答が失われたあとに押し直しても、二重にならず成功する", async () => {
    const d = makeDevice(server);
    const save = server.remote.save.getMockImplementation()!;
    server.remote.save.mockImplementationOnce(async (a) => {
      await save(a);
      throw new Error("response lost");
    });
    await expect(d.record.commit(add({ id: "a", v: "1" }))).rejects.toThrow("response lost");
    await d.record.commit(add({ id: "a", v: "1" }));
    expect(await server.data()).toEqual([{ id: "a", v: "1" }]);
    expect(await d.record.cached()).toEqual({ version: 1, data: [{ id: "a", v: "1" }] });
  });

  it("今回追加するファイルだけを、レコードより先に上げて、端末にも置く。進み具合を知らせる", async () => {
    const d = makeDevice(server);
    const order: string[] = [];
    const putBlob = server.blobs.put.getMockImplementation()!;
    server.blobs.put.mockImplementation(async (h, b) => (order.push("blob"), putBlob(h, b)));
    const save = server.remote.save.getMockImplementation()!;
    server.remote.save.mockImplementation(async (a) => (order.push("record"), save(a)));
    const progress: string[] = [];
    await d.record.commit(add({ id: "a", v: "1", hash: H }), {
      added: new Map([[H, new Blob(["xyz"])], ["b".repeat(32), new Blob(["unused"])]]),
      onProgress: (p) => progress.push(`${p.done}/${p.total} ${p.doneBytes}/${p.totalBytes}`),
    });
    expect(order).toEqual(["blob", "record"]);
    expect(progress).toEqual(["0/1 0/3", "1/1 3/3"]);
    expect(await d.local.has(H)).toBe(true);
  });

  it("確認のあとにファイルが消された(missing-blobs)ら、上げ直して保存する。手元に無いファイルならエラー", async () => {
    const d = makeDevice(server);
    server.blobs.exists.mockResolvedValueOnce([H]); // 「ある」と答えた直後に消えた
    await d.record.commit(add({ id: "a", v: "1", hash: H }), { added: new Map([[H, new Blob(["x"])]]) });
    expect(server.blobs.put).toHaveBeenCalledTimes(1);
    expect(await server.data()).toHaveLength(1);
    await expect(d.record.commit(add({ id: "b", v: "1", hash: "c".repeat(32) }))).rejects.toThrow(/ファイル/);
    expect(await server.data()).toHaveLength(1);
  });

  it("サーバーに保存できたら、端末への反映に失敗しても成功とする(次の pull で揃う)", async () => {
    const d = makeDevice(server);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(d.local, "put").mockRejectedValueOnce(new Error("quota exceeded"));
    const saved = await d.record.commit(add({ id: "a", v: "1", hash: H }), { added: new Map([[H, new Blob(["x"])]]) });
    expect(saved.version).toBe(1);
    expect(await server.data()).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    await d.record.pull();
    expect(await d.record.cached()).toEqual(saved);
    expect(await d.local.has(H)).toBe(true);
  });

  it("変化が無い保存は、書かずに成功する", async () => {
    const d = makeDevice(server);
    await d.record.commit(add({ id: "a", v: "1" }));
    server.remote.save.mockClear();
    await d.record.commit(add({ id: "a", v: "1" }));
    expect(server.remote.save).not.toHaveBeenCalled();
  });
});

describe("ServerRecord.pull と控え", () => {
  let server: ReturnType<typeof makeServer>;
  beforeEach(() => {
    server = makeServer();
  });

  it("遅れて返った古い pull は、直後の保存を巻き戻さない(版が大きいときだけ控えを書く)", async () => {
    const d = makeDevice(server);
    await d.record.commit(add({ id: "a", v: "1" }));
    const stale = (await server.remote.read())!;
    const held = gate();
    const reached = gate();
    server.remote.read.mockImplementationOnce(async () => {
      reached.open();
      await held.opened;
      return stale;
    });
    const pulling = d.record.pull();
    await reached.opened;
    await d.record.commit(add({ id: "b", v: "1" }));
    held.open();
    await pulling;
    expect((await d.record.cached())!.version).toBe(2);
  });

  it("不足するファイルを取り、変わったときだけ records:changed を1回通知する。同時の pull は1つにまとめる", async () => {
    const writer = makeDevice(server);
    await writer.record.commit(add({ id: "a", v: "1", hash: H }), { added: new Map([[H, new Blob(["x"])]]) });
    const d = makeDevice(server);
    const changed: string[] = [];
    const listen = (e: { kind: string }) => changed.push(e.kind);
    eventBus.on("records:changed", listen);
    server.remote.read.mockClear();
    await Promise.all([d.record.pull(), d.record.pull()]);
    expect(server.remote.read).toHaveBeenCalledTimes(1);
    expect(await d.local.has(H)).toBe(true);
    await d.record.pull();
    expect(changed).toEqual([d.kind]);
    eventBus.off("records:changed", listen);
  });

  it("ファイルを全部取ってから一覧を置き換える。取得に失敗したら控えは変わらず pull は失敗し、次の pull で揃う", async () => {
    const writer = makeDevice(server);
    await writer.record.commit(add({ id: "a", v: "1", hash: H }), { added: new Map([[H, new Blob(["x"])]]) });
    const d = makeDevice(server);
    await d.cache.replaceIfNewer({ version: 0.5, data: [{ id: "old", v: "0" }] });
    const held = gate();
    const reached = gate();
    server.blobs.get.mockImplementationOnce(async () => {
      reached.open();
      await held.opened;
      return new Blob(["x"]);
    });
    const pulling = d.record.pull();
    await reached.opened;
    expect((await d.record.cached())!.data).toEqual([{ id: "old", v: "0" }]);
    held.open();
    await pulling;
    expect((await d.record.cached())!.data).toEqual([{ id: "a", v: "1", hash: H }]);

    const e = makeDevice(server);
    server.blobs.get.mockRejectedValueOnce(new Error("down"));
    await expect(e.record.pull()).rejects.toThrow();
    expect(await e.record.cached()).toBeNull();
    await e.record.pull();
    expect((await e.record.cached())!.version).toBe(1);
    expect(await e.local.has(H)).toBe(true);
  });

  it("控えのほうが新しければ置き換えず、掃除は控えの一覧のファイルを残す", async () => {
    const writer = makeDevice(server);
    await writer.record.commit(add({ id: "a", v: "1", hash: H }), { added: new Map([[H, new Blob(["x"])]]) });
    const d = makeDevice(server);
    const H2 = "b".repeat(32);
    await d.local.put(H2, new Blob(["y"]));
    await d.cache.replaceIfNewer({ version: 5, data: [{ id: "n", v: "9", hash: H2 }] });
    const gc = vi.spyOn(d.local, "collectGarbage");
    await d.record.pull();
    expect((await d.record.cached())!.version).toBe(5);
    expect(gc).toHaveBeenCalledWith(new Set([H2]));
    expect(await d.local.has(H2)).toBe(true);
  });

  it("置き換え後の一覧のファイルだけを掃除の対象から外す", async () => {
    const writer = makeDevice(server);
    await writer.record.commit(add({ id: "a", v: "1", hash: H }), { added: new Map([[H, new Blob(["x"])]]) });
    const d = makeDevice(server);
    const gc = vi.spyOn(d.local, "collectGarbage");
    await d.record.pull();
    expect(gc).toHaveBeenCalledWith(new Set([H]));
  });

  it("readLatest はサーバーの最新を返して控えに入れ、ファイルは取らない。変わったときだけ通知する", async () => {
    const writer = makeDevice(server);
    await writer.record.commit(add({ id: "a", v: "1", hash: H }), { added: new Map([[H, new Blob(["x"])]]) });
    const d = makeDevice(server);
    const changed: string[] = [];
    const listen = (e: { kind: string }) => changed.push(e.kind);
    eventBus.on("records:changed", listen);
    const expected = { version: 1, data: [{ id: "a", v: "1", hash: H }] };
    expect(await d.record.readLatest()).toEqual(expected);
    expect(await d.record.readLatest()).toEqual(expected);
    expect(await d.record.cached()).toEqual(expected);
    expect(await d.local.has(H)).toBe(false);
    expect(server.blobs.get).not.toHaveBeenCalled();
    expect(changed).toEqual([d.kind]);
    eventBus.off("records:changed", listen);
  });

  it("版の無い以前の形の控えは、無いものとして扱う", async () => {
    const d = makeDevice(server);
    await new LocalStorageService(`sr-test-${deviceSeq}`, "Data").save("record", { data: [{ id: "old", v: "" }], updatedAt: 1 });
    expect(await d.record.cached()).toBeNull();
    await d.record.pull();
    expect(await d.record.cached()).toEqual({ version: 0, data: [] });
  });

  it("サーバーの形式が違えば pull も commit も失敗し、何も書かない", async () => {
    const d = makeDevice(server);
    server.remote.read.mockResolvedValue(JSON.stringify({ updatedAt: 1, data: [] }));
    await expect(d.record.pull()).rejects.toThrow();
    await expect(d.record.commit(add({ id: "a", v: "1" }))).rejects.toThrow();
    expect(server.remote.save).not.toHaveBeenCalled();
  });
});

describe("ファイルを参照しないレコード(NO_BLOBS)", () => {
  it("ファイルの置き場を使わずに、保存と pull ができる", async () => {
    const server = makeServer();
    const record = new ServerRecord<Data>({
      kind: "no-blobs",
      cache: new VersionedRecordCache<Data>("sr-no-blobs", "Data"),
      local: NO_BLOBS.local,
      remote: { record: server.remote, blobs: NO_BLOBS.remote },
      decode: (d) => (d ?? []) as Data,
      hashesOf: () => [],
    });
    await record.commit(add({ id: "a", v: "1" }));
    await record.pull();
    expect((await record.cached())?.data).toEqual([{ id: "a", v: "1" }]);
    expect(await NO_BLOBS.local.has(H)).toBe(true);
    expect(await NO_BLOBS.local.get(H)).toBeNull();
    await NO_BLOBS.local.put(H, new Blob());
    expect(await NO_BLOBS.remote.exists([H])).toEqual([]);
    expect(await NO_BLOBS.remote.get(H)).toBeNull();
    await NO_BLOBS.remote.put(H, new Blob());
  });
});
