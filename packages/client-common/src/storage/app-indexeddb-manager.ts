/**
 * この端末の IndexedDB の後始末。正はサーバーで、端末のデータは控え。
 * IndexedDB は、サーバーの環境(instanceId)が変わったとき(未記録を含む)と、利用者が「キャッシュを削除」を押したときだけ消す
 * (版が戻る新しい環境では、古い控えが「新しい版」として残ってしまうため)。
 *
 * 状態は、別のデータベース(`octopus-app-meta`)の1件のレコード `{ instanceId }`。
 * 消し始める前に null を書き、全部消せたときだけ新しい instanceId を書く。null のままなら、次のログインでもう一度消す。
 */
import { LocalStorageService } from "./local-storage-service";

/** アプリが作るデータベースの全部。増やしたらここにも足す(`app-indexeddb-manager.spec.ts` が、ソースと突き合わせる)。 */
export const APP_DB_NAMES = [
  "octopus-scheduler",
  "octopus-scheduler-asset-blobs",
  "jackpot-game",
  "jackpot-game-blobs",
  "quiz-game",
  "quiz-game-blobs",
  "octopus-cache",
] as const;

/** この端末の状態を持つデータベース(消去の対象にしない)。 */
export const APP_META_DB = "octopus-app-meta";
const META_STORE = "meta";
const STATE_KEY = "state";

const CLEAR_TIMEOUT_MS = 10_000;

export interface DeviceDataState {
  /** この端末のデータがどのサーバー環境のものか。消している途中・消し残し・「キャッシュを削除」のあとは null。 */
  instanceId: string | null;
}

/** ログインした環境に合わせて、端末のデータを消す必要があるか。未記録・消し残し・環境違いは消す。 */
export function needsReset(state: DeviceDataState | null, instanceId: string): boolean {
  return state?.instanceId !== instanceId;
}

/** 端末のデータを消せなかった(次のログインでやり直す)。 */
export class DeviceResetError extends Error {
  constructor(cause?: unknown) {
    super("この端末に残っている古いデータを消せませんでした。このアプリのほかのタブを閉じて、もう一度お試しください。", { cause });
    this.name = "DeviceResetError";
  }
}

let metaStorage: LocalStorageService | null = null;
const meta = () => (metaStorage ??= new LocalStorageService(APP_META_DB, META_STORE));

/** この端末の状態。一度も記録していなければ null。 */
export async function readDeviceDataState(): Promise<DeviceDataState | null> {
  return (await meta().get<DeviceDataState>(STATE_KEY)) ?? null;
}

const writeState = (state: DeviceDataState) => meta().save(STATE_KEY, state);

/**
 * データベースの中身(全ストア)を消す。データベースそのものは消さない: `deleteDatabase` は、開いたままの接続
 * (このタブの localforage や別のタブ)があると待たされる。中身を消すだけなら待たされず、開いた接続はそのまま使える。
 * 時間内に終わらなければ失敗にする(成功とはみなさない)。
 */
export function clearDatabase(name: string, timeoutMs: number = CLEAR_TIMEOUT_MS): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let transaction: IDBTransaction | null = null;
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error === undefined) resolve();
      else reject(error);
    };
    const timer = setTimeout(() => {
      finish(new Error(`データベース ${name} の削除が時間内に終わりませんでした`));
      try {
        transaction?.abort();
      } catch {
        // すでに終わっている
      }
    }, timeoutMs);

    try {
      const request = indexedDB.open(name);
      let absent = false;
      request.onupgradeneeded = (event) => {
        // 無いデータベースは作らない(消すものが無い)
        if (event.oldVersion === 0) {
          absent = true;
          request.transaction?.abort();
        }
      };
      request.onerror = (event) => {
        event.preventDefault();
        finish(absent ? undefined : request.error ?? new Error(`データベース ${name} を開けませんでした`));
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        // タイムアウトのあとに開けても、何もしない
        if (settled) return db.close();
        try {
          const stores = Array.from(db.objectStoreNames);
          if (stores.length === 0) {
            db.close();
            return finish();
          }
          const tx = db.transaction(stores, "readwrite");
          transaction = tx;
          for (const store of stores) tx.objectStore(store).clear();
          tx.oncomplete = () => {
            db.close();
            finish();
          };
          tx.onabort = () => {
            db.close();
            finish(tx.error ?? new Error(`データベース ${name} を消せませんでした`));
          };
        } catch (e) {
          db.close();
          finish(e);
        }
      };
    } catch (e) {
      finish(e);
    }
  });
}

/** アプリのデータベースの中身を全部消す(並列)。1つでも消せなければ例外。 */
export async function clearAllAppIndexedDbs(): Promise<void> {
  await Promise.all(APP_DB_NAMES.map((name) => clearDatabase(name)));
}

/**
 * 端末のデータを消して、`instanceId` の環境のものとして記録し直す(null は、次のログインでもう一度消す)。
 * 失敗したら {@link DeviceResetError}。instanceId は記録されない。
 */
export async function resetDeviceData(instanceId: string | null): Promise<void> {
  try {
    await writeState({ instanceId: null });
    await clearAllAppIndexedDbs();
    await writeState({ instanceId });
  } catch (e) {
    throw new DeviceResetError(e);
  }
}

/** 端末のデータが `instanceId` の環境のものでなければ消す。同じ環境なら何もしない(ログインのたびには消さない)。 */
export async function ensureDeviceDataFor(instanceId: string): Promise<void> {
  let state: DeviceDataState | null;
  try {
    state = await readDeviceDataState();
  } catch (e) {
    throw new DeviceResetError(e);
  }
  if (needsReset(state, instanceId)) await resetDeviceData(instanceId);
}

/** この端末が使っている保存容量(バイト)。分からない環境では null。 */
export async function getStorageUsage(): Promise<number | null> {
  try {
    const estimate = await globalThis.navigator?.storage?.estimate();
    return estimate?.usage ?? null;
  } catch {
    return null;
  }
}
