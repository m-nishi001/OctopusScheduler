<template>
    <div class="admin-section">
        <UiToolbar>
            <UiButton variant="primary" icon="add" @click.prevent="openAdd">追加</UiButton>
            <UiButton v-if="selectedPrizes.length" variant="danger" icon="delete" :loading="saving"
                @click="deleteSelected">選択を削除({{ selectedPrizes.length }})</UiButton>
            <TableIoToolbar :count="prizes.length" :on-export="prizeIo.onExport" media-label="素材も含める(ZIP)"
                @import="importOpen = true" />
        </UiToolbar>

        <UiNotice v-if="failure && !dialog" class="prizes-failure" :message="failure.message"
            :action-label="failure.stale ? '最新を読み込む' : undefined" data-testid="prize-list-error" @action="reloadList" />

        <PrizeList :prizes="prizes" v-model:selected="selectedPrizes" :url-of="mediaUrls.urlOf" @edit="openEdit"
            @delete="deleteOne" />

        <TableImportDialog v-model="importOpen" :on-preview="prizeIo.onPreviewImport" allow-replace
            media-label="素材フォルダ" media-hint="CSVの画像・BGMの列のファイル名と同じファイルが入ったフォルダ。ZIPなら不要です" />

        <PrizeDialog v-if="dialog" :key="dialog.key" :prize="dialog.row" :other-prizes="prizes" :saving="saving"
            :failure="failure" @save="handleSave" @close="closeDialog" @reload="reloadDialog" />
        <UiBusyOverlay :visible="saving" title="サーバーに保存しています" :message="progress" />
    </div>
</template>

<script setup lang="ts">
import { TableImportDialog, TableIoToolbar, UiBusyOverlay, UiButton, UiNotice, UiToolbar, toast, useConfirm } from '@octopus/ui-kit';
import { ref, shallowRef, onMounted, onBeforeUnmount } from 'vue';
import { container } from 'tsyringe';
import { eventBus } from '@octopus/client-common/events/event-bus';
import { useSave } from '@octopus/composables/use-save';
import { uploadProgressText } from '@octopus/sync-engine/commit-record';
import { JackpotRepository } from '@model/jackpot-repository';
import type { PrizeRow } from '@model/jackpot-repository';
import { JACKPOT_RECORD_KIND } from '@model/jackpot-record-kinds';
import { CryptoIdGenerator } from '@model/common/crypto-id-generator';
import type { PrizeFields } from '@model/prize/prize';
import { PrizeService } from '@control/prize/prize-service';
import { prizeTableIo } from '@control/prize-table/prize-table-io';
import { useMediaUrls } from '@ui/composables/use-media-urls';
import { usePrizes } from './use-prizes';
import PrizeDialog from './prize-dialog.vue';
import PrizeList from './components/prize-list.vue';

const repo = container.resolve(JackpotRepository);
const prizeService = container.resolve(PrizeService);
const ids = container.resolve(CryptoIdGenerator);
const { prizes, selectedPrizes, fetchPrizes: fetchPrizesInner, deletePrizes } = usePrizes(repo, prizeService);
const mediaUrls = useMediaUrls(repo);
const { confirm, confirmDelete } = useConfirm();
// 保存と削除は同時に1つだけ(サーバーの応答まで画面を覆う)
const { saving, failure, progress, run: runSave, clear: clearFailure } = useSave();

const importOpen = ref(false);

/**
 * 開いているダイアログ。`id` は開いた時点で決める(追加の押し直しが二重にならない)。`row` は開いたときに表示していた行で、
 * 保存の前提になる(追加なら無し)。`key` は入力欄を作り直すための番号。
 */
interface PrizeDialogState {
    id: string;
    row?: PrizeRow;
    key: number;
}
const dialog = shallowRef<PrizeDialogState | null>(null);
let dialogKey = 0;

const open = (id: string, row?: PrizeRow) => {
    clearFailure();
    dialog.value = { id, row, key: ++dialogKey };
};
const openAdd = () => open(ids.nextId());
const openEdit = (row: PrizeRow) => open(row.id, row);
const closeDialog = () => {
    dialog.value = null;
    clearFailure();
};

const fetchPrizes = async () => {
    await fetchPrizesInner();
    // 一覧に出す画像(景品の画像・当選画像)のプレビューを読み直す
    await mediaUrls.load(prizes.value.flatMap((p) => [p.image, p.image2, p.winningImage1, p.winningImage2]));
};

// CSV の書き出し・取込。取り込んだら一覧を読み直す。
const prizeIo = prizeTableIo({
    repo,
    afterImport: fetchPrizes,
    warn: (message) => toast.error(message),
});

const handleSave = async ({ fields, files }: { fields: PrizeFields; files: Map<string, File> }) => {
    const current = dialog.value;
    if (!current) return;
    const ok = await runSave(() =>
        prizeService.savePrize(current.id, fields, current.row?.seen, files, (p) => {
            progress.value = uploadProgressText(p);
        }));
    if (!ok) return;
    closeDialog();
    await fetchPrizes();
};

/** サーバーの最新を取り込んで一覧を読み直す。取り込めなければ false。 */
const pullLatest = async (): Promise<boolean> => {
    try {
        await repo.pull();
    } catch (error) {
        console.error('最新の取得エラー:', error);
        toast.error('最新を取得できませんでした');
        return false;
    }
    await fetchPrizes();
    return true;
};

const reloadList = async () => {
    if (await pullLatest()) clearFailure();
};

// 他の人が更新していたとき: 入力を捨てて、最新の内容で入力欄を作り直す
const reloadDialog = async () => {
    const current = dialog.value;
    if (!current) return;
    if (!(await confirm({ message: '入力は破棄されます。続けますか?', confirmLabel: '破棄して読み込む', danger: true }))) return;
    if (!(await pullLatest())) return;
    const latest = prizes.value.find((p) => p.id === current.id);
    if (!latest) {
        closeDialog();
        toast.info('この景品は削除されていました');
        return;
    }
    openEdit(latest);
};

// 表示していた内容を前提にして消す(確認を待つ間に一覧が入れ替わっても、別の内容は消さない)。複数でもレコードの書き込みは1回。
const deleteRows = async (rows: PrizeRow[], message: string) => {
    if (!rows.length || !(await confirmDelete(message))) return;
    if (await runSave(() => deletePrizes(rows))) await fetchPrizes();
};
const deleteOne = (id: string) => {
    const rows = prizes.value.filter((p) => p.id === id);
    return deleteRows(rows, `「${rows[0]?.name ?? id}」を削除しますか?`);
};
const deleteSelected = () => {
    const rows = prizes.value.filter((p) => selectedPrizes.value.includes(p.id));
    return deleteRows(rows, `選択した${rows.length}件の景品を削除しますか?`);
};

// 控えが変わったら(他の端末の変更を取り込んだ・保存した)一覧を読み直す。開いているダイアログは、開いたときの内容を保つ。
const onRecordsChanged = ({ kind }: { kind: string }) => {
    if (kind === JACKPOT_RECORD_KIND) void fetchPrizes();
};

onMounted(async () => {
    eventBus.on('records:changed', onRecordsChanged);
    await fetchPrizes();
});

onBeforeUnmount(() => {
    eventBus.off('records:changed', onRecordsChanged);
});
</script>

<style scoped>
.prizes-failure {
    margin-bottom: var(--ui-space-3, 12px);
}
</style>
