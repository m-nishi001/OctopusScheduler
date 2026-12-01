import { readSyncGuard } from "@octopus/client-common/storage/app-indexeddb-manager";

/** この端末のデータを使ってよいか。古いデータを消し終えていなければ例外。 */
export async function assertDeviceReady(kind: string): Promise<void> {
  if ((await readSyncGuard(kind)).mode === "blocked") {
    throw new Error("この端末の古いデータを消し終えていません。ログインし直してください。");
  }
}
