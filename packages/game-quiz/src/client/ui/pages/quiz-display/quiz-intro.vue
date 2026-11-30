<template>
    <DisplayStage>
        <p class="announcement-text">これからクイズが始まります！！</p>
    </DisplayStage>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { container } from 'tsyringe';
import DisplayStage from '../../components/display/display-stage.vue';
import { useQuizSession } from '../../composables/use-quiz-session';
import { WHOLE_SCREEN, useQuizHost } from '../../composables/use-quiz-host';
import { StartQuizUseCase } from '../../../control/use-cases/start-quiz-use-case';
import { buildQuizHostState } from '../../../model/quiz-host-state';
import { useQuizSound } from '../../composables/use-quiz-sound';

const router = useRouter();
const route = useRoute();

const quizId = route.params.id as string;
const session = useQuizSession();

const goNext = () => {
    void router.push({ name: session.routeName('quiz-entry'), params: { id: quizId } });
};

// セッションのホストなら、管理端末の「次へ」でも進める。
const host = useQuizHost({ advance: { position: WHOLE_SCREEN, run: goNext } });
// クイズ開始の画面にいる間、開始BGMを1回だけ流す
const quizSound = useQuizSound();

const handleKeydown = (event: KeyboardEvent) => {
    if (event.key === 'Enter') goNext();
};

onMounted(async () => {
    document.addEventListener('keydown', handleKeydown);
    try {
        const quiz = await container.resolve(StartQuizUseCase).execute(quizId);
        void quizSound.play(`quiz:${quizId}:intro`, quiz?.settings?.introBgm);
        host.publish(buildQuizHostState({ page: 'intro', quizId, title: quiz?.title }));
    } catch {
        host.publish(buildQuizHostState({ page: 'intro', quizId }));
    }
});

onUnmounted(() => {
    document.removeEventListener('keydown', handleKeydown);
});
</script>

<style scoped>
.announcement-text {
    margin: 0;
    padding: clamp(24px, 6vmin, 80px) clamp(24px, 8vmin, 120px);
    font-size: clamp(2rem, 8vmin, 7rem);
    font-weight: 800;
    line-height: 1.25;
    color: var(--stage-gold, #ffd54a);
    background: var(--stage-card, rgba(17, 24, 39, 0.65));
    border-radius: clamp(12px, 2vmin, 28px);
    box-shadow: 0 12px 40px rgba(2, 6, 23, 0.6);
    max-width: 100%;
    box-sizing: border-box;
}
</style>
