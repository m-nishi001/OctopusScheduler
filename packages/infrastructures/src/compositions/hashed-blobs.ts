/**
 * サーバー側: 「一覧(レコード)1件 + 内容のハッシュを名前にしたファイル」の保存。
 *
 * 一覧が正で、ファイル(画像・音声など)はハッシュで参照される。ファイルは中身が変わらないので、
 * 保存・確認・取得だけがあり、削除は「一覧から外れたものを、一覧を書くときに消す」だけ
 * (メンバーの名簿と写真の `orphanPhotos` と同じ形)。
 * - 一覧を書くのはロックの中。前の一覧が参照していて新しい一覧が参照していないハッシュだけを消す。
 *   別の端末が上げた直後の(まだどの一覧にも載っていない)ファイルは、前の一覧にも無いので消えない。
 * - 一覧が参照するファイルが無いまま書くことは無い(ロックの中で確かめ、足りなければ書かずに断る)。
 *   別の端末の一覧の保存で消えたファイルを、確認のあとに指してしまう場合の安全弁。
 */
import { MAX_BLOB_BYTES } from "../interfaces/blob-limits";
import { DomainError } from "../interfaces/domain-error";
import type { IKeyValueStorage } from "../interfaces/key-value-storage";
import type { ILock } from "../interfaces/lock";
import { parseRecord, serializeRecord, type SaveRecordResult, type SaveVersionedRecordArgs } from "../interfaces/versioned-record";
import { createDriveAssets } from "./drive-assets";
import { decodeItemId, encodeLocalName, makeKey, splitKey } from "./item-key-naming";
import { StorageKind, storageNamespace, storagePath, type StorageModuleName } from "./storage-paths";

/** ハッシュの形(SHA-256 の先頭32桁・16進の小文字)。クライアントの `hashBlob` と同じ。 */
export const BLOB_HASH_PATTERN = /^[0-9a-f]{32}$/;
/** 1つのファイルの上限(デコード後のバイト数)。クライアントと共有する定義は interfaces/blob-limits.ts。 */
export { MAX_BLOB_BYTES };
/** `existsBlobs` で一度に確かめられる件数。 */
export const MAX_BLOBS_PER_EXISTS = 500;

const BLOB_FILE_NAME = "blob";
const LOCK_TIMEOUT_MS = 10_000;

/** 一覧が参照しているファイルが、サーバーに無い。リトライしても同じなので DomainError(次の同期でファイルを上げ直してから、また一覧を送る)。 */
export class MissingBlobsError extends DomainError {
  constructor(readonly hashes: string[]) {
    super(`Record refers to blobs that are not stored: ${hashes.join(", ")}`);
    this.name = "MissingBlobsError";
  }
}

export interface HashedBlobDeps {
  storage: IKeyValueStorage;
}

export interface RecordDeps extends HashedBlobDeps {
  /** 一覧の更新を直列化する。未指定なら排他しない(テスト用)。 */
  lock?: ILock;
}

function assertHashes(hashes: unknown, max: number): asserts hashes is string[] {
  if (!Array.isArray(hashes)) throw new DomainError("hashes is required");
  if (hashes.length > max) throw new DomainError(`Too many blobs requested (max ${max})`);
  for (const h of hashes) {
    if (typeof h !== "string" || !BLOB_HASH_PATTERN.test(h)) throw new DomainError(`Invalid blob hash: "${String(h)}"`);
  }
}

/** base64 をデコードしたあとのバイト数。 */
function decodedBytes(base64: string): number {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return (base64.length / 4) * 3 - padding;
}

/** バイト列の内容のハッシュ(SHA-256 の先頭32桁)。クライアントの `hashBlob` と同じ値になる。Cloudflare(Web Crypto がある環境)で使う。 */
export async function hashBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest).slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 受け取った種類(MIME)が `type/subtype` の形でなければ、中身を問わない種類にする。 */
function sanitizeMime(mime: string | null | undefined): string {
  return mime && /^[a-z]+\/[a-z0-9.+-]+$/i.test(mime) ? mime.toLowerCase() : "application/octet-stream";
}

const DATA_URL_HEADER = /^data:([a-z]+\/[a-z0-9.+-]+);base64,/;

/**
 * あるモジュールの「ハッシュのファイル置き場」と、その一覧(レコード)の保存。
 * 各ゲームのエンドポイントは、これを1つ作って呼ぶだけにする。
 */
export function createHashedBlobStore(module: StorageModuleName) {
  const assets = createDriveAssets(module, StorageKind.Assets);

  const storedHashes = async (deps: HashedBlobDeps): Promise<Set<string>> =>
    new Set((await assets.listMetadata(deps)).map((m) => m.driveDataId));

  const removeBlobs = async (deps: HashedBlobDeps, hashes: string[]): Promise<void> => {
    await Promise.all(
      hashes.map(async (hash) => {
        const prefix = `${module}/${StorageKind.Assets}/${hash}_`;
        for (const item of await deps.storage.listByPrefix(prefix)) await deps.storage.delete(item.key);
      })
    );
  };

  const blobKey = (hash: string): string => makeKey(storageNamespace(module, StorageKind.Assets), encodeLocalName(hash, BLOB_FILE_NAME));

  const recordKey = (fileName: string): string => storagePath(module, StorageKind.Json, fileName);

  return {
    /**
     * バイト列そのものでファイルを保存する(Cloudflare の `/blobs`)。サイズの上限と、ハッシュと中身の一致を確かめてから書く
     * (一致しない中身で、同じハッシュの正しいファイルを上書きしないため)。
     */
    async putBytes(deps: HashedBlobDeps, args: { hash: string; bytes: Uint8Array; mime?: string | null }): Promise<void> {
      assertHashes([args.hash], 1);
      if (args.bytes.byteLength > MAX_BLOB_BYTES) throw new DomainError(`Blob is too large (max ${MAX_BLOB_BYTES} bytes)`);
      if ((await hashBytes(args.bytes)) !== args.hash) throw new DomainError("Blob content does not match its hash");
      await deps.storage.putBytes(blobKey(args.hash), args.bytes, sanitizeMime(args.mime));
    },

    /** ファイルをバイト列そのもので返す(Cloudflare の `/blobs`)。保存されていなければ null。 */
    async getBytes(deps: HashedBlobDeps, args: { hash: string }): Promise<{ bytes: Uint8Array; mime: string } | null> {
      assertHashes([args.hash], 1);
      const found = await deps.storage.getBytes(blobKey(args.hash));
      return found ? { bytes: found.bytes, mime: found.meta.mimeType } : null;
    },

    /** ファイルを保存する(GAS 用。データURLで受け取る)。種類(MIME)とサイズだけを確かめる(書けるのは管理者のみなので、ハッシュと中身の一致は見ない)。 */
    async put(deps: HashedBlobDeps, args: { hash: string; dataUrl: string }): Promise<void> {
      assertHashes([args.hash], 1);
      const header = typeof args.dataUrl === "string" ? DATA_URL_HEADER.exec(args.dataUrl.slice(0, 200)) : null;
      if (!header) throw new DomainError("Blob must be a base64 data URL");
      if (decodedBytes(args.dataUrl.slice(header[0].length)) > MAX_BLOB_BYTES) {
        throw new DomainError(`Blob is too large (max ${MAX_BLOB_BYTES} bytes)`);
      }
      await assets.save(deps, {
        metadata: { driveDataId: args.hash, fileId: "", parentFolderId: "", lastUpdate: "" },
        fileName: BLOB_FILE_NAME,
        fileKind: header[1],
        fileDataUrl: args.dataUrl,
        uploadDate: "",
        parentFolderId: "",
      });
    },

    /** 渡したハッシュのうち、保存されているもの。保存先の一覧を1回だけ引く。 */
    async exists(deps: HashedBlobDeps, args: { hashes: string[] }): Promise<{ existing: string[] }> {
      assertHashes(args.hashes, MAX_BLOBS_PER_EXISTS);
      const stored = await storedHashes(deps);
      return { existing: [...new Set(args.hashes)].filter((h) => stored.has(h)) };
    },

    /** ファイルの中身(データURL。GAS 用)。保存されていなければ null。 */
    async get(deps: HashedBlobDeps, args: { hash: string }): Promise<{ dataUrl: string | null }> {
      assertHashes([args.hash], 1);
      const [item] = await deps.storage.listByPrefix(`${module}/${StorageKind.Assets}/${args.hash}_`);
      const data = item ? await assets.get(deps, item.key) : null;
      return { dataUrl: data?.fileDataUrl ?? null };
    },

    /** 保存してある版付きのレコードのテキスト。まだ無ければ null。読み取りの失敗・形式の違いは例外。 */
    async getVersionedRecord(deps: HashedBlobDeps, args: { fileName: string }): Promise<{ json: string | null }> {
      const json = await deps.storage.getContentAsText(recordKey(args.fileName));
      parseRecord(json);
      return { json };
    },

    /**
     * 版付きのレコードを保存する。ロックの中で「読む → 版を比べる → 参照するファイルを確かめる → 書く → 外れたファイルを消す」の順に行う。
     * ファイルを消すのは、保存に成功し、前の版が参照していて新しい版が参照しないものだけ。削除に失敗しても保存は成功(残るのは孤立ファイル)。
     */
    async saveVersionedRecord(
      deps: RecordDeps,
      args: { fileName: string } & SaveVersionedRecordArgs,
      hashesOf: (data: unknown) => string[]
    ): Promise<SaveRecordResult> {
      const { baseVersion } = args;
      if (!Number.isInteger(baseVersion) || baseVersion < 0) throw new DomainError("baseVersion must be a non-negative integer");
      let data: unknown;
      try {
        data = JSON.parse(args.json);
      } catch {
        throw new DomainError("json must be the JSON text of the record data");
      }
      const key = recordKey(args.fileName);
      const references = (value: unknown) => new Set(hashesOf(value).filter((h) => BLOB_HASH_PATTERN.test(h)));
      const run = async (): Promise<SaveRecordResult> => {
        const text = await deps.storage.getContentAsText(key);
        const current = parseRecord(text);
        const version = current?.version ?? 0;
        const next = serializeRecord(baseVersion + 1, data);
        if (version !== baseVersion) {
          // 通信の再試行で同じ保存がもう一度届いたときは、保存済みと答える
          return text === next ? { result: "saved", version } : { result: "conflict", json: text };
        }
        const wanted = references(data);
        const dropped = [...(current ? references(current.data) : [])].filter((h) => !wanted.has(h));
        // ファイルの一覧は1回だけ取り、存在の確認と削除で使う
        const stored = new Map<string, string[]>();
        if (wanted.size > 0 || dropped.length > 0) {
          for (const item of await deps.storage.listByPrefix(`${module}/${StorageKind.Assets}/`)) {
            const hash = decodeItemId(splitKey(item.key).localName);
            stored.set(hash, [...(stored.get(hash) ?? []), item.key]);
          }
        }
        const missing = [...wanted].filter((h) => !stored.has(h));
        if (missing.length > 0) return { result: "missing-blobs", hashes: missing };
        await deps.storage.putText(key, next, "application/json");
        try {
          const gone = dropped.flatMap((h) => stored.get(h) ?? []);
          if (gone.length > 0) await deps.storage.deleteMany(gone);
        } catch (e) {
          console.warn(`Failed to delete unreferenced blobs of ${key}: ${e instanceof Error ? e.message : String(e)}`);
        }
        return { result: "saved", version: baseVersion + 1 };
      };
      return deps.lock ? deps.lock.withLock(`record:${key}`, LOCK_TIMEOUT_MS, run) : run();
    },

    /** 保存してある一覧のテキストを、そのまま返す。まだ無ければ null。読み取りの失敗は例外(空と取り違えて実データを上書きされないため)。 */
    async getRecord(deps: HashedBlobDeps, args: { fileName: string }): Promise<{ json: string | null }> {
      return { json: await deps.storage.getContentAsText(recordKey(args.fileName)) };
    },

    /**
     * 一覧のテキスト(`{ updatedAt, data }`)を、ロックの中でそのまま保存する。
     * `hashesOf(data)` が一覧の参照するハッシュ。参照先のファイルが無ければ書かずに断り、
     * 前の一覧にあって新しい一覧に無いハッシュのファイルを消す。
     */
    async saveRecord(
      deps: RecordDeps,
      args: { fileName: string; json: string },
      hashesOf: (data: unknown) => string[]
    ): Promise<void> {
      const key = recordKey(args.fileName);
      const next = referencedHashes(args.json, hashesOf);
      if (!next) throw new DomainError("Record must be JSON of { updatedAt, data }");
      const run = async (): Promise<void> => {
        const previous = referencedHashes(await deps.storage.getContentAsText(key), hashesOf) ?? new Set<string>();
        const wanted = [...next];
        if (wanted.length > 0) {
          const stored = await storedHashes(deps);
          const missing = wanted.filter((h) => !stored.has(h));
          if (missing.length > 0) throw new MissingBlobsError(missing);
        }
        await deps.storage.putText(key, args.json, "application/json");
        await removeBlobs(deps, [...previous].filter((h) => !next.has(h)));
      };
      await (deps.lock ? deps.lock.withLock(`record:${key}`, LOCK_TIMEOUT_MS, run) : run());
    },
  };
}

/** 一覧のテキストが参照するハッシュ。`{ updatedAt, data }` として読めないときは null(無いテキストも null)。形の違うハッシュは無視せず例外にはしないが、集めるのは正しい形のものだけ。 */
function referencedHashes(text: string | null, hashesOf: (data: unknown) => string[]): Set<string> | null {
  if (!text) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value) || !("data" in value)) return null;
  return new Set(hashesOf((value as { data: unknown }).data).filter((h) => BLOB_HASH_PATTERN.test(h)));
}
