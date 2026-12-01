import { FixedConcurrencyPolicy, InMemoryKeyValueStorage, createFakeBlobApiClient } from "@octopus/infrastructures/testing";
import { createHashedBlobStore, StorageModule } from "@octopus/infrastructures/compositions";
import { LocalStorageService } from "@octopus/client-common/storage/local-storage-service";
import { JackpotRepository } from "../model/jackpot-repository";
import { JACKPOT_RECORD_FILE, MEMBER_EXTRAS_FILE, jackpotRecordHashes } from "../../server/jackpot-api-contract";

/** サーバーの実装(ハッシュのファイル置き場と版付きの保存)をそのまま使う、メモリ上のサーバー。 */
export function makeJackpotServer() {
  const store = createHashedBlobStore(StorageModule.Jackpot);
  const deps = { storage: new InMemoryKeyValueStorage() };
  const api = {
    getRecord: async () => store.getVersionedRecord(deps, { fileName: JACKPOT_RECORD_FILE }),
    saveRecord: async (a: { baseVersion: number; json: string }) => store.saveVersionedRecord(deps, { fileName: JACKPOT_RECORD_FILE, ...a }, jackpotRecordHashes),
    getMemberExtras: async () => store.getVersionedRecord(deps, { fileName: MEMBER_EXTRAS_FILE }),
    saveMemberExtras: async (a: { baseVersion: number; json: string }) => store.saveVersionedRecord(deps, { fileName: MEMBER_EXTRAS_FILE, ...a }, () => []),
    existsBlobs: async (a: { hashes: string[] }) => store.exists(deps, a),
    putBlob: async (a: { hash: string; dataUrl: string }) => store.put(deps, a),
    getBlob: async (a: { hash: string }) => store.get(deps, a),
  };
  const client = createFakeBlobApiClient(store, deps, "audio/mpeg");
  /** サーバーに残っているハッシュのファイルの数。 */
  const blobCount = async () => (await deps.storage.listByPrefix("jackpot-game/assets/")).length;
  const data = async () => JSON.parse((await api.getRecord()).json!).data;
  const extras = async () => JSON.parse((await api.getMemberExtras()).json ?? "null")?.data.extras ?? [];
  /** この端末の控えを開く。 */
  const open = () => new JackpotRepository(api as never, client, new FixedConcurrencyPolicy(5));
  return { api, client, blobCount, data, extras, open };
}

/** この端末の控えを消す(別の端末になる)。 */
export async function clearJackpotDevice(): Promise<void> {
  await new LocalStorageService("jackpot-game", "JackpotData").clear();
  await new LocalStorageService("jackpot-game", "MemberExtraData").clear();
  await new LocalStorageService("jackpot-game-blobs", "Blobs").clear();
}
