import { onUnmounted } from "vue";
import type { Ref } from "vue";
import { useDataUpdated } from "@octopus/composables";
import { container } from "tsyringe";
import type { QuizDto } from "../../control/dto/quiz-dto";
import { StartQuizUseCase } from "../../control/use-cases/start-quiz-use-case";

/** クイズの中身(問題・選択肢・画像)に関わるカテゴリ。 */
const QUIZ_CATEGORIES = ["quizzes", "assets"] as const;

/**
 * 表示中のクイズを読み直して差し替える。読み直しに失敗した・クイズが無くなった場合は何もしない。
 * 差し替えるのは quiz の中身だけで、受付(回答窓)・BGM・問題の進行には触れない。
 * @param quiz 表示中のクイズ
 * @param quizId 読み直すクイズの ID
 * @param isDisposed 画面を離れたあとかどうか
 */
export async function refreshQuiz(quiz: Ref<QuizDto | null>, quizId: string, isDisposed: () => boolean): Promise<void> {
  try {
    const fresh = await container.resolve(StartQuizUseCase).execute(quizId);
    if (isDisposed() || !fresh || !quiz.value) return;
    quiz.value = fresh;
  } catch (error) {
    console.warn("クイズの最新化に失敗(表示中の内容を維持)", error);
  }
}

/**
 * ホストのデータ最新化でクイズが更新されたら、表示中の quiz だけを差し替える。
 * 必ずコンポーネントの setup() の同期実行中に呼ぶ(離れるときに購読を外す)。
 * @param quiz 表示中のクイズ(画面が持つ ref)
 * @param quizId 対象のクイズ ID
 */
export function useQuizLiveRefresh(quiz: Ref<QuizDto | null>, quizId: string): void {
  let disposed = false;
  useDataUpdated(QUIZ_CATEGORIES, () => void refreshQuiz(quiz, quizId, () => disposed));
  onUnmounted(() => {
    disposed = true;
  });
}
