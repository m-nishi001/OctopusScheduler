/** メンバーの拡張設定の書き換え(依存を持たない純粋関数。画面の保存先とコマンドラインのツールが共用する)。 */
import { DEFAULT_ELIGIBLE } from "./eligibility";
import type { JackpotMemberExtra } from "./jackpot-member-extra";

/** 渡した人の設定を反映する(省略した項目は今の値を保つ)。`extras` を書き換える。 */
export function mergeMemberExtras(
  extras: Map<string, JackpotMemberExtra>,
  rows: readonly { id: string; weight?: number; eligible?: boolean }[]
): void {
  for (const row of rows) {
    const current = extras.get(row.id);
    extras.set(row.id, {
      memberId: row.id,
      weight: row.weight ?? current?.weight,
      eligible: row.eligible ?? current?.eligible ?? DEFAULT_ELIGIBLE,
    });
  }
}
