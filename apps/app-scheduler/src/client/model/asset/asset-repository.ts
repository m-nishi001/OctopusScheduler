import { injectable, inject } from "tsyringe";
import { BLOB_HASH_PATTERN, HashedBlobStore, ServerRecord, VersionedRecordCache, decodeRecord, hashBlob } from "@octopus/sync-engine";
import type { HashedBlobRemote, UploadProgress } from "@octopus/sync-engine";
import { IApiClientToken, IConcurrencyPolicyToken } from "@octopus/infrastructures/interfaces";
import type { IApiClient, IConcurrencyPolicy, VersionedRecord } from "@octopus/infrastructures/interfaces";
import { ASSET_BLOB_ROUTE, IOctopusSchedulerApiToken } from "../../../server/scheduler-api-contract";
import type { AssetRecordEntry, OctopusSchedulerApi } from "../../../server/scheduler-api-contract";
import type { DriveMetadata } from "@octopus/infrastructures/compositions";
import type { Asset } from "./asset";
import { addAssetEntries, decodeAssetRecord, importAssetEntries, removeAssetEntries } from "./asset-list";
import type { ImportedAsset } from "./asset-list";

export type { ImportedAsset };

/** `records:changed` で知らせる、素材の一覧の種類の名前。 */
export const ASSET_RECORD_KIND = "assets";

/** 保存はサーバーの応答まで待つ(GAS は時間がかかる)。 */
const SAVE_TIMEOUT_MS = 180_000;

type OnProgress = (progress: UploadProgress) => void;

/**
 * 素材の保存先。正はサーバーの「素材の一覧1件」(版付き)で、この端末(IndexedDB)は pull と保存の成功で更新する控え。
 * 素材の中身は内容のハッシュで一覧から参照する、中身の変わらないファイル(別の置き場)。
 * 保存は常にサーバーの最新に当てる。削除は一覧から外すだけで、サーバーが一覧を書くときに、外れたハッシュのファイルを消す。
 * 控えは以前の素材の行と同じ保存先(`Asset`)に、ファイルは別のデータベースに置く(既存のデータベースにストアを足さない)。
 * 素材の `id` は作成時に決まり、変わらない。同時の pull を1回にまとめるので、アプリで1つだけ作る。
 */
@injectable()
export class AssetRepository {
  private readonly blobs = new HashedBlobStore("octopus-scheduler-asset-blobs", "Blobs");
  private readonly record: ServerRecord<AssetRecordEntry[]>;

  constructor(
    @inject(IOctopusSchedulerApiToken)
    private readonly schedulerApi: OctopusSchedulerApi,
    @inject(IApiClientToken)
    private readonly apiClient: IApiClient,
    @inject(IConcurrencyPolicyToken) policy: IConcurrencyPolicy
  ) {
    this.record = new ServerRecord<AssetRecordEntry[]>({
      kind: ASSET_RECORD_KIND,
      cache: new VersionedRecordCache<AssetRecordEntry[]>("octopus-scheduler", "Asset"),
      local: this.blobs,
      remote: {
        record: {
          read: async () => (await this.schedulerApi.getAssetRecord()).json,
          save: (args) => this.schedulerApi.saveAssetRecord(args, { timeout: SAVE_TIMEOUT_MS }),
        },
        blobs: this.blobRemote(),
      },
      decode: decodeAssetRecord,
      // 小さいものから取ってくる(大きい動画を待たずに、小さい素材が先に使える)
      hashesOf: (data) =>
        [...data]
          .sort((a, b) => a.size - b.size)
          .map((e) => e.hash)
          .filter((h) => BLOB_HASH_PATTERN.test(h)),
      // 並列度の種類の名前は "asset"(GAS は素材だけ多めに並列にする)
      pool: { concurrency: policy.maxConcurrency("asset") },
    });
  }

  /** 一覧の1件から素材を作る。中身がまだ手元に無ければ null(取得の途中)。 */
  private async toAsset(entry: AssetRecordEntry): Promise<Asset | null> {
    const blob = await this.blobs.get(entry.hash);
    if (!blob) return null;
    return {
      id: entry.id,
      blob,
      name: entry.name,
      uploadedAt: entry.uploadedAt,
      lastUpdated: entry.lastUpdated,
      size: entry.size,
      directoryId: entry.directoryId,
      seen: entry,
    };
  }

  /**
   * 素材をまとめて追加する(一覧の保存は1回)。追加した id を返す。サーバーが保存を確かめるまで完了しない。
   * `id` を入力を受けた時点で決めておけば、応答が失われたあとに押し直しても二重にならない。
   */
  async addAssets(assets: Asset[], onProgress?: OnProgress): Promise<string[]> {
    const now = new Date().toISOString();
    const added = new Map<string, Blob>();
    const entries: AssetRecordEntry[] = [];
    for (const asset of assets) {
      const hash = await hashBlob(asset.blob);
      added.set(hash, asset.blob);
      entries.push({
        id: asset.id || crypto.randomUUID(),
        name: asset.name,
        mime: asset.blob.type || "application/octet-stream",
        hash,
        size: asset.size ?? asset.blob.size ?? 0,
        uploadedAt: asset.uploadedAt || now,
        lastUpdated: now,
        directoryId: asset.directoryId || undefined,
      });
    }
    await this.record.commit((latest) => addAssetEntries(latest, entries), { added, onProgress });
    return entries.map((e) => e.id);
  }

  /** 表示していた素材を消す(一覧の保存は1回)。1件でも他の人が変えていたら、全部中止する(`StaleEditError`)。 */
  async deleteAssets(seen: readonly AssetRecordEntry[]): Promise<void> {
    await this.record.commit((latest) => removeAssetEntries(latest, seen));
  }

  /**
   * 取込の反映(一覧の保存は1回)。`previewVersion` はプレビューで読んだ版で、変わっていたら中止する。
   * 一覧に同じ `id` があればその素材の中身を差し替え(名前・登録日時は残す)、無ければ新しい素材として追加する。
   * `directories` に `id` があれば、その素材の置き場所(`directoryId`)をそれにする(値が undefined = 置き場直下)。
   * 中身を差し替えずに置き場所だけを変える素材は、`files` に入れず `directories` だけに入れる。
   */
  async applyImport(
    previewVersion: number,
    files: readonly ImportedAsset[],
    directories: ReadonlyMap<string, string | undefined> = new Map(),
    deleteIds: readonly string[] = [],
    onProgress?: OnProgress
  ): Promise<void> {
    if (files.length === 0 && directories.size === 0 && deleteIds.length === 0) return;
    const now = new Date().toISOString();
    await this.record.commit(
      (latest, version) => importAssetEntries(latest, version, previewVersion, { files, directories, deleteIds }, now),
      { added: new Map(files.map((f) => [f.hash, f.blob])), onProgress }
    );
  }

  /** この端末の控えの一覧(メタデータだけ。中身は読まない)。まだ受け取っていなければ空。 */
  async readEntries(): Promise<AssetRecordEntry[]> {
    return (await this.record.cached())?.data ?? [];
  }

  /** サーバーの最新の一覧と版(取込のプレビュー用。控えにも反映する)。 */
  readLatest(): Promise<VersionedRecord<AssetRecordEntry[]>> {
    return this.record.readLatest();
  }

  /** サーバーの一覧と素材を、この端末の控えに取り込む。失敗は例外。 */
  pull(): Promise<void> {
    return this.record.pull();
  }

  /** 素材の中身をハッシュで読む。端末に無ければ null。 */
  blobOf(hash: string): Promise<Blob | null> {
    return this.blobs.get(hash);
  }

  async getAssets(): Promise<Asset[]> {
    const assets = await Promise.all((await this.readEntries()).map((e) => this.toAsset(e)));
    return assets.filter((a): a is Asset => a !== null);
  }

  async getAssetById(id: string): Promise<Asset | null> {
    const entry = (await this.readEntries()).find((e) => e.id === id);
    return entry ? this.toAsset(entry) : null;
  }

  /** サーバーにある素材の一覧(メタデータ)。サーバーの素材の一覧(正)から作る。 */
  async listRemote(): Promise<DriveMetadata[]> {
    return (await this.remoteEntries()).map((e) => ({
      driveDataId: e.id,
      fileId: "",
      parentFolderId: e.directoryId ?? "",
      lastUpdate: e.lastUpdated,
      size: e.size,
      fileName: e.name,
    }));
  }

  private async remoteEntries(): Promise<AssetRecordEntry[]> {
    return decodeRecord((await this.schedulerApi.getAssetRecord()).json, decodeAssetRecord).data;
  }

  /**
   * サーバーの素材の一覧の `id` から、素材 1 件の中身を取って返す。中身は、この端末にハッシュで保存する
   * (一覧の控えは pull が運ぶので、ここでは触らない)。失敗は例外で返す(成功のふりはしない)。
   */
  async pullRemote(id: string): Promise<Asset> {
    const entry = (await this.remoteEntries()).find((e) => e.id === id);
    if (!entry) throw new Error(`素材がサーバーにありません: ${id}`);
    let blob = await this.blobs.get(entry.hash);
    if (!blob) {
      blob = await this.apiClient.getBlob(ASSET_BLOB_ROUTE, entry.hash);
      if (!blob) throw new Error(`素材を取得できませんでした: ${id}`);
      if (!blob.size) throw new Error(`素材の中身を取得できませんでした: ${id}`);
      await this.blobs.put(entry.hash, blob);
    }
    return {
      id,
      blob,
      name: entry.name,
      uploadedAt: entry.uploadedAt,
      lastUpdated: entry.lastUpdated,
      size: entry.size,
      directoryId: entry.directoryId,
    };
  }

  private blobRemote(): HashedBlobRemote {
    return {
      exists: async (hashes) => (await this.schedulerApi.existsAssetBlobs({ hashes })).existing,
      put: (hash, blob) => this.apiClient.putBlob(ASSET_BLOB_ROUTE, hash, blob),
      get: (hash) => this.apiClient.getBlob(ASSET_BLOB_ROUTE, hash),
    };
  }
}
