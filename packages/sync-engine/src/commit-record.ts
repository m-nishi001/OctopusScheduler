/**
 * 版付きのレコードへの保存の本体。IndexedDB に依存しない(画面とコマンドラインのツールが共用する)。
 * 「最新を読む → 変更を当てる → 今回追加するファイルを上げる → 元にした版を添えて保存する」を、衝突のたびに最新からやり直す。
 * 変更(`change`)は最新に当てる純粋関数で、前提が通れば安全、通らなければ {@link StaleEditError} で中止する。
 */
import { parseRecord } from "@octopus/infrastructures/interfaces";
import type { SaveRecordResult, SaveVersionedRecordArgs, VersionedRecord } from "@octopus/infrastructures/interfaces";
import type { HashedBlobRemote } from "./hashed-blobs";
import { mapPool } from "./pool/promise-pool";
import type { PoolOptions } from "./pool/promise-pool";
import { sameValue, StaleEditError } from "./put-item";

const MAX_ATTEMPTS = 5;
/** サーバーが一度に確かめられる件数。 */
const MAX_HASHES_PER_EXISTS = 500;

/** サーバー側のレコード1件。 */
export interface RecordRemote {
  /** 保存してあるテキスト。まだ無ければ null。 */
  read(): Promise<string | null>;
  save(args: SaveVersionedRecordArgs): Promise<SaveRecordResult>;
}

export interface CommitDeps<T> {
  remote: { record: RecordRemote; blobs: Pick<HashedBlobRemote, "exists" | "put"> };
  /** サーバーの data(レコードが無ければ null)を読む。形が違えば例外。 */
  decode(data: unknown): T;
  /** レコードが参照するファイルのハッシュ。 */
  hashesOf(data: T): string[];
  pool?: PoolOptions;
}

/** ファイルを送っている途中の進み具合(完了した件数とバイト数)。 */
export interface UploadProgress {
  done: number;
  total: number;
  doneBytes: number;
  totalBytes: number;
}

export interface CommitOptions {
  /** 今回の変更で追加するファイル(ハッシュ → 中身)。上げるのは、このうちレコードが参照し、サーバーに無いものだけ。 */
  added?: ReadonlyMap<string, Blob>;
  onProgress?: (progress: UploadProgress) => void;
}

/** サーバーのテキストを読む。レコードが無ければ版 0。 */
export function decodeRecord<T>(text: string | null, decode: (data: unknown) => T): VersionedRecord<T> {
  const record = parseRecord(text);
  return { version: record?.version ?? 0, data: decode(record?.data ?? null) };
}

/** 最新のレコードに `change` を当てて保存し、保存されたレコードを返す。サーバーが保存を確かめるまで完了しない。 */
export async function commitRecordChange<T>(
  deps: CommitDeps<T>,
  change: (current: T, version: number) => T,
  options: CommitOptions = {}
): Promise<VersionedRecord<T>> {
  const { record, blobs } = deps.remote;
  const added = options.added ?? new Map<string, Blob>();
  let current = decodeRecord(await record.read(), deps.decode);
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let next: T;
    try {
      next = change(current.data, current.version);
    } catch (e) {
      if (e instanceof StaleEditError) e.latest = current;
      throw e;
    }
    if (sameValue(next, current.data)) return current;
    await upload(deps, blobs, [...new Set(deps.hashesOf(next))].filter((h) => added.has(h)), added, options.onProgress);
    const saved = await record.save({ baseVersion: current.version, json: JSON.stringify(next) });
    if (saved.result === "saved") return { version: saved.version, data: next };
    if (saved.result === "conflict") current = decodeRecord(saved.json, deps.decode);
    else if (!saved.hashes.every((h) => added.has(h))) {
      throw new Error("参照しているファイルがサーバーにありません。そのファイルを選び直して、保存してください");
    }
  }
  throw new Error("他の保存と重なり続けたため、保存できませんでした。少し待ってから、もう一度保存してください");
}

async function upload<T>(
  deps: CommitDeps<T>,
  remote: Pick<HashedBlobRemote, "exists" | "put">,
  hashes: string[],
  added: ReadonlyMap<string, Blob>,
  onProgress: CommitOptions["onProgress"]
): Promise<void> {
  if (hashes.length === 0) return;
  const stored = new Set<string>();
  for (let i = 0; i < hashes.length; i += MAX_HASHES_PER_EXISTS) {
    for (const h of await remote.exists(hashes.slice(i, i + MAX_HASHES_PER_EXISTS))) stored.add(h);
  }
  const missing = hashes.filter((h) => !stored.has(h)).map((hash) => ({ hash, blob: added.get(hash)! }));
  if (missing.length === 0) return;
  // 小さいファイルから送る(大きい動画が詰まっても、小さいものは先に揃う)
  missing.sort((a, b) => a.blob.size - b.blob.size);
  const progress: UploadProgress = { done: 0, total: missing.length, doneBytes: 0, totalBytes: missing.reduce((sum, m) => sum + m.blob.size, 0) };
  onProgress?.({ ...progress });
  await mapPool(
    missing,
    async ({ hash, blob }) => {
      await remote.put(hash, blob);
      progress.done++;
      progress.doneBytes += blob.size;
      onProgress?.({ ...progress });
    },
    deps.pool
  );
}

/** 進み具合の文言。 */
export function uploadProgressText({ done, total, doneBytes, totalBytes }: UploadProgress): string {
  const mb = (bytes: number) => Math.ceil(bytes / (1024 * 1024));
  return `素材を送っています ${done}/${total}(${mb(doneBytes)}/${mb(totalBytes)}MB)`;
}
