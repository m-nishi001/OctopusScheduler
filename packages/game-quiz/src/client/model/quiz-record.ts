/**
 * クイズの一覧のレコードの読み方と書き換え。依存を持たない純粋関数だけで、画面の保存先とコマンドラインのツールが共用する。
 */
import { putItem, sameValue, StaleEditError } from "@octopus/sync-engine/put-item";
import { deriveMedia } from "@octopus/table-io";
import { quizMediaNames } from "../../server/quiz-api-contract";
import type { QuizMediaInfo, QuizRecord, QuizRecordEntry } from "../../server/quiz-api-contract";

/** クイズが1件も無い一覧。 */
export const emptyQuizRecord = (): QuizRecord => ({ quizzes: [], media: {} });

/** サーバーのレコードの data を読む。まだ無ければ(null)空の一覧。形が違えば、空と扱わず例外。 */
export function decodeQuizRecord(data: unknown): QuizRecord {
  if (data === null || data === undefined) return emptyQuizRecord();
  const record = data as Partial<QuizRecord>;
  if (!Array.isArray(record.quizzes)) throw new Error("クイズのレコードの形式が違います");
  return { quizzes: record.quizzes, media: record.media ?? {} };
}

/** クイズの並びを `change` で変え、素材の索引を作り直したレコード。参照先の素材が索引にも `added` にも無ければ例外。 */
export function changeQuizRecord(
  record: QuizRecord,
  change: (quizzes: QuizRecordEntry[]) => QuizRecordEntry[],
  added: ReadonlyMap<string, QuizMediaInfo> = new Map()
): QuizRecord {
  const quizzes = change(record.quizzes);
  const known = new Map([...Object.entries(record.media), ...added]);
  return { quizzes, media: deriveMedia(quizzes, quizMediaNames, known) };
}

/** 保存の前提の単位: クイズ1件と、それが参照する素材の中身(名前 → ハッシュ。同じ名前の素材の差し替えも検出する)。 */
export interface QuizItem {
  id: string;
  entry: QuizRecordEntry;
  media: Record<string, string | undefined>;
}

/** 一覧の1件を、前提の単位にする。 */
export const quizItemOf = (entry: QuizRecordEntry, media: Readonly<Record<string, { hash: string }>>): QuizItem => ({
  id: entry.id,
  entry,
  media: Object.fromEntries(quizMediaNames(entry).map((name) => [name, media[name]?.hash])),
});

/**
 * 最新の一覧の1件を、`seen`(画面に表示していた内容。追加なら undefined)から `next`(削除なら undefined)にする。
 * 他の人が同じクイズ(か、その素材)を変えていたら {@link StaleEditError}。ほかのクイズは最新のまま残る。
 */
export function putQuiz(
  record: QuizRecord,
  id: string,
  seen: QuizItem | undefined,
  next: QuizRecordEntry | undefined,
  added: ReadonlyMap<string, QuizMediaInfo> = new Map()
): QuizRecord {
  const items = record.quizzes.map((entry) => quizItemOf(entry, record.media));
  const nextItem = next && quizItemOf(next, { ...record.media, ...Object.fromEntries(added) });
  const result = putItem(items, id, seen, nextItem);
  if (result === items) return record;
  return changeQuizRecord(record, () => result.map((item) => item.entry), added);
}

/**
 * 取り込み: 一覧の全体を置き換える。プレビューで読んだ版のままのときだけ適用する。
 * 版が違っても、すでに同じ内容(保存の応答が失われたあとの押し直し)なら何もしない。
 */
export function replaceQuizzes(
  record: QuizRecord,
  version: number,
  previewVersion: number,
  next: readonly QuizRecordEntry[],
  added: ReadonlyMap<string, QuizMediaInfo> = new Map()
): QuizRecord {
  const stale = () => new StaleEditError("他の人が更新しました。上書きはしていません。プレビューし直してください");
  if (version === previewVersion) return changeQuizRecord(record, () => [...next], added);
  let applied: QuizRecord;
  try {
    applied = changeQuizRecord(record, () => [...next], added);
  } catch {
    throw stale();
  }
  if (!sameValue(applied, record)) throw stale();
  return record;
}
