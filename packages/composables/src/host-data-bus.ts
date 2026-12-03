import type { DataCategory } from "@octopus/session-hub";

/** データ更新の購読側。取り込みを終えたカテゴリが渡される。 */
export type DataUpdatedListener = (categories: DataCategory[]) => void;

const listeners = new Set<DataUpdatedListener>();

/**
 * ホスト端末内の「データが更新された」通知の置き場(画面が一覧を読み直すために購読する)。
 * 取り込み(`refreshHostData`)が成功したときだけ発火する。
 */
export const hostDataBus = {
  /** 購読する。戻り値は購読解除の関数。 */
  on(_event: "dataUpdated", listener: DataUpdatedListener): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  /** 購読者全員に通知する。1つの購読者の例外は他へ影響させない。 */
  emit(_event: "dataUpdated", categories: DataCategory[]): void {
    for (const l of [...listeners]) {
      try {
        l(categories);
      } catch (error) {
        console.warn("dataUpdated の購読者で例外", error);
      }
    }
  },
};
