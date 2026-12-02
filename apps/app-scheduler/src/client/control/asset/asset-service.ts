import { injectable, inject } from "tsyringe";
import type { UploadProgress } from "@octopus/sync-engine";
import type { VersionedRecord } from "@octopus/infrastructures/interfaces";
import type { Asset } from "../../model/asset/asset";
import { AssetRepository } from "../../model/asset/asset-repository";
import type { ImportedAsset } from "../../model/asset/asset-repository";
import type { AssetRecordEntry } from "../../../server/scheduler-api-contract";

/** 素材(画像・音声・動画)の追加・取得・削除。保存はサーバーの応答まで待ち、変わったことは `records:changed` で知らせる。 */
@injectable()
export class AssetService {
  constructor(@inject(AssetRepository) private assetRepository: AssetRepository) {}

  addAssets(assets: Asset[], onProgress?: (progress: UploadProgress) => void): Promise<string[]> {
    return this.assetRepository.addAssets(assets, onProgress);
  }

  readEntries(): Promise<AssetRecordEntry[]> {
    return this.assetRepository.readEntries();
  }

  readLatest(): Promise<VersionedRecord<AssetRecordEntry[]>> {
    return this.assetRepository.readLatest();
  }

  pull(): Promise<void> {
    return this.assetRepository.pull();
  }

  blobOf(hash: string): Promise<Blob | null> {
    return this.assetRepository.blobOf(hash);
  }

  /** 取込の反映(一覧の保存は1回)。 */
  applyImport(
    previewVersion: number,
    files: readonly ImportedAsset[],
    directories?: ReadonlyMap<string, string | undefined>,
    deleteIds?: readonly string[],
    onProgress?: (progress: UploadProgress) => void
  ): Promise<void> {
    return this.assetRepository.applyImport(previewVersion, files, directories, deleteIds, onProgress);
  }

  getAssets(): Promise<Asset[]> {
    return this.assetRepository.getAssets();
  }

  getAssetById(id: string): Promise<Asset | null> {
    return this.assetRepository.getAssetById(id);
  }

  deleteAssets(seen: readonly AssetRecordEntry[]): Promise<void> {
    return this.assetRepository.deleteAssets(seen);
  }
}
