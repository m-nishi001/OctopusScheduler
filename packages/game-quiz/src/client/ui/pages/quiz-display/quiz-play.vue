<template>
    <div v-if="quiz" :ref="(el) => (containerRef = el as HTMLElement | null)" class="quiz-container" :style="containerStyle">
        <div class="timer-pill" :class="{ 'urgent': timeLeft <= 10 }" aria-hidden="false">
            <span class="time">{{ timeLeft }}</span>
            <span class="unit">秒</span>
        </div>
        <header :ref="(el) => (headerRef = el as HTMLElement | null)" class="quiz-header">
            <div class="header-row">
                <div class="header-content">
                    <div class="title-card" aria-hidden="false">
                        <h1 class="quiz-title">{{ quiz.title }}</h1>
                        <p class="quiz-content" :class="`size-${questionSize}`">{{ quiz.question }}</p>
                    </div>
                </div>
            </div>
        </header>
        <section :ref="(el) => (questionAreaRef = el as HTMLElement | null)" class="question-area" aria-live="polite">
            <div class="options-grid" :class="{ 'two-options': optionsCount === 2 }" role="list">
                <OptionCard v-for="(option, index) in optionsWithImageUrls" :key="index" :option="option" :index="index"
                    :style="{ '--option-color': option.color }" />
            </div>
        </section>
        <button
            v-if="windowPhase === 'answering'"
            type="button"
            class="emergency-stop-button"
            @click="emergencyStop"
        >
            今すぐ受付停止
        </button>
        <div v-else class="modal-overlay" role="dialog" aria-modal="true">
            <div class="modal-card">
                <h2 class="modal-title">終了！</h2>
                <p class="modal-body" v-if="windowPhase === 'closing'">受付を締め切っています…</p>
                <p class="modal-body" v-else-if="errorMessage">{{ errorMessage }}</p>
                <p class="modal-body" v-else>受付を終了しました</p>
            </div>
        </div>
    </div>
    <div v-else-if="loadError" class="loading" data-testid="quiz-load-error">
        <p>{{ loadError }}</p>
        <button type="button" data-testid="quiz-load-retry" @click="reload">再試行</button>
    </div>
    <div v-else class="loading">Loading...</div>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, watch } from 'vue';
import { useMirrorData } from '@octopus/session-hub';
import { useRoute, useRouter } from 'vue-router';
import { container } from 'tsyringe';
import { useQuizLiveRefresh } from '../../composables/use-quiz-live-refresh';
import { useQuizSound } from '../../composables/use-quiz-sound';
import type { QuizDto } from '../../../control/dto/quiz-dto';
import { StartQuizUseCase } from '../../../control/use-cases/start-quiz-use-case';
import OptionCard from '../../components/option-card.vue';
import { useQuizHost } from '../../composables/use-quiz-host';
import { QuizRoundGateway } from '../../../model/quiz-round-gateway';
import { buildQuizHostState } from '../../../model/quiz-host-state';
import type { QuizPlayStep } from '../../../model/quiz-host-state';
import { questionSizeOf } from '../../../model/question-size';
import { useQuizSession } from '../../composables/use-quiz-session';
import { useAnswerWindow } from '../../composables/use-answer-window';
import { useCardGridLayout } from '../../composables/use-card-grid-layout';
import { useObjectUrlStore } from '../../composables/use-object-url-store';

const route = useRoute();
const router = useRouter();

const quizId = route.params.id as string;

const session = useQuizSession();

const quiz = ref<QuizDto | null>(null);
// ホストのデータ最新化でクイズが更新されたら、表示中の内容だけを差し替える(受付・BGM・進行は触らない)
useQuizLiveRefresh(quiz, quizId);
const questionSize = computed(() => questionSizeOf(quiz.value?.question ?? ''));
// 選択肢の画像の表示用URL。同じ画像には同じURLを使い回し、画面を離れたら破棄する。
const imageUrls = useObjectUrlStore();

// 参加者は、ログイン済みのスマホの参加者ポータルで回答する(この画面にQRは出さない)。
const gateway = container.resolve(QuizRoundGateway);

const optionsWithImageUrls = computed((): { no: number; text: string; color: string; imageUrl: string }[] => {
    if (!quiz.value) return [];
    return quiz.value.options.map((option: any, index: number) => ({
        no: option.no,
        text: option.text,
        color: option.color,
        // ensure は同じ画像なら同じURLを返すので、再計算のたびにURLが増えることはない
        imageUrl: imageUrls.ensure(`option-${index}`, option.image) ?? '',
    }));
});

const optionsCount = computed(() => optionsWithImageUrls.value.length);

const { containerRef, headerRef, questionAreaRef, containerStyle } = useCardGridLayout(
    optionsCount,
    () => quiz.value?.question
);

// クイズ再生中のBGM(ループ)。音の中心(SoundSystem)の screen チャンネルで流す。
const quizSound = useQuizSound();

const { timeLeft, phase: windowPhase, errorMessage, start, emergencyStop } = useAnswerWindow({ gateway });
const playStep = computed<QuizPlayStep>(() => ({ kind: windowPhase.value === 'answering' ? 'answering' : 'closed' }));

// 公開する状態(参加者のポータルが問題と選択肢、残り時間を表示する)。
let deadlineMs: number | null = null;
const publishState = (phase: 'answering' | 'closed') => {
    const q = quiz.value;
    host.publish(
        buildQuizHostState({
            page: 'play',
            quizId,
            title: q?.title,
            roundKey: deadlineMs !== null || phase === 'closed' ? gateway.roundKey(quizId, session.scope) : null,
            deadlineMs,
            phase,
            question: q?.question,
            options: q?.options.map((o: any) => ({ no: o.no, text: o.text, color: o.color })) ?? [],
        })
    );
};

const goAnswer = () => {
    void quizSound.stop();
    void router.push({ name: session.routeName('quiz-answer'), params: { id: quizId } });
};

const advance = (step: QuizPlayStep): void => {
    switch (step.kind) {
        case 'answering':
            break;
        case 'closed':
            if (windowPhase.value === 'closed') goAnswer();
            break;
        default:
            step satisfies never;
    }
};

// セッションのホストなら、管理端末の「次へ」(受付終了後の正解表示へ)と「受付を締め切る」でも操作できる。
const host = useQuizHost({
    advance: { position: playStep, run: advance },
    closeAnswers: () => emergencyStop(),
});

// 副ホストは、主ホストが受付を締め切ったら(管理端末の操作・主ホストの時間切れ)、同じく締め切った画面にする。
const mirror = useMirrorData();
if (mirror) {
    watch(
        () => mirror.value?.quiz as { page?: string; quizId?: string; phase?: string } | undefined,
        (published) => {
            if (published?.page === 'play' && published.quizId === quizId && published.phase === 'closed') emergencyStop();
        },
        { immediate: true }
    );
}

// 画面を離れた印。読み込みの途中で離れたら、そのあとの BGM の再生や受付の開始をしない。
let disposed = false;

const loadError = ref('');

async function loadQuiz(): Promise<QuizDto | null> {
    loadError.value = '';
    try {
        const loaded = await container.resolve(StartQuizUseCase).execute(quizId);
        if (!loaded && !disposed) loadError.value = 'クイズを取得できませんでした。';
        return loaded;
    } catch (error) {
        console.error('クイズの取得に失敗しました', error);
        if (!disposed) loadError.value = 'クイズを取得できませんでした。通信を確認して、もう一度お試しください。';
        return null;
    }
}

async function reload() {
    const loaded = await loadQuiz();
    if (disposed || !loaded) return;
    quiz.value = loaded;
    await beginRound(loaded);
}

onMounted(async () => {
    // 先に登録しておく(離れるときに必ず外す。読み込みの途中で離れても取り残さない)
    document.addEventListener('keydown', handleKeydown);

    const loaded = await loadQuiz();
    if (disposed || !loaded) return;
    quiz.value = loaded;
    await beginRound(loaded);
});

async function beginRound(loaded: QuizDto) {

    await start({
        quizId,
        timeLimit: loaded.timeLimit,
        options: loaded.options.map((o: { no: number; text: string }) => ({ no: o.no, text: o.text })),
        scope: session.scope,
        onOpened: (round) => {
            deadlineMs = round.deadlineMs;
            publishState('answering');
        },
        onFinish: () => {
            void quizSound.stop();
            publishState('closed');
        },
    });

    // 受付が終わっていたら(締切済みの回を開いた場合を含む)鳴らさない。
    // 読み込みの間に離れた場合も鳴らさない(離れたあとの取りやめは、router のガードが行う)
    if (disposed || windowPhase.value !== 'answering' || !loaded.bgm) return;
    await quizSound.play(`quiz:${quizId}:play`, loaded.bgm);
}

onUnmounted(() => {
    disposed = true;
    document.removeEventListener('keydown', handleKeydown);
});

const handleKeydown = (event: KeyboardEvent) => {
    if (event.key === 'Enter') advance(playStep.value);
};
</script>
<style>
html,
body,
#app {
    height: 100%;
}

body {
    -ms-overflow-style: none;
    scrollbar-width: none;
}

body::-webkit-scrollbar {
    width: 0;
    height: 0;
}
</style>

<style scoped>
:root {
    --card-bg: rgba(17, 24, 39, 0.65);
    --muted: rgba(255, 255, 255, 0.85);
}

.quiz-container {
    width: 100%;
    /* avoid 100vw + padding overflow */
    height: 100vh;
    box-sizing: border-box;
    padding: 28px 32px;
    background: linear-gradient(180deg, #0f172a 0%, #0b1220 100%);
    color: #fff;
    display: flex;
    flex-direction: column;
    position: relative;
}

.quiz-header {
    margin-bottom: 12px;
}

.header-row {
    display: flex;
    align-items: stretch;
    gap: 18px;
}

.header-content {
    flex: 1;
    display: flex;
    align-items: center;
}

.title-card {
    background: var(--card-bg);
    border-radius: 12px;
    padding: 20px 22px;
    width: 100%;
    box-shadow: 0 12px 30px rgba(2, 6, 23, 0.5);
    text-align: center;
    display: flex;
    flex-direction: column;
    gap: 6px;
    justify-content: center;
}

.quiz-title {
    font-size: clamp(1rem, 3.2vmin, 2.25rem);
    font-weight: 800;
    color: #ffd54a;
    margin: 0;
}

.timer-pill {
    position: absolute;
    top: 14px;
    right: 18px;
    background: rgba(255, 255, 255, 0.06);
    color: var(--muted);
    padding: 14px 18px;
    min-width: 72px;
    min-height: 72px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    font-weight: 800;
    box-shadow: 0 10px 26px rgba(2, 6, 23, 0.6);
    transition: transform .18s ease, background-color .18s ease;
}

.timer-pill.urgent {
    background: linear-gradient(90deg, #ff6b6b, #ff3b3b);
    color: #fff;
    transform: scale(1.06);
}

.timer-pill .time {
    font-size: 2.2rem;
    line-height: 1;
}

.timer-pill .unit {
    font-size: .75rem;
    opacity: .85;
}

.question-area {
    text-align: center;
    margin-bottom: 6px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    flex: 1;
}

.quiz-content {
    margin: 0;
    /* 問題文が主役: 画面に比例して大きくし、長さ段階で縮める。最大3行。 */
    --question-scale: 1;
    font-size: calc(clamp(1.4rem, 5.5vmin, 4.5rem) * var(--question-scale));
    line-height: 1.35;
    color: #fff;
    text-wrap: balance;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow: hidden;
}

.quiz-content.size-medium {
    --question-scale: 0.8;
}

.quiz-content.size-long {
    --question-scale: 0.65;
}

/* Grid: always 2 columns (2 x N rows). Narrow screens keep 2 columns as requested. */
.options-grid {
    display: grid;
    /* Always use 2 columns to keep the layout consistent (2 columns x N rows).
         Columns share available space equally. */
    grid-template-columns: repeat(2, 1fr);
    gap: clamp(12px, 1.2vw, 24px);
    align-items: stretch;
    align-content: stretch;
    justify-items: stretch;
    /* Row height is driven by JS-calculated CSS variable so the grid never overflows. */
    /* `--card-height` is set on the container (px). */
    grid-auto-rows: var(--card-height);
    /* allow rows to be smaller when space is constrained */
    height: 100%;
    /* fill parent (.question-area) which is flex:1 */
    /* Use flex growth so this grid reliably fills the remaining vertical space
       even if header size changes. */
    flex: 1 1 auto;
}

.options-grid.two-options {
    grid-template-rows: 1fr;
    grid-auto-rows: unset;
}

/* When exactly two options are present, make each grid cell and its button fill the
   available height so the two options occupy the full area (no bottom gap). */
.options-grid.two-options>div {
    display: flex;
    align-items: stretch;
}

.options-grid.two-options .option-button {
    /* let the button stretch to full height of the grid cell */
    height: 100%;
    display: flex;
    flex-direction: column;
}

/* Remove the fixed aspect-ratio for image-wrapper in two-option layout so images
   can expand vertically to fill the card. */
.options-grid.two-options .image-wrapper {
    aspect-ratio: auto;
    height: 100%;
    min-height: 0;
    /* allow shrinking inside flex */
}

.options-grid.two-options .option-image {
    object-fit: cover;
    /* better visual fill when expanding */
    height: 100%;
}

.option-button {
    width: 100%;
    padding: 0;
    border-radius: 16px;
    border: none;
    cursor: pointer;
    color: #fff;
    background: linear-gradient(180deg, rgba(255, 255, 255, 0.04), rgba(0, 0, 0, 0.06));
    box-shadow: 0 18px 40px rgba(2, 6, 23, 0.55);
    transition: transform 180ms ease, box-shadow 180ms ease, filter 180ms ease;
    font-weight: 900;
    text-align: left;
    overflow: hidden;
    position: relative;
    display: flex;
    flex-direction: column;
}

.option-button:active {
    transform: translateY(2px) scale(.998);
}

.option-button:hover {
    transform: translateY(-6px);
    filter: brightness(1.03);
}

.image-wrapper {
    position: relative;
    width: 100%;
    display: block;
    overflow: hidden;
    border-radius: 16px;
    aspect-ratio: 11/5;
    background: var(--option-color, #334155);
}

.option-image {
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
    transform-origin: center;
    transition: transform 250ms ease;
    background-color: transparent;
}

.option-button:hover .option-image {
    transform: scale(1.02);
}

.emergency-stop-button {
    position: absolute;
    /* 下の余白に収め、選択肢の文字に重ねない */
    bottom: 6px;
    right: 18px;
    z-index: 50;
    padding: 8px 16px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.25);
    background: rgba(239, 68, 68, 0.85);
    color: #fff;
    font-weight: 700;
    font-size: 0.85rem;
    cursor: pointer;
    box-shadow: 0 8px 20px rgba(2, 6, 23, 0.5);
}

.emergency-stop-button:hover {
    background: rgba(239, 68, 68, 1);
}

.modal-overlay {
    position: fixed;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(2, 6, 23, 0.72);
    z-index: 60;
}

.modal-card {
    background: linear-gradient(90deg, #ef4444, #fb7185);
    width: min(820px, 86%);
    max-width: 920px;
    min-height: 260px;
    padding: 56px;
    border-radius: 16px;
    color: white;
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    text-align: center;
    box-shadow: 0 28px 80px rgba(2, 6, 23, 0.7);
    transform: translateZ(0);
}

.modal-title {
    font-size: 3.2rem;
    line-height: 1;
    margin: 0 0 18px 0;
}

.modal-body {
    font-size: 1.25rem;
    margin: 0;
    opacity: .98;
}

.loading {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100vh;
    font-size: 1.5rem;
    color: #fff;
    background: linear-gradient(180deg, #0f172a 0%, #0b1220 100%);
}

/* Responsive tweaks at root level (previously nested incorrectly) */
@media (max-width:960px) {

    /* Keep two-column layout even on narrower screens; only adjust spacing and sizes. */
    .options-grid {
        /* keep grid-template-columns as 2 columns */
        gap: 8px;
        /* allow rows to size based on content on narrow viewports */
        grid-auto-rows: auto;
        height: auto;
    }

    .timer-pill {
        right: 12px;
        top: 10px;
    }


    .option-button {
        padding: 22px 16px;
    }

    /* keep full-width images inside option cards on narrow screens */
}

@media (max-width:480px) {
    .quiz-container {
        height: calc(100vh - 80px);
    }

    .options-grid {
        gap: 8px;
    }


    /* keep full-width images inside option cards on very small screens */
}
</style>

<!-- Desktop-only overrides to increase option card height and adjust images -->
<style scoped>
@media (min-width: 1024px) {
    .options-grid {
        /* Desktop still uses the computed card height (may be larger). */
        grid-auto-rows: var(--card-height);
    }

    /* When two options are present, ensure each option has a reasonable minimum height */
    .options-grid.two-options>div {
        min-height: 360px;
    }

    .options-grid.two-options .option-button {
        min-height: 320px;
    }
}
</style>
