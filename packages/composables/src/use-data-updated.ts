import { onScopeDispose } from "vue";
import { hostDataBus } from "./host-data-bus";
import type { DataCategory } from "@octopus/session-hub";

/**
 * 指定カテゴリのデータが更新されたとき(ホストが最新を取り込んだ後)に `handler` を呼ぶ。
 * 購読は呼んだスコープ(コンポーネント)が破棄されるときに自動で解除する。必ず setup() の同期実行中に呼ぶ。
 * @param categories 関心のあるカテゴリ(1つでも含まれる更新だけ通す)
 * @param handler 更新されたときの処理
 */
export function useDataUpdated(categories: readonly DataCategory[], handler: () => void): void {
  const off = hostDataBus.on("dataUpdated", (updated) => {
    if (updated.some((c) => categories.includes(c))) handler();
  });
  onScopeDispose(off);
}
