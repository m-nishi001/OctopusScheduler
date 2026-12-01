<template>
    <div class="quiz-list">
        <UiToolbar>
            <UiButton variant="primary" icon="add" @click="addQuiz">追加</UiButton>
            <UiButton v-if="selectedIds.length" variant="danger" icon="delete" :loading="saving" @click="deleteSelected">
                選択を削除({{ selectedIds.length }})
            </UiButton>
            <TableIoToolbar :count="quizzes.length" :on-export="quizIo.onExport" media-label="素材も含める(ZIP)"
                @import="importOpen = true" />
        </UiToolbar>
        <UiNotice v-if="failure && !showModal" class="quiz-list__failure" :message="failure.message"
            :action-label="failure.stale ? '最新を読み込む' : undefined" data-testid="quiz-list-error" @action="reloadList" />
        <DataTable :columns="columns" :rows="quizzes" row-key="id" selectable v-model:selected="selectedIds"
            :loading="loading" empty-text="クイズがありません">
            <template #cell-id="{ row }">
                <button type="button" class="quiz-id" title="クリックしてIDをコピー" @click="copyToClipboard(row.id)">{{
                    row.id.substring(0, 8) }}</button>
            </template>
            <template #cell-title="{ row }">
                <div class="quiz-title">{{ row.title }}</div>
                <div class="quiz-question">{{ row.question }}</div>
            </template>
            <template #cell-optionCount="{ row }">{{ row.options.length }}</template>
            <template #cell-timeLimit="{ row }">{{ row.timeLimit }}秒</template>
            <template #cell-actions="{ row }">
                <div class="row-actions">
                    <UiButton size="sm" icon="edit" icon-only aria-label="編集" @click="editQuiz(row)" />
                    <UiButton size="sm" icon="play" icon-only aria-label="プレビュー" @click="previewQuiz(row)" />
                    <UiButton size="sm" variant="danger" icon="delete" icon-only aria-label="削除"
                        @click="deleteOne(row)" />
                </div>
            </template>
        </DataTable>

        <TableImportDialog v-model="importOpen" :on-preview="quizIo.onPreviewImport" allow-replace
            media-label="素材フォルダ" media-hint="CSVの画像・BGMの列のファイル名と同じファイルが入ったフォルダ。ZIPなら不要です" />

        <QuizModal v-if="showModal" :key="modalKey" :isEditing="isEditing" :currentQuiz="currentQuiz" :saving="saving"
            :failure="failure" @save="handleSave" @close="closeModal" @reload="reloadDialog" />
        <UiBusyOverlay :visible="saving" title="サーバーに保存しています" :message="progress" />
    </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';
import { eventBus } from '@octopus/client-common/events/event-bus';
import { useSave } from '@octopus/composables/use-save';
import { uploadProgressText, type UploadProgress } from '@octopus/sync-engine/commit-record';
import { useRouter } from 'vue-router';
import { container } from 'tsyringe';
import { DataTable, TableImportDialog, TableIoToolbar, UiBusyOverlay, UiButton, UiNotice, UiToolbar, toast, useConfirm, type DataTableColumn } from '@octopus/ui-kit';
import { normalizeCorrectNo } from '../../../../model/quiz';
import QuizModal from './quiz-modal.vue';
import { GetAllQuizzesUseCase } from '../../../../control/use-cases/get-all-quizzes-use-case';
import { AddQuizUseCase } from '../../../../control/use-cases/add-quiz-use-case';
import { UpdateQuizUseCase } from '../../../../control/use-cases/update-quiz-use-case';
import { DeleteQuizUseCase } from '../../../../control/use-cases/delete-quiz-use-case';
import { PullQuizzesUseCase } from '../../../../control/use-cases/pull-quizzes-use-case';
import { quizTableIo } from '../../../../control/quiz-table/quiz-table-io';
import { QUIZ_RECORD_KIND, QuizRepository } from '../../../../model/quiz-repository';
import type { QuizDto, AddQuizDto } from '../../../../control/dto/quiz-dto';

const router = useRouter();

const getAllQuizzesUseCase = container.resolve(GetAllQuizzesUseCase);
const addQuizUseCase = container.resolve(AddQuizUseCase);
const updateQuizUseCase = container.resolve(UpdateQuizUseCase);
const deleteQuizUseCase = container.resolve(DeleteQuizUseCase);

const columns: DataTableColumn[] = [
    { key: 'id', label: 'ID' },
    { key: 'title', label: 'クイズ名' },
    { key: 'optionCount', label: '選択肢数' },
    { key: 'timeLimit', label: '回答時間' },
    { key: 'actions', label: '操作' },
];

const quizzes = ref<QuizDto[]>([]);
const loading = ref(true);
const selectedIds = ref<string[]>([]);
const importOpen = ref(false);
const { confirm, confirmDelete } = useConfirm();
// 保存と削除は同時に1つだけ(サーバーの応答まで画面を覆うので、連打や Enter の重ね押しで二重に送らない)
const { saving, failure, progress, run: runSave, clear: clearFailure } = useSave();
const showProgress = (p: UploadProgress) => {
    progress.value = uploadProgressText(p);
};

const showModal = ref(false);
const isEditing = ref(false);
/** 開いている入力欄を作り直すための番号(最新を読み込んだときに増やす)。 */
const modalKey = ref(0);
const currentQuiz = ref<QuizDto>({
    id: '',
    title: '',
    question: '',
    timeLimit: 30,
    options: [],
    bgm: null,
    settings: {
        correctBgm: null,
        prizeImage: null,
        prizeName: null,
        prizeBgm: null,
        introBgm: null,
        rankingBgm: null,
    },
});

const loadQuizzes = async () => {
    try {
        quizzes.value = await getAllQuizzesUseCase.execute();
    } catch (error) {
        console.error('クイズ一覧取得エラー:', error);
        toast.error('クイズ一覧の取得に失敗しました');
    } finally {
        loading.value = false;
    }
};

// CSV の書き出し・取込。取り込んだら一覧を読み直す。
const quizIo = quizTableIo({
    repo: container.resolve(QuizRepository),
    afterImport: loadQuizzes,
    warn: (message) => toast.error(message),
});

// 端末の控えが変わったら(他の端末の変更を取り込んだ・保存した)一覧を読み直す。開いている入力欄は、開いたときの内容を保つ。
const onRecordsChanged = ({ kind }: { kind: string }) => {
    if (kind === QUIZ_RECORD_KIND) void loadQuizzes();
};

onMounted(() => {
    void loadQuizzes();
    eventBus.on('records:changed', onRecordsChanged);
});

onUnmounted(() => {
    eventBus.off('records:changed', onRecordsChanged);
});

const addQuiz = () => {
    currentQuiz.value = {
        id: crypto.randomUUID(),
        title: '',
        question: '',
        timeLimit: 30,
        correctNo: 1,
        options: [],
        bgm: null,
        settings: {
            correctBgm: null,
            prizeImage: null,
            prizeName: null,
            prizeBgm: null,
            introBgm: null,
            rankingBgm: null,
        },
    };
    isEditing.value = false;
    openModal();
};

const openModal = () => {
    clearFailure();
    showModal.value = true;
};

// 編集中の変更がキャンセルで一覧のデータへ漏れないよう、options と settings まで複製する(Blob は共有でよい)
const draftOf = (quiz: QuizDto): QuizDto => ({
    ...quiz,
    options: quiz.options.map((o) => ({ ...o })),
    settings: quiz.settings ? { ...quiz.settings } : undefined,
});

const editQuiz = (quiz: QuizDto) => {
    currentQuiz.value = draftOf(quiz);
    isEditing.value = true;
    openModal();
};

// 表示していた内容を前提にして消す(確認を待つ間に一覧が入れ替わっても、別の内容は消さない)。複数でも一覧の書き込みは1回。
const deleteRows = async (rows: QuizDto[], message: string) => {
    const items = rows.flatMap((q) => (q.seen ? [q.seen] : []));
    if (items.length === 0 || !(await confirmDelete(message))) return;
    const ok = await runSave(() => deleteQuizUseCase.execute({ items }));
    if (!ok) return;
    const gone = new Set(items.map((i) => i.id));
    selectedIds.value = selectedIds.value.filter((id) => !gone.has(id));
    await loadQuizzes();
};

const deleteOne = (quiz: QuizDto) => deleteRows([quiz], `「${quiz.title || quiz.id.substring(0, 8)}」を削除しますか?`);
const deleteSelected = () => {
    const rows = quizzes.value.filter((q) => selectedIds.value.includes(q.id));
    return deleteRows(rows, `選択した${rows.length}件のクイズを削除しますか?`);
};

const handleSave = async (edited: QuizDto) => {
    const quiz = normalizeCorrectNo(edited);
    const ok = await runSave(async () => {
        if (isEditing.value) await updateQuizUseCase.execute(quiz, showProgress);
        else {
            const addDto: AddQuizDto = {
                id: quiz.id,
                title: quiz.title,
                question: quiz.question,
                correctNo: quiz.correctNo,
                timeLimit: quiz.timeLimit,
                options: quiz.options,
                bgm: quiz.bgm,
                settings: quiz.settings,
            };
            await addQuizUseCase.execute(addDto, showProgress);
        }
    });
    if (!ok) return;
    closeModal();
    await loadQuizzes();
};

const reloadList = async () => {
    try {
        await container.resolve(PullQuizzesUseCase).execute();
        clearFailure();
    } catch (error) {
        console.error('最新の取得エラー:', error);
        toast.error('最新を取得できませんでした');
    }
    await loadQuizzes();
};

// 他の人が更新していたとき: 入力を捨てて、最新の内容で入力欄を作り直す
const reloadDialog = async () => {
    const ok = await confirm({ message: '入力は破棄されます。続けますか?', confirmLabel: '破棄して読み込む', danger: true });
    if (!ok) return;
    try {
        await container.resolve(PullQuizzesUseCase).execute();
    } catch (error) {
        console.error('最新の取得エラー:', error);
        toast.error('最新を取得できませんでした');
        return;
    }
    await loadQuizzes();
    const latest = quizzes.value.find((q) => q.id === currentQuiz.value.id);
    if (!latest) {
        closeModal();
        toast.info('このクイズは削除されていました');
        return;
    }
    currentQuiz.value = draftOf(latest);
    isEditing.value = true;
    modalKey.value++;
    clearFailure();
};

const closeModal = () => {
    showModal.value = false;
    clearFailure();
};

const copyToClipboard = async (text: string) => {
    try {
        await navigator.clipboard.writeText(text);
        toast.success('IDをコピーしました');
    } catch (err) {
        console.error('コピー失敗:', err);
        toast.error('コピーに失敗しました');
    }
};

const previewQuiz = (quiz: QuizDto) => {
    // Start the preview flow by navigating to the intro preview route (injects preview:true)
    router.push({ name: 'quiz-intro-preview', params: { id: quiz.id } });
};
</script>

<style scoped>
.quiz-id {
    appearance: none;
    background: none;
    border: none;
    padding: 0;
    color: var(--ui-accent, #aee1ff);
    font-family: monospace;
    font-size: var(--ui-font-sm, 0.875rem);
    cursor: pointer;
}

.quiz-title {
    font-weight: 700;
}

.quiz-question {
    color: var(--ui-text-muted, #cfd6dd);
    font-size: var(--ui-font-sm, 0.875rem);
}

.quiz-list__failure {
    margin-bottom: var(--ui-space-3, 12px);
}

.row-actions {
    display: flex;
    gap: var(--ui-space-2, 8px);
}
</style>
