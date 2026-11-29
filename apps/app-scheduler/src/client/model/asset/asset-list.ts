/**
 * 素材の一覧(`AssetRecordEntry[]`)の書き換え。依存を持たない純粋関数だけで、画面の保存先とコマンドラインのツールが共用する。
 */
import type { AssetRecordEntry } from "../../../server/scheduler-api-contract";

/** 取込で入れる素材。`id` が一覧にあれば中身の差し替え、無ければ `name` の新しい素材。`hash` は中身のハッシュ。 */
export interface ImportedAsset {
  id: string;
  name: string;
  blob: Blob;
  hash: string;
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
    return place(f ? { ...e, mime: f.blob.type || "application/octet-stream", hash: f.hash, size: f.blob.size, lastUpdated: now } : e);
  });
  const added = files
    .filter((f) => !known.has(f.id))
    .map((f): AssetRecordEntry =>
      place({ id: f.id, name: f.name, mime: f.blob.type || "application/octet-stream", hash: f.hash, size: f.blob.size, uploadedAt: now, lastUpdated: now })
    );
  return [...replaced, ...added];
}
