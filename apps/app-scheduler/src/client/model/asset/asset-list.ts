/**
 * 素材の一覧(`AssetRecordEntry[]`)の読み方と書き換え。依存を持たない純粋関数だけで、画面の保存先とコマンドラインのツールが共用する。
 */
import { putItem, replaceAtVersion, sameValue } from "@octopus/sync-engine/put-item";
import type { AssetRecordEntry } from "../../../server/scheduler-api-contract";

/** 取込で入れる素材。`id` が一覧にあれば中身の差し替え、無ければ `name` の新しい素材。`hash` は中身のハッシュ。 */
export interface ImportedAsset {
  id: string;
  name: string;
  blob: Blob;
  hash: string;
}

/** サーバーのレコードの data を読む。まだ無ければ(null)空の一覧。形が違えば、空と扱わず例外。 */
export function decodeAssetRecord(data: unknown): AssetRecordEntry[] {
  if (data === null || data === undefined) return [];
  if (!Array.isArray(data)) throw new Error("素材のレコードの形式が違います");
  return data as AssetRecordEntry[];
}

/** 中身が同じか(日時は、同じ追加を押し直すたびに変わるので比べない)。 */
const sameAsset = (a: AssetRecordEntry, b: AssetRecordEntry): boolean =>
  sameValue({ ...a, uploadedAt: "", lastUpdated: "" }, { ...b, uploadedAt: "", lastUpdated: "" });

/** 素材を末尾に足した一覧。同じ id の同じ素材がすでにあれば何もしない(押し直しで二重にならない)。違う素材があれば中止する。 */
export function addAssetEntries(current: AssetRecordEntry[], added: readonly AssetRecordEntry[]): AssetRecordEntry[] {
  return added.reduce((list, entry) => {
    const latest = list.find((e) => e.id === entry.id);
    return latest && sameAsset(latest, entry) ? list : putItem(list, entry.id, undefined, entry);
  }, current);
}

/** 表示していた素材を消した一覧。1件でも他の人が変えていたら全部中止する。すでに無いものは成功。 */
export function removeAssetEntries(current: AssetRecordEntry[], seen: readonly AssetRecordEntry[]): AssetRecordEntry[] {
  return seen.reduce((list, entry) => putItem(list, entry.id, entry, undefined), current);
}

/** 取込の内容: 入れる素材、置き場所、消す素材の id。 */
export interface AssetImport {
  files: readonly ImportedAsset[];
  directories: ReadonlyMap<string, string | undefined>;
  deleteIds: readonly string[];
}

/** 取り込み: 追加・差し替え・置き場所・削除をまとめて当てる。プレビューで読んだ版のままのときだけ適用する({@link replaceAtVersion})。 */
export function importAssetEntries(
  current: AssetRecordEntry[],
  version: number,
  previewVersion: number,
  { files, directories, deleteIds }: AssetImport,
  now: string
): AssetRecordEntry[] {
  return replaceAtVersion(current, version, previewVersion, (latest) => {
    const gone = new Set(deleteIds);
    return applyAssetImport(latest, files, directories, now).filter((e) => !gone.has(e.id));
  });
}

/**
 * 取込を反映した一覧。一覧に同じ `id` があればその素材の中身を差し替え(名前・登録日時は残す)、無ければ新しい素材として末尾に足す。
 * `directories` に `id` があれば、その素材の置き場所(`directoryId`)をそれにする(値が undefined = 置き場直下)。
 */
export function applyAssetImport(
  current: readonly AssetRecordEntry[],
  files: readonly ImportedAsset[],
  directories: ReadonlyMap<string, string | undefined>,
  now: string
): AssetRecordEntry[] {
  const incoming = new Map(files.map((f) => [f.id, f] as const));
  const known = new Set(current.map((e) => e.id));
  const place = (e: AssetRecordEntry): AssetRecordEntry => {
    if (!directories.has(e.id)) return e;
    const directoryId = directories.get(e.id);
    if (directoryId === (e.directoryId || undefined)) return e;
    const moved: AssetRecordEntry = { ...e, directoryId, lastUpdated: now };
    if (!directoryId) delete moved.directoryId;
    return moved;
  };
  const replaced = current.map((e): AssetRecordEntry => {
    const f = incoming.get(e.id);
    const content = f && { mime: f.blob.type || "application/octet-stream", hash: f.hash, size: f.blob.size };
    const same = !content || (e.hash === content.hash && e.mime === content.mime && e.size === content.size);
    return place(same ? e : { ...e, ...content, lastUpdated: now });
  });
  const added = files
    .filter((f) => !known.has(f.id))
    .map((f): AssetRecordEntry =>
      place({ id: f.id, name: f.name, mime: f.blob.type || "application/octet-stream", hash: f.hash, size: f.blob.size, uploadedAt: now, lastUpdated: now })
    );
  return [...replaced, ...added];
}
