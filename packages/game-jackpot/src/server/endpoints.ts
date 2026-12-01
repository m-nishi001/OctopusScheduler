/**
 * jackpot-game の GAS エンドポイント。
 *
 * 各ハンドラは「引数パース -> use-case 呼び出し -> ApiResponse に詰めて
 * JSON.stringify」という薄い層のみを担う。
 */
import { respond, IKeyValueStorageToken, ILockToken } from "@octopus/infrastructures/interfaces";
import { container } from "tsyringe";
import type { IKeyValueStorage, ILock, SaveVersionedRecordArgs } from "@octopus/infrastructures/interfaces";
import type { JackpotGameEndpointName } from "./jackpot-api-contract";
import { JACKPOT_GAME_PREFIX, JACKPOT_RECORD_FILE, MEMBER_EXTRAS_FILE, jackpotRecordHashes } from "./jackpot-api-contract";

import { createHashedBlobStore, StorageModule } from "@octopus/infrastructures/compositions";
import { secure } from "@octopus/accounts/secure";

/** 景品・画面設定のレコードと、レコードが参照する素材の中身(内容のハッシュを名前にしたファイル)の保存。 */
const store = createHashedBlobStore(StorageModule.Jackpot);

function resolveDeps() {
  return {
    storage: container.resolve<IKeyValueStorage>(IKeyValueStorageToken),
    lock: container.resolve<ILock>(ILockToken),
  };
}

declare let _jackpotGame_getRecord: () => Promise<string>;
declare let _jackpotGame_saveRecord: (args: SaveVersionedRecordArgs) => Promise<string>;
declare let _jackpotGame_existsBlobs: (args: { hashes: string[] }) => Promise<string>;
declare let _jackpotGame_putBlob: (args: { hash: string; dataUrl: string }) => Promise<string>;
declare let _jackpotGame_getBlob: (args: { hash: string }) => Promise<string>;
declare let _jackpotGame_getMemberExtras: () => Promise<string>;
declare let _jackpotGame_saveMemberExtras: (args: SaveVersionedRecordArgs) => Promise<string>;

_jackpotGame_getRecord = async (): Promise<string> =>
  respond(() => store.getVersionedRecord(resolveDeps(), { fileName: JACKPOT_RECORD_FILE }));

_jackpotGame_saveRecord = async (args: SaveVersionedRecordArgs): Promise<string> =>
  respond(() =>
    store.saveVersionedRecord(resolveDeps(), { fileName: JACKPOT_RECORD_FILE, baseVersion: args.baseVersion, json: args.json }, jackpotRecordHashes)
  );

_jackpotGame_existsBlobs = async (args: { hashes: string[] }): Promise<string> =>
  respond(() => store.exists(resolveDeps(), args));

_jackpotGame_putBlob = async (args: { hash: string; dataUrl: string }): Promise<string> =>
  respond(() => store.put(resolveDeps(), args));

_jackpotGame_getBlob = async (args: { hash: string }): Promise<string> =>
  respond(() => store.get(resolveDeps(), args));

// メンバーの拡張設定は、ファイル名をサーバーが固定する(画面・設定のレコードを版の確認なしに書き換える経路を作らない)。素材は参照しない。
_jackpotGame_getMemberExtras = async (): Promise<string> =>
  respond(() => store.getVersionedRecord(resolveDeps(), { fileName: MEMBER_EXTRAS_FILE }));

_jackpotGame_saveMemberExtras = async (args: SaveVersionedRecordArgs): Promise<string> =>
  respond(() =>
    store.saveVersionedRecord(resolveDeps(), { fileName: MEMBER_EXTRAS_FILE, baseVersion: args.baseVersion, json: args.json }, () => [])
  );

// 認可ポリシー。読み取りも書き込みも管理者のみ(投影用の実行画面もログインして使う。参加者はセッションの公開エンドポイントだけを使う)。
_jackpotGame_getRecord = secure("admin", _jackpotGame_getRecord);
_jackpotGame_saveRecord = secure("admin", _jackpotGame_saveRecord);
_jackpotGame_existsBlobs = secure("admin", _jackpotGame_existsBlobs);
_jackpotGame_putBlob = secure("admin", _jackpotGame_putBlob);
_jackpotGame_getBlob = secure("admin", _jackpotGame_getBlob);
_jackpotGame_getMemberExtras = secure("admin", _jackpotGame_getMemberExtras);
_jackpotGame_saveMemberExtras = secure("admin", _jackpotGame_saveMemberExtras);

/** Cloudflare Worker から直接importして呼び出すためのハンドラ一覧。putBlob / getBlob(base64 のデータURL)は GAS 専用で、Cloudflare はバイナリの `/blobs` で送受信するため含めない。 */
export const JACKPOT_GAME_HANDLERS: Record<Exclude<JackpotGameEndpointName, "putBlob" | "getBlob">, (args: any) => Promise<string>> = {
  getRecord: _jackpotGame_getRecord,
  saveRecord: _jackpotGame_saveRecord,
  existsBlobs: _jackpotGame_existsBlobs,
  getMemberExtras: _jackpotGame_getMemberExtras,
  saveMemberExtras: _jackpotGame_saveMemberExtras,
};

export { JACKPOT_GAME_PREFIX };
