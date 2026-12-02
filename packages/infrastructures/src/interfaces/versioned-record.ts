/**
 * 版付きのレコード。正はサーバーで、版はサーバーが振る 0 以上の整数(0 はレコードなし)。サーバーとクライアントが同じ形を読み書きする。
 * 保存形式は `{"version":n,"data":…}`。この形でないテキストは、空と扱わずに例外にする(空と取り違えて全体を上書きしないため)。
 */
import { DomainError } from "./domain-error";

export interface VersionedRecord<T = unknown> {
  version: number;
  data: T;
}

/** 保存の引数。`json` は data だけのテキストで、`baseVersion` は書き換えの元にした版。 */
export interface SaveVersionedRecordArgs {
  baseVersion: number;
  json: string;
}

/** 保存の結果。衝突などは例外でなく戻り値にする(RPC のエラーは文字列になり、種類を運べないため)。 */
export type SaveRecordResult =
  | { result: "saved"; version: number }
  /** 版が違う。現在のレコードを同梱する。何も書かず、何も消していない。 */
  | { result: "conflict"; json: string | null }
  /** 参照するファイルが無い。何も書いていない。 */
  | { result: "missing-blobs"; hashes: string[] };

/** サーバーに保存するテキストにする。 */
export const serializeRecord = (version: number, data: unknown): string => JSON.stringify({ version, data });

/** 保存してあるテキストを読む。レコードが無ければ(null)null。形式が違う・壊れていれば例外。 */
export function parseRecord(text: string | null): VersionedRecord | null {
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  const { version, data } = (value ?? {}) as Partial<VersionedRecord>;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1 || data === undefined) {
    throw new DomainError("Stored record is broken or in an unsupported format (expected { version, data })");
  }
  return { version, data };
}
