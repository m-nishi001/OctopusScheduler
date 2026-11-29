/**
 * クイズの一覧のレコードの読み方と書き換え。依存を持たない純粋関数だけで、画面の保存先とコマンドラインのツールが共用する。
 */
import { deriveMedia } from "@octopus/table-io";
import { quizMediaNames } from "../../server/quiz-api-contract";
import type { QuizMediaInfo, QuizRecord, QuizRecordEntry } from "../../server/quiz-api-contract";

const emptyRecord = (): QuizRecord => ({ quizzes: [], media: {} });

/** 端末やサーバーに残っている一覧の形が違っても(以前の形式など)、空の一覧として扱う。 */
export const asQuizRecord = (data: Partial<QuizRecord> | null | undefined): QuizRecord =>
  data && Array.isArray(data.quizzes) ? { quizzes: data.quizzes, media: data.media ?? {} } : emptyRecord();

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
