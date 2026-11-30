/**
 * この端末の IndexedDB の後始末。正はサーバーで、端末のデータは作業用の複製。
 * IndexedDB は、サーバーの環境(instanceId)が変わったとき(未記録を含む)と、利用者が「キャッシュを削除」を押したときだけ消す。
 *
 * 状態は、別のデータベース(`octopus-app-meta`)の1件のレコード。
 * - 消し始める前に `wiping: true` を書く。全部消せたときだけ `wiping: false` と新しい instanceId を書く。
 *   途中で失敗・タイムアウトしたら `wiping` のまま残り、同期はすべて止まる(古いデータをサーバーへ送らない)。
 * - 消すたびに `epoch` を変える。同期の対象ごとに、いまの `epoch` で一度レコードをサーバーと合わせるまでは、サーバー側を正とする。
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
const syncedKey = (targetId: string) => `synced:${targetId}`;

const CLEAR_TIMEOUT_MS = 10_000;

export interface DeviceDataState {
  /** 最後に消したときに変わる値。 */
  epoch: string;
  /** この端末のデータがどのサーバー環境のものか。消している途中と「キャッシュを削除」のあとは null。 */
  instanceId: string | null;
  /** 消し終えていない。 */
  wiping: boolean;
}

/** ログインした環境に合わせて、端末のデータを消す必要があるか。未記録・消し残し・環境違いは消す。 */
export function needsReset(state: DeviceDataState | null, instanceId: string): boolean {
  return state === null || state.wiping || state.instanceId !== instanceId;
}

/** 同期してよいか。`blocked` は同期しない。`prefer-remote` は、両方にレコードがあればサーバー側を採る。 */
export type SyncGuardMode = "blocked" | "prefer-remote" | "normal";

/** 状態と、その対象のレコードを最後に合わせたときの `epoch` から、同期のしかたを決める。一度も消していない端末は `normal`。 */
export function syncGuardMode(state: DeviceDataState | null, syncedEpoch: string | undefined): SyncGuardMode {
  if (state === null) return "normal";
  if (state.wiping) return "blocked";
  return syncedEpoch === state.epoch ? "normal" : "prefer-remote";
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

export interface SyncGuard {
  mode: SyncGuardMode;
  /** `prefer-remote` の対象のレコードを合わせ終えたら呼ぶ。判定のあとに端末のデータが消されていたら、印は外れない(`epoch` が違う)。 */
  complete(): Promise<void>;
}

/** 同期の対象ごとの、いまの同期のしかた。 */
export async function readSyncGuard(targetId: string): Promise<SyncGuard> {
  const state = await readDeviceDataState();
  const synced = state ? await meta().get<string>(syncedKey(targetId)) : undefined;
  return {
    mode: syncGuardMode(state, synced),
    complete: async () => {
      if (state) await meta().save(syncedKey(targetId), state.epoch);
    },
  };
}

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
 * 端末のデータを消して、`instanceId` の環境のものとして記録し直す(null は、次のログインでもう一度確かめる)。
 * 失敗したら {@link DeviceResetError}。instanceId は記録されず、消し残しの状態のまま同期は止まる。
 */
export async function resetDeviceData(instanceId: string | null): Promise<void> {
  const epoch = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    await writeState({ epoch, instanceId: null, wiping: true });
    await clearAllAppIndexedDbs();
    await writeState({ epoch, instanceId, wiping: false });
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
