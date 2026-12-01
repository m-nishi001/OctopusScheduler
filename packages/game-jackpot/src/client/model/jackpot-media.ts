/** 選んだ素材(名前 → 中身)を、レコードの索引に足す情報と、上げるファイル(ハッシュ → 中身)にする。画面とコマンドラインのツールが共用する。 */
import { hashBlob } from "@octopus/sync-engine/hash-blob";
import { mapPool } from "@octopus/sync-engine/pool/promise-pool";
import { mimeOfName } from "@octopus/table-io";
import type { MediaInfo } from "../../server/jackpot-api-contract";

/** 取り込む素材1つ: 中身とそのハッシュ(`hashBlob`)。 */
export interface ImportedFile {
  blob: Blob;
  hash: string;
}

export interface StagedMedia {
  staged: Map<string, MediaInfo>;
  added: Map<string, Blob>;
}

/** ハッシュを計算済みの素材をまとめる。 */
export function stageImported(files: Iterable<readonly [string, ImportedFile]>): StagedMedia {
  const list = [...files];
  return {
    staged: new Map(list.map(([name, f]) => [name, { hash: f.hash, mime: f.blob.type || mimeOfName(name), size: f.blob.size }] as const)),
    added: new Map(list.map(([, f]) => [f.hash, f.blob] as const)),
  };
}

/** 素材のハッシュを並列に計算してまとめる。 */
export async function stageMedia(files: ReadonlyMap<string, Blob>): Promise<StagedMedia> {
  return stageImported(await mapPool([...files], async ([name, blob]) => [name, { blob, hash: await hashBlob(blob) }] as const));
}
