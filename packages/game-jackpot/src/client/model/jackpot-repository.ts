import { inject, injectable } from "tsyringe";
import { BLOB_HASH_PATTERN, HashedBlobStore, ServerRecord, VersionedRecordCache } from "@octopus/sync-engine";
import type { CommitOptions, HashedBlobRemote, UploadProgress } from "@octopus/sync-engine";
import { IApiClientToken, IConcurrencyPolicyToken } from "@octopus/infrastructures/interfaces";
import type { IApiClient, IConcurrencyPolicy, VersionedRecord } from "@octopus/infrastructures/interfaces";
import { IJackpotGameApiToken, JACKPOT_BLOB_ROUTE, jackpotRecordHashes, prizeMediaNames } from "../../server/jackpot-api-contract";
import type { JackpotGameApi, JackpotRecord, Prize, ScreenSettingRecord } from "../../server/jackpot-api-contract";
import {
  decodeJackpotRecord,
  emptyJackpotRecord,
  prizeItemOf,
  putPrize,
  putScreenSetting,
  replacePrizes,
  replaceScreenSettings,
} from "./jackpot-record";
import type { PrizeItem } from "./jackpot-record";
import { stageImported, stageMedia } from "./jackpot-media";
import type { ImportedFile } from "./jackpot-media";
import { JACKPOT_RECORD_KIND, SAVE_TIMEOUT_MS } from "./jackpot-record-kinds";
import { assertDeviceReady } from "./jackpot-device-ready";
import type { PrizeFields } from "./prize/prize";

export type { ImportedFile };

/** 一覧の行: 景品と、同じ読み取りで作った保存の前提(`seen`)。 */
export type PrizeRow = Prize & { seen: PrizeItem };

type OnProgress = (progress: UploadProgress) => void;

/**
 * ジャックポットの景品と画面設定の保存先。正はサーバーの「レコード1件」(版付き)で、この端末(IndexedDB)は pull と保存の成功で更新する控え。
 * レコード `data` は `{ prizes, screens, media }`。画像・音声は景品と画面設定からファイル名(素材の名前)で参照し、
 * 同じ名前は同じ素材として1つだけ持つ(縮小しない)。`media`(名前 → ハッシュなど)は状態として持たず、レコードを書くたびに作り直す。
 * 保存は常にサーバーの最新に当てる。控えを元にレコード全体を送ることはない。
 * 素材の中身はハッシュを名前にした別の置き場に置く。削除はレコードから外すだけで、サーバーがレコードを書くときに、外れたハッシュのファイルを消す。
 */
@injectable()
export class JackpotRepository {
  private readonly blobs = new HashedBlobStore("jackpot-game-blobs", "Blobs");
  private readonly record: ServerRecord<JackpotRecord>;

  constructor(
    @inject(IJackpotGameApiToken) private readonly jackpotApi: JackpotGameApi,
    @inject(IApiClientToken) private readonly apiClient: IApiClient,
    @inject(IConcurrencyPolicyToken) policy: IConcurrencyPolicy
  ) {
    this.record = new ServerRecord<JackpotRecord>({
      kind: JACKPOT_RECORD_KIND,
      cache: new VersionedRecordCache<JackpotRecord>("jackpot-game", "JackpotData"),
      local: this.blobs,
      remote: {
        record: {
          read: async () => (await this.jackpotApi.getRecord()).json,
          save: (args) => this.jackpotApi.saveRecord(args, { timeout: SAVE_TIMEOUT_MS }),
        },
        blobs: this.blobRemote(),
      },
      decode: decodeJackpotRecord,
      hashesOf: (data) => jackpotRecordHashes(data).filter((h) => BLOB_HASH_PATTERN.test(h)),
      pool: { concurrency: policy.maxConcurrency(JACKPOT_RECORD_KIND) },
      ready: () => assertDeviceReady(JACKPOT_RECORD_KIND),
    });
  }

  /** この端末の控え。一度も受け取っていなければサーバーから取り込む(取り込めなければ空)。 */
  async readRecord(): Promise<JackpotRecord> {
    let cached = await this.record.cached();
    if (!cached) {
      await this.record.pull().catch((e) => console.warn("[jackpot] 最新を取得できませんでした", e));
      cached = await this.record.cached();
    }
    return cached?.data ?? emptyJackpotRecord();
  }

  /** サーバーの最新のレコードと版(取込のプレビュー用。控えにも反映する)。 */
  readLatest(): Promise<VersionedRecord<JackpotRecord>> {
    return this.record.readLatest();
  }

  /** サーバーのレコードと素材を、この端末の控えに取り込む。失敗は例外。 */
  pull(): Promise<void> {
    return this.record.pull();
  }

  /** 素材の名前の中身。登録されていない・まだ手元に無い(取得の途中)なら null。 */
  async blobOf(name: string | null | undefined): Promise<Blob | null> {
    const info = name ? (await this.readRecord()).media[name] : undefined;
    const blob = info ? await this.blobs.get(info.hash) : null;
    // 種類が記録されていない中身には、索引の種類を付ける
    return blob && (blob.type || !info!.mime ? blob : new Blob([blob], { type: info!.mime }));
  }

  async getPrizes(): Promise<Prize[]> {
    return (await this.readRecord()).prizes;
  }

  async getPrizeById(id: string): Promise<Prize | null> {
    return (await this.getPrizes()).find((p) => p.id === id) ?? null;
  }

  /** 画面に出す景品の行(並び順)。 */
  async getPrizeRows(): Promise<PrizeRow[]> {
    const { prizes, media } = await this.readRecord();
    return prizes.map((p) => ({ ...p, seen: prizeItemOf(p, media) })).sort((a, b) => a.order - b.order);
  }

  async getScreenSettings(): Promise<ScreenSettingRecord[]> {
    return (await this.readRecord()).screens;
  }

  async getScreenSettingsByType(type: string): Promise<ScreenSettingRecord[]> {
    return (await this.getScreenSettings()).filter((s) => s.screenName === type);
  }

  /**
   * 景品1件を保存する。`seen` は編集を始めたときに表示していた内容(追加なら undefined)。`files` は選んだばかりの素材(名前 → 中身)。
   * 他の人が同じ景品を変えていたら `StaleEditError`。サーバーが保存を確かめるまで完了しない。
   */
  async savePrize(
    id: string,
    fields: PrizeFields,
    seen: PrizeItem | undefined,
    files: ReadonlyMap<string, Blob> = new Map(),
    onProgress?: OnProgress
  ): Promise<void> {
    const used = new Set(prizeMediaNames({ ...fields, id, order: 0 }));
    const { staged, added } = await stageMedia(new Map([...files].filter(([name]) => used.has(name))));
    await this.record.commit((latest) => putPrize(latest, id, seen, fields, staged), { added, onProgress });
  }

  /** 表示していた景品を消す(レコードの書き込みは1回)。1件でも他の人が変えていたら、全部中止する。 */
  async deletePrizes(seen: readonly PrizeItem[]): Promise<void> {
    await this.record.commit((latest) => seen.reduce((record, item) => putPrize(record, item.id, item, undefined), latest));
  }

  /** 画面設定1件を保存する。`update` はサーバーの最新の値(無ければ null)に当てる(前提が崩れていれば例外にする)。 */
  async saveScreenSetting(
    screenName: string,
    settingName: string,
    update: (current: unknown) => unknown,
    files: ReadonlyMap<string, Blob> = new Map(),
    onProgress?: OnProgress
  ): Promise<void> {
    const { staged, added } = await stageMedia(files);
    await this.record.commit((latest) => putScreenSetting(latest, screenName, settingName, update, staged), { added, onProgress });
  }

  /** 景品の取り込みを反映する(`next` が取込後の景品の全部)。`previewVersion` はプレビューで読んだ版で、変わっていたら中止する。 */
  async applyPrizeImport(
    previewVersion: number,
    next: readonly Prize[],
    newFiles: ReadonlyMap<string, ImportedFile>,
    onProgress?: OnProgress
  ): Promise<void> {
    const used = new Set(next.flatMap(prizeMediaNames));
    const { staged, added } = stageImported([...newFiles].filter(([name]) => used.has(name)));
    const options: CommitOptions = { added, onProgress };
    await this.record.commit((latest, version) => replacePrizes(latest, version, previewVersion, next, staged), options);
  }

  /** 画面設定の取り込みを反映する。`previewVersion` はプレビューで読んだ版で、変わっていたら中止する。 */
  async importScreenSettings(
    previewVersion: number,
    settings: readonly ScreenSettingRecord[],
    files: ReadonlyMap<string, Blob> = new Map(),
    onProgress?: OnProgress
  ): Promise<void> {
    const { staged, added } = await stageMedia(files);
    await this.record.commit((latest, version) => replaceScreenSettings(latest, version, previewVersion, settings, staged), { added, onProgress });
  }

  private blobRemote(): HashedBlobRemote {
    return {
      exists: async (hashes) => (await this.jackpotApi.existsBlobs({ hashes })).existing,
      put: (hash, blob) => this.apiClient.putBlob(JACKPOT_BLOB_ROUTE, hash, blob, { timeout: SAVE_TIMEOUT_MS }),
      get: (hash) => this.apiClient.getBlob(JACKPOT_BLOB_ROUTE, hash, { timeout: SAVE_TIMEOUT_MS }),
    };
  }
}
