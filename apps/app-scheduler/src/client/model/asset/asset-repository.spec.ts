import "reflect-metadata";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { FixedConcurrencyPolicy, InMemoryKeyValueStorage, createFakeBlobApiClient } from "@octopus/infrastructures/testing";
import { createHashedBlobStore, StorageModule } from "@octopus/infrastructures/compositions";
import type { SaveVersionedRecordArgs } from "@octopus/infrastructures/interfaces";
import { LocalStorageService } from "@octopus/client-common/storage/local-storage-service";
import { hashBlob, StaleEditError } from "@octopus/sync-engine";
import { AssetRepository } from "./asset-repository";
import type { Asset } from "./asset";
import { ASSET_RECORD_FILE, assetRecordHashes } from "../../../server/scheduler-api-contract";

// この環境の jsdom には crypto.subtle が無いので、中身から決まる値を返す簡易なものに差し替える(同じ内容 → 同じハッシュ)
let uuidCount = 0;
vi.stubGlobal("crypto", {
  subtle: {
    digest: async (_algorithm: string, data: ArrayBuffer) => {
      const out = new Uint8Array(32);
      let h = 2166136261;
      new Uint8Array(data).forEach((b, i) => {
        h = Math.imul(h ^ b, 16777619) >>> 0;
        out[i % 32] ^= h & 255;
      });
      for (let i = 0; i < 32; i++) {
        h = Math.imul(h ^ out[i] ^ i, 16777619) >>> 0;
        out[i] = h & 255;
      }
      return out.buffer;
    },
  },
  randomUUID: () => `uuid-${++uuidCount}`,
});

/** サーバーの実装(ハッシュのファイル置き場と版付きの一覧の保存)をそのまま使う、メモリ上のサーバー。 */
function makeServer() {
  const store = createHashedBlobStore(StorageModule.Scheduler);
  const deps = { storage: new InMemoryKeyValueStorage() };
  const api = {
    getAssetRecord: async () => store.getVersionedRecord(deps, { fileName: ASSET_RECORD_FILE }),
    saveAssetRecord: async (a: SaveVersionedRecordArgs) =>
      store.saveVersionedRecord(deps, { fileName: ASSET_RECORD_FILE, ...a }, assetRecordHashes),
    existsAssetBlobs: async (a: { hashes: string[] }) => store.exists(deps, a),
    putAssetBlob: async (a: { hash: string; dataUrl: string }) => store.put(deps, a),
    getAssetBlob: async (a: { hash: string }) => store.get(deps, a),
  };
  const blobCount = async () => (await deps.storage.listByPrefix("octopus-scheduler/assets/")).length;
  const record = async () => JSON.parse((await api.getAssetRecord()).json ?? '{"version":0,"data":[]}') as { version: number; data: { id: string; name: string }[] };
  const names = async () => (await record()).data.map((e) => e.name).sort();
  return { api, client: createFakeBlobApiClient(store, deps), blobCount, record, names };
}

const asset = (id: string, content: string): Asset => ({
  id,
  blob: new Blob([content], { type: "image/png" }),
  name: `${id}.png`,
  uploadedAt: "2024-01-01T00:00:00.000Z",
  lastUpdated: "2024-01-01T00:00:00.000Z",
  size: content.length,
});

async function clearLocal() {
  await new LocalStorageService("octopus-scheduler", "Asset").clear();
  await new LocalStorageService("octopus-scheduler-asset-blobs", "Blobs").clear();
}

const picture = (content: string) => new Blob([content], { type: "image/png" });
const imported = async (id: string, content: string) => {
  const blob = picture(content);
  return { id, name: `${id}.png`, blob, hash: await hashBlob(blob) };
};

describe("AssetRepository", () => {
  let server: ReturnType<typeof makeServer>;
  let repo: AssetRepository;
  const newRepo = () => new AssetRepository(server.api as any, server.client, new FixedConcurrencyPolicy(5));
  const seenOf = async (id: string) => (await repo.getAssetById(id))!.seen!;

  beforeEach(async () => {
    await clearLocal();
    server = makeServer();
    repo = newRepo();
  });

  it("追加は、サーバーが保存を確かめるまで完了しない。完了すれば、サーバーに一覧とファイルがある", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let arrived!: () => void;
    const saving = new Promise<void>((resolve) => (arrived = resolve));
    const original = server.api.saveAssetRecord;
    server.api.saveAssetRecord = async (a) => {
      arrived();
      await gate;
      return original(a);
    };
    let done = false;
    const adding = repo.addAssets([asset("a1", "one")]).then(() => (done = true));
    await saving;
    expect(done).toBe(false);
    expect(await repo.readEntries()).toEqual([]);
    release();
    await adding;
    expect(await server.names()).toEqual(["a1.png"]);
    expect(await server.blobCount()).toBe(1);
    expect((await repo.getAssetById("a1"))!.name).toBe("a1.png");
  });

  it("追加の保存に失敗したら例外で、端末の控えは変わらない", async () => {
    server.api.saveAssetRecord = async () => {
      throw new Error("offline");
    };
    await expect(repo.addAssets([asset("a1", "one")])).rejects.toThrow("offline");
    expect(await repo.readEntries()).toEqual([]);
  });

  it("控えが空・古い端末が追加しても、他の端末の素材は残る", async () => {
    await repo.addAssets([asset("a1", "one")]);
    await clearLocal(); // 一度も取り込んでいない端末
    await newRepo().addAssets([asset("a2", "two")]);
    expect(await server.names()).toEqual(["a1.png", "a2.png"]);
    expect(await server.blobCount()).toBe(2);
  });

  it("追加の保存がぶつかっても、最新に当て直して両方残る", async () => {
    const original = server.api.saveAssetRecord;
    server.api.saveAssetRecord = async (a) => {
      server.api.saveAssetRecord = original;
      await newRepo().addAssets([asset("other", "other body")]);
      return original(a);
    };
    await repo.addAssets([asset("mine", "mine body")]);
    expect(await server.names()).toEqual(["mine.png", "other.png"]);
    expect(await server.blobCount()).toBe(2);
  });

  it("応答が失われたあとに同じ id で追加し直しても、二重にならない(日時が違っても)", async () => {
    const original = server.api.saveAssetRecord;
    server.api.saveAssetRecord = async (a) => {
      server.api.saveAssetRecord = original;
      await original(a);
      throw new Error("response lost");
    };
    await expect(repo.addAssets([asset("a1", "one")])).rejects.toThrow("response lost");
    await new Promise((resolve) => setTimeout(resolve, 2));
    await repo.addAssets([asset("a1", "one")]);
    expect((await server.record()).version).toBe(1);
    expect(await repo.readEntries()).toHaveLength(1);
  });

  it("削除: 表示していた内容を前提にする。他の人が差し替えていたら中止し、まとめて消すときは全部中止する", async () => {
    await repo.addAssets([asset("a1", "one"), asset("a2", "two")]);
    const seen = [await seenOf("a1"), await seenOf("a2")];
    const latest = await repo.readLatest();
    await repo.applyImport(latest.version, [await imported("a2", "changed")]);
    await expect(repo.deleteAssets(seen)).rejects.toThrow(StaleEditError);
    expect(await server.names()).toEqual(["a1.png", "a2.png"]);

    await repo.deleteAssets([await seenOf("a1"), await seenOf("a2")]);
    expect(await server.names()).toEqual([]);
    expect(await server.blobCount()).toBe(0);
    await repo.deleteAssets(seen); // すでに無ければ成功
  });

  it("applyImport: 追加・差し替え(名前・登録日時は残す)・置き場所の変更・削除を、1回の保存で行う", async () => {
    await repo.addAssets([asset("a1", "one"), asset("gone", "g"), asset("keep", "k")]);
    const before = (await repo.readEntries()).find((e) => e.id === "a1")!;
    const dir = "octopus-scheduler/assets/BGM";
    const save = vi.spyOn(server.api, "saveAssetRecord");
    const { version } = await repo.readLatest();
    const files = [await imported("a1", "changed"), await imported("n1", "brand new")];
    await repo.applyImport(version, files, new Map([["keep", dir]]), ["gone"]);
    expect(save).toHaveBeenCalledTimes(1);
    const entries = await repo.readEntries();
    expect(entries.map((e) => e.id).sort()).toEqual(["a1", "keep", "n1"]);
    expect(entries.find((e) => e.id === "a1")).toMatchObject({ name: "a1.png", uploadedAt: before.uploadedAt, hash: files[0].hash });
    expect(entries.find((e) => e.id === "keep")!.directoryId).toBe(dir);
    expect(await server.blobCount()).toBe(3);
    // 応答が失われたあとの押し直し(同じプレビュー)は、何もしない
    await new Promise((resolve) => setTimeout(resolve, 2));
    await repo.applyImport(version, files, new Map([["keep", dir]]), ["gone"]);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("applyImport: プレビューのあとに他の端末が変えていたら中止し、何も消さない", async () => {
    await repo.addAssets([asset("a1", "one")]);
    const { version } = await repo.readLatest();
    await newRepo().addAssets([asset("other", "other body")]);
    await expect(repo.applyImport(version, [await imported("n1", "n")], new Map(), ["a1"])).rejects.toThrow(StaleEditError);
    expect(await server.names()).toEqual(["a1.png", "other.png"]);
    expect(await server.blobCount()).toBe(2);
  });

  it("pull: サーバーの一覧と素材を取り込み、サーバーで消えた素材は一覧からも消える", async () => {
    await repo.addAssets([asset("keep", "k"), asset("drop", "d")]);
    await clearLocal();
    const other = newRepo();
    await other.pull();
    expect((await other.getAssets()).map((a) => a.id).sort()).toEqual(["drop", "keep"]);
    await other.deleteAssets([(await other.getAssetById("drop"))!.seen!]);
    await other.pull();
    expect((await other.getAssets()).map((a) => a.id)).toEqual(["keep"]);
  });

  it("サーバーの一覧の形が違えば、空と扱わず例外", async () => {
    server.api.getAssetRecord = async () => ({ json: JSON.stringify({ version: 1, data: { broken: true } }) });
    await expect(repo.pull()).rejects.toThrow();
    await expect(repo.listRemote()).rejects.toThrow();
  });
});
