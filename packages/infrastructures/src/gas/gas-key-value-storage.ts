import { injectable } from "tsyringe";
import {
  StorageCapacityError,
  StorageNotConfiguredError,
  utf8ByteLength,
  type IKeyValueStorage,
  type StoredItemContent,
  type StoredItemMeta,
} from "../interfaces/key-value-storage";

/** 保存先ルートとなる Drive フォルダIDを登録する ScriptProperty のキー。 */
export const ROOT_FOLDER_PROPERTY_KEY = "OCTOPUS_ROOT_FOLDER_ID";

/** ScriptProperty の 1 値あたりの上限(公称 9KB)に、余裕を持たせた値。 */
export const GAS_MAX_SCALAR_BYTES = 9000;

/** フォルダ作成時のスクリプトロック待機上限(ms)。 */
const FOLDER_LOCK_TIMEOUT_MS = 10000;

/**
 * IKeyValueStorage の GAS 実装。
 *
 * 単純な文字列値(get/set)は PropertiesService、内容付きの値(putText, putBinary,
 * getContent, getContentAsText, stat, listByPrefix, delete)は DriveApp に委譲する。
 * 内容付きの値のキーはルート相対の論理パス `"<dir>/.../<localName>"`
 * (組み立ては compositions/storage-paths.ts)で、ScriptProperty
 * `OCTOPUS_ROOT_FOLDER_ID` のフォルダ配下のサブフォルダ階層にそのまま対応する
 * (書き込み時にサブフォルダは自動作成する)。ルート未設定は
 * StorageNotConfiguredError を投げる。
 */
@injectable()
export class GasKeyValueStorage implements IKeyValueStorage {
  readonly maxScalarBytes = GAS_MAX_SCALAR_BYTES;

  async get(key: string): Promise<string | null> {
    return PropertiesService.getScriptProperties().getProperty(key);
  }

  /**
   * 上限(1 値 約 9KB・全体 約 500KB)を超えるときは、GAS の分かりにくい例外ではなく
   * {@link StorageCapacityError} で、何が原因かを伝える。
   */
  async set(key: string, value: string): Promise<void> {
    const bytes = utf8ByteLength(value);
    if (bytes > this.maxScalarBytes) {
      throw new StorageCapacityError(
        `保存できる大きさの上限(約9KB)を超えました(${key}: ${bytes}バイト)。人数や件数を減らしてください。`
      );
    }
    try {
      PropertiesService.getScriptProperties().setProperty(key, value);
    } catch (error) {
      if (/quota|exceed|limit/i.test(error instanceof Error ? error.message : String(error))) {
        throw new StorageCapacityError(
          "保存先の合計の容量(約500KB)がいっぱいです。終わったセッションなど、不要なデータの整理が必要です。"
        );
      }
      throw error;
    }
  }

  async deleteScalar(key: string): Promise<void> {
    PropertiesService.getScriptProperties().deleteProperty(key);
  }

  async deleteScalars(keys: string[]): Promise<void> {
    const properties = PropertiesService.getScriptProperties();
    for (const key of keys) properties.deleteProperty(key);
  }

  async deleteMany(keys: string[]): Promise<void> {
    for (const key of keys) await this.delete(key);
  }

  async deleteScalarsByPrefix(prefix: string): Promise<number> {
    const properties = PropertiesService.getScriptProperties();
    const keys = properties.getKeys().filter((key) => key.startsWith(prefix));
    for (const key of keys) properties.deleteProperty(key);
    return keys.length;
  }

  /** ルートフォルダを返す。未設定・参照不能なら StorageNotConfiguredError。 */
  private rootFolder(): GoogleAppsScript.Drive.Folder {
    const id = PropertiesService.getScriptProperties().getProperty(ROOT_FOLDER_PROPERTY_KEY);
    if (!id) {
      throw new StorageNotConfiguredError(
        `ScriptProperties '${ROOT_FOLDER_PROPERTY_KEY}' is not configured. ` +
          "Set it to the ID of the Google Drive folder used as the storage root."
      );
    }
    try {
      return DriveApp.getFolderById(id);
    } catch {
      throw new StorageNotConfiguredError(
        `ScriptProperties '${ROOT_FOLDER_PROPERTY_KEY}' ('${id}') does not point to an accessible Drive folder.`
      );
    }
  }

  private splitKey(key: string): { dir: string; localName: string } {
    const idx = key.lastIndexOf("/");
    if (idx === -1) {
      throw new Error(`Invalid storage key (missing "<dir>/" prefix): ${key}`);
    }
    return { dir: key.slice(0, idx), localName: key.slice(idx + 1) };
  }

  /**
   * parent 直下の name フォルダを返す。同名が複数ある場合(過去の競合で重複した場合)は
   * 作成日時が最古のものを常に採用し、読み書き先がぶれないようにする。無ければ null。
   */
  private findChildFolder(
    parent: GoogleAppsScript.Drive.Folder,
    name: string
  ): GoogleAppsScript.Drive.Folder | null {
    const children = parent.getFoldersByName(name);
    let canonical: GoogleAppsScript.Drive.Folder | null = null;
    while (children.hasNext()) {
      const candidate = children.next();
      if (
        !canonical ||
        candidate.getDateCreated().getTime() < canonical.getDateCreated().getTime()
      ) {
        canonical = candidate;
      }
    }
    return canonical;
  }

  /**
   * 無ければ作成して返す。getFoldersByName→createFolder は非アトミックで、並行する初回書き込みが
   * 同名フォルダを重複作成するため、作成が必要な時だけスクリプトロックを取り、ロック内で再確認する。
   */
  private createChildFolderOnce(
    parent: GoogleAppsScript.Drive.Folder,
    name: string
  ): GoogleAppsScript.Drive.Folder {
    const lock = LockService.getScriptLock();
    // すでに保持している(レコードの保存の中など)ときは、取り直しも解放もしない。内側で解放すると、外側のロックが外れる。
    if (lock.hasLock()) return this.findChildFolder(parent, name) ?? parent.createFolder(name);
    try {
      lock.waitLock(FOLDER_LOCK_TIMEOUT_MS);
    } catch {
      throw new Error("Server is busy, please try again.");
    }
    try {
      return this.findChildFolder(parent, name) ?? parent.createFolder(name);
    } finally {
      lock.releaseLock();
    }
  }

  /** root から dir を辿る。create=false で存在しない場合は null。 */
  private resolveDir(
    dir: string,
    create: boolean
  ): GoogleAppsScript.Drive.Folder | null {
    let folder = this.rootFolder();
    for (const name of dir.split("/")) {
      const child = this.findChildFolder(folder, name);
      if (child) {
        folder = child;
      } else if (create) {
        folder = this.createChildFolderOnce(folder, name);
      } else {
        return null;
      }
    }
    return folder;
  }

  private toMeta(
    file: GoogleAppsScript.Drive.File,
    dir: string,
    localName: string
  ): StoredItemMeta {
    return {
      key: `${dir}/${localName}`,
      mimeType: file.getMimeType() || "application/octet-stream",
      size: file.getSize(),
      createdAt: new Date(file.getDateCreated().getTime()).toISOString(),
      updatedAt: new Date(file.getLastUpdated().getTime()).toISOString(),
    };
  }

  /**
   * 書き込む。テキストで、すでにファイルがあれば**そのファイルの内容を書き換える**（ファイルの ID が変わらないので、
   * 直後の読み取りが古い/空の結果にならない。「捨てて作り直す」と、Drive の検索の反映が遅れたときに、
   * 読み取りが「無い」になって空で上書きしてしまう）。バイナリはファイルを作り直す。
   */
  private upsert(
    key: string,
    blob: GoogleAppsScript.Base.Blob,
    text?: string
  ): StoredItemMeta {
    const { dir, localName } = this.splitKey(key);
    const folder = this.resolveDir(dir, true)!;
    const existing = folder.getFilesByName(localName);
    if (existing.hasNext()) {
      const file = existing.next();
      if (text !== undefined) {
        file.setContent(text);
        return this.toMeta(file, dir, localName);
      }
      file.setTrashed(true);
    }
    const file = folder.createFile(blob);
    file.setName(localName);
    return this.toMeta(file, dir, localName);
  }

  /** key のファイルを探す。無いときだけ null。Drive の読み取りの失敗は例外(「無い」と取り違えて上書きされないように)。 */
  private findFile(
    key: string
  ): { file: GoogleAppsScript.Drive.File; dir: string; localName: string } | null {
    const { dir, localName } = this.splitKey(key);
    const folder = this.resolveDir(dir, false);
    if (!folder) return null;
    const files = folder.getFilesByName(localName);
    if (!files.hasNext()) return null;
    return { file: files.next(), dir, localName };
  }

  async putText(key: string, content: string, mimeType: string): Promise<StoredItemMeta> {
    const { localName } = this.splitKey(key);
    return this.upsert(key, Utilities.newBlob(content, mimeType, localName), content);
  }

  async putBinary(key: string, contentBase64: string, mimeType: string): Promise<StoredItemMeta> {
    const { localName } = this.splitKey(key);
    const bytes = Utilities.base64Decode(contentBase64);
    return this.upsert(key, Utilities.newBlob(bytes, mimeType, localName));
  }

  /** GAS のバイトは符号つき(-128〜127)なので、符号つきにして渡す。 */
  async putBytes(key: string, bytes: Uint8Array, mimeType: string): Promise<StoredItemMeta> {
    const { localName } = this.splitKey(key);
    const signed = Array.from(bytes, (b) => (b > 127 ? b - 256 : b));
    return this.upsert(key, Utilities.newBlob(signed, mimeType, localName));
  }

  async getBytes(key: string): Promise<{ meta: StoredItemMeta; bytes: Uint8Array } | null> {
    const found = this.findFile(key);
    if (!found) return null;
    return {
      meta: this.toMeta(found.file, found.dir, found.localName),
      bytes: Uint8Array.from(found.file.getBlob().getBytes()),
    };
  }

  async getContent(key: string): Promise<StoredItemContent | null> {
    const found = this.findFile(key);
    if (!found) return null;
    return {
      meta: this.toMeta(found.file, found.dir, found.localName),
      contentBase64: Utilities.base64Encode(found.file.getBlob().getBytes()),
    };
  }

  async getContentAsText(key: string): Promise<string | null> {
    const found = this.findFile(key);
    return found ? found.file.getBlob().getDataAsString() : null;
  }

  async stat(key: string): Promise<StoredItemMeta | null> {
    const found = this.findFile(key);
    return found ? this.toMeta(found.file, found.dir, found.localName) : null;
  }

  // prefix は `<dir>/<localPrefix>` 形式。dir 直下のファイルだけを対象にする
  // (パスと1対1に対応させるため、サブフォルダは再帰しない)。
  async listByPrefix(prefix: string): Promise<StoredItemMeta[]> {
    const { dir, localName: localPrefix } = this.splitKey(prefix);
    const folder = this.resolveDir(dir, false);
    if (!folder) return [];
    const out: StoredItemMeta[] = [];
    const files = folder.getFiles();
    while (files.hasNext()) {
      const file = files.next();
      if (!localPrefix || file.getName().startsWith(localPrefix)) {
        out.push(this.toMeta(file, dir, file.getName()));
      }
    }
    return out;
  }

  async delete(key: string): Promise<StoredItemMeta | null> {
    const found = this.findFile(key);
    if (!found) return null;
    const meta = this.toMeta(found.file, found.dir, found.localName);
    found.file.setTrashed(true);
    return meta;
  }
}
