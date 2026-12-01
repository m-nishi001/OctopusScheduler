import { computed, shallowRef, onUnmounted } from "vue";
import type { QuizResultStep } from "../../model/quiz-host-state";
import { useQuizSound } from "./use-quiz-sound";
import { hasPrize } from "../../model/quiz";
import type { QuizDto } from "../../control/dto/quiz-dto";

/** 結果発表のあとの景品ダイアログの進行。景品の BGM を鳴らしてダイアログを出し、Enter で閉じて戻る。 */
export function usePrizeOrchestrator(options: {
  getQuiz: () => Pick<QuizDto, "settings" | "unloaded"> | null | undefined;
  onNavigateHome: () => void;
}) {
  const current = shallowRef<QuizResultStep>({ kind: "ranking" });
  const sound = useQuizSound();

  const handleKeydown = (event: KeyboardEvent) => {
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      confirm();
    }
  };

  const showPrizeDialog = async () => {
    const quiz = options.getQuiz();
    if (current.value.kind !== "ranking" || !hasPrize(quiz)) return;
    const opening: QuizResultStep = { kind: "prizeOpening" };
    current.value = opening;
    const settings = quiz?.settings;
    if (settings?.prizeBgm) {
      await sound.play("quiz:prize", settings.prizeBgm); // 失敗しても例外にならない(ダイアログは出す)
    }
    if (current.value !== opening) return;
    current.value = { kind: "prizeOpen" };
    document.addEventListener("keydown", handleKeydown);
  };

  /** 賞品のダイアログから、ホームへ戻る(Enter キーと、管理端末の「次へ」で共通)。 */
  const confirm = () => {
    void sound.stop();
    options.onNavigateHome();
  };

  const hidePrizeDialog = async () => {
    current.value = { kind: "ranking" };
    document.removeEventListener("keydown", handleKeydown);
    await sound.stop();
  };

  const dispose = () => {
    void hidePrizeDialog();
  };

  onUnmounted(() => {
    dispose();
  });

  return {
    step: computed(() => current.value),
    showPrizeDialog,
    hidePrizeDialog,
    confirm,
    dispose,
  };
}
