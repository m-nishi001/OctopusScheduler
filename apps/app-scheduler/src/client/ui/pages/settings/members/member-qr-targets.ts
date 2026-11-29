import type { Member } from "@octopus/accounts";

/** 受付QRの発行・無効化を、サーバーに1回で頼む人数(1回の処理時間と同時リクエスト数を抑え、進捗も見せる)。 */
export const QR_BATCH_SIZE = 10;

export type QrTarget = "selected" | "all" | "missing";

/** 一括操作の対象の候補。管理者は受付QRの対象外。 */
export function memberQrTargets(members: Member[], selectedIds: string[]): Record<QrTarget, Member[]> {
  const all = members.filter((m) => !m.isAdmin);
  const selected = new Set(selectedIds);
  return {
    selected: all.filter((m) => selected.has(m.id)),
    all,
    missing: all.filter((m) => !m.hasLoginKey),
  };
}

/** `items` を `QR_BATCH_SIZE` 件ずつ順に処理し、1回終わるごとに処理済みの件数を知らせる。失敗したらそこで中断する。 */
export async function inQrBatches<T>(items: T[], run: (batch: T[]) => Promise<void>, onProgress: (done: number) => void): Promise<void> {
  for (let i = 0; i < items.length; i += QR_BATCH_SIZE) {
    const batch = items.slice(i, i + QR_BATCH_SIZE);
    await run(batch);
    onProgress(i + batch.length);
  }
}
