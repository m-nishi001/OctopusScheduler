import { injectable, inject } from "tsyringe";
import type { UploadProgress } from "@octopus/sync-engine";
import { JackpotRepository } from "../../model/jackpot-repository";
import type { PrizeDto } from "./dto/prize-dto";
import { fromPrize } from "./dto/prize-dto";
import type { PrizeFields } from "../../model/prize/prize";
import type { PrizeItem } from "../../model/jackpot-record";

/** 景品の取得・保存・削除。 */
@injectable()
export class PrizeService {
  constructor(@inject(JackpotRepository) private readonly repo: JackpotRepository) {}

  async fetchPrizes(): Promise<PrizeDto[]> {
    const prizes = await this.repo.getPrizes();
    return prizes.map(fromPrize);
  }

  /**
   * 景品を保存する。`id` は画面を開いた時点で決めた id(追加の押し直しが二重にならない)。
   * `seen` は編集を始めたときに表示していた内容(追加なら undefined)。`files` は選んだばかりの素材(名前 → 中身)。
   */
  savePrize(
    id: string,
    fields: PrizeFields,
    seen: PrizeItem | undefined,
    files?: ReadonlyMap<string, Blob>,
    onProgress?: (progress: UploadProgress) => void
  ): Promise<void> {
    return this.repo.savePrize(id, fields, seen, files, onProgress);
  }

  /** 表示していた景品をまとめて消す。 */
  deletePrizes(seen: readonly PrizeItem[]): Promise<void> {
    return this.repo.deletePrizes(seen);
  }
}
