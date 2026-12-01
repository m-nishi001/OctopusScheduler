import { ref } from "vue";
import { container } from "tsyringe";
import { JackpotRepository } from "@model/jackpot-repository";
import type { PrizeRow } from "@model/jackpot-repository";
import { PrizeService } from "@control/prize/prize-service";

/** 景品の管理画面の状態と操作(一覧・選択・削除)。 */
export function usePrizes(prizeRepoArg?: JackpotRepository, prizeServiceArg?: PrizeService) {
  const prizeRepo = prizeRepoArg || container.resolve(JackpotRepository);
  const prizeService = prizeServiceArg || container.resolve(PrizeService);

  const prizes = ref<PrizeRow[]>([]);
  const selectedPrizes = ref<string[]>([]);

  /** 景品を並び順で読み直す。 */
  const fetchPrizes = async () => {
    try {
      prizes.value = await prizeRepo.getPrizeRows();
    } catch (e) {
      console.error("Failed to fetch prizes", e);
      prizes.value = [];
    }
  };

  /** 表示していた景品を消す(書き込みは1回)。選択からも外す。失敗は例外。 */
  const deletePrizes = async (rows: readonly PrizeRow[]) => {
    if (!rows.length) return;
    await prizeService.deletePrizes(rows.map((row) => row.seen));
    const gone = new Set(rows.map((row) => row.id));
    selectedPrizes.value = selectedPrizes.value.filter((id) => !gone.has(id));
  };

  return { prizes, selectedPrizes, fetchPrizes, deletePrizes };
}
