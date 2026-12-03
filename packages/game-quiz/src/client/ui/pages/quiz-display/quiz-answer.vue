<template>
  <DisplayStage v-if="quiz">
    <template #title>クイズの回答はこちら！！</template>
    <OptionCard v-if="correctOption" :option="correctOption" :index="correctIndex" variant="large" />
    <div v-else class="no-answer">正解が設定されていません。</div>
  </DisplayStage>
  <div v-else class="loading">Loading...</div>
</template>

<script setup lang="ts">
import { ref, onMounted, computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { container } from 'tsyringe';
import { useQuizLiveRefresh } from '../../composables/use-quiz-live-refresh';
import OptionCard from '../../components/option-card.vue';
import DisplayStage from '../../components/display/display-stage.vue';
import { onUnmounted } from 'vue';
import type { QuizDto } from '../../../control/dto/quiz-dto';
import { StartQuizUseCase } from '../../../control/use-cases/start-quiz-use-case';
import { useQuizSound } from '../../composables/use-quiz-sound';
import { dataUrlToBlob } from '../../../model/blob-utils';
import { useQuizSession } from '../../composables/use-quiz-session';
import { WHOLE_SCREEN, useQuizHost } from '../../composables/use-quiz-host';
import { QuizRoundGateway } from '../../../model/quiz-round-gateway';
import { buildQuizHostState } from '../../../model/quiz-host-state';

const route = useRoute();
const router = useRouter();
const quizId = route.params.id as string;
const session = useQuizSession();
const quiz = ref<QuizDto | null>(null);
// ホストのデータ最新化でクイズが更新されたら、表示中の内容だけを差し替える(受付・BGM・進行は触らない)
useQuizLiveRefresh(quiz, quizId);
const quizSound = useQuizSound();
// セッションのホストなら、管理端末の「次へ」でも進める。正解はこの画面になって初めて参加者へ公開する。
const goResult = () => void router.push({ name: session.routeName('quiz-result'), params: { id: quizId } });
const host = useQuizHost({ advance: { position: WHOLE_SCREEN, run: goResult } });

const correctNo = computed(() => {
  if (!quiz.value) return 1;
  // support legacy quizzes without correctNo: default to 1
  return (quiz.value as any).correctNo ?? 1;
});

const correctIndex = computed(() => Math.max(0, correctNo.value - 1));

const correctOption = computed(() => {
  if (!quiz.value || !quiz.value.options || quiz.value.options.length === 0) return null;
  return quiz.value.options[correctIndex.value] || quiz.value.options[0];
});

// 画面を離れた印。読み込みの途中で離れたら、そのあとの公開や BGM の再生をしない(公開は離れたときに取り下げられている)。
let disposed = false;

onMounted(async () => {
  document.addEventListener('keydown', handleKeydown);
  const startQuizUseCase = container.resolve(StartQuizUseCase);
  const loaded = await startQuizUseCase.execute(quizId);
  if (disposed) return;
  quiz.value = loaded;
  host.publish(
    buildQuizHostState({
      page: 'answer',
      quizId,
      title: quiz.value?.title,
      roundKey: container.resolve(QuizRoundGateway).roundKey(quizId, session.scope),
      phase: 'closed',
      question: quiz.value?.question,
      options: quiz.value?.options.map((o: any) => ({ no: o.no, text: o.text, color: o.color })) ?? [],
      correctNo: correctNo.value,
    })
  );

  // Play correct BGM if set (supports new Blob form or legacy data URL string)
  const maybeCorrect = quiz.value?.settings?.correctBgm;
  if (maybeCorrect) {
    try {
      let blobToPlay: Blob | null = null;
      if (maybeCorrect instanceof Blob) {
        blobToPlay = maybeCorrect;
      } else if (typeof maybeCorrect === 'string') {
        // legacy stored data URL; convert to Blob
        blobToPlay = dataUrlToBlob(maybeCorrect);
      }
      if (blobToPlay) {
        if (!disposed) await quizSound.play(`quiz:${quizId}:correct`, blobToPlay);
      }
    } catch (error) {
      console.error('Failed to play correct BGM:', error);
    }
  }
});

onUnmounted(() => {
  disposed = true;
  document.removeEventListener('keydown', handleKeydown);
  void quizSound.stop();
});

const handleKeydown = (ev: KeyboardEvent) => {
  if (ev.key === 'Enter') goResult();
};
</script>

<style scoped>
/* 正解は遠くからでも読めるよう、画面サイズに合わせて大きく表示する(長さ段階と枠に合わせた縮小は OptionCard が行う)。 */
:deep(.option-text) {
  --option-font-base: clamp(2rem, 7vmin, 6rem);
}

:deep(.text-ribbon) {
  padding: clamp(12px, 3vmin, 40px);
}

.no-answer {
  color: #f97316;
  font-weight: 700;
  font-size: clamp(1.25rem, 3vmin, 2.5rem);
}
</style>
