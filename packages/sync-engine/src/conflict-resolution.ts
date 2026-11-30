export type SyncAction = "push" | "pull" | "skip";

export interface SyncSide {
  updatedAt: number;
}

/**
 * ローカル/リモートの更新日時を比較し、どちら向きに同期すべきかを判定する
 * 純粋関数(Last-Write-Wins)。ネットワークやストレージに依存しないため、
 * 単体でテストできる。
 *
 * - 片方だけ存在する場合は、存在する側に合わせる(push/pull)。
 * - 両方存在する場合は、更新日時が新しい側に合わせる。
 * - 両方存在しない、または更新日時が等しい場合は何もしない(skip)。
 * - `preferRemote`(端末のデータを消したあと、最初の同期が成功するまで)は、両方にあれば更新日時に関わらず pull。
 *   取り込み前に端末で作った、中身の足りないレコードが、サーバーを上書きしないようにする。
 *   サーバーに無ければ push のまま。
 */
export function resolveSyncAction(
  local: SyncSide | null,
  remote: SyncSide | null,
  options: { preferRemote?: boolean } = {}
): SyncAction {
  if (!local && !remote) return "skip";
  if (!local) return "pull";
  if (!remote) return "push";
  if (options.preferRemote) return "pull";
  if (local.updatedAt > remote.updatedAt) return "push";
  if (remote.updatedAt > local.updatedAt) return "pull";
  return "skip";
}
