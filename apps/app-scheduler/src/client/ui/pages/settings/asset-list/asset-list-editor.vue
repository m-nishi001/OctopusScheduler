<template>
    <div class="asset-list-editor">
        <UiToolbar>
            <UiButton variant="primary" icon="add" @click.prevent="openAddModal">追加</UiButton>
            <UiButton variant="danger" icon="delete" :disabled="!selectedAssets.length"
                @click="deleteSelectedAssets">選択削除</UiButton>
            <TableIoToolbar :count="assets.length" :on-export="assetIo.onExport" media-label="素材も含める(ZIP)"
                @import="importOpen = true" />
        </UiToolbar>

        <UiNotice v-if="failure && !showAddModal" class="failure" :message="failure.message"
            :action-label="failure.stale ? '最新を読み込む' : undefined" data-testid="asset-list-error" @action="reloadList" />

        <DataTable :columns="columns" :rows="rows" row-key="id" selectable v-model:selected="selectedAssets"
            empty-text="アセットはありません">
            <template #cell-preview="{ row }">
                <img v-if="row.kind === 'image' && row.asset.url" :src="row.asset.url" alt="preview"
                    class="preview-thumb" />
                <video v-else-if="row.kind === 'video' && row.asset.url" :src="row.asset.url" controls
                    class="preview-thumb"></video>
                <audio v-else-if="row.kind === 'audio' && row.asset.url" :src="row.asset.url" controls
                    class="preview-audio"></audio>
                <span v-else>{{ row.name }}</span>
            </template>
            <template #cell-actions="{ row }">
                <div class="row-actions">
                    <UiButton size="sm" icon="play" icon-only aria-label="プレビュー" @click="onPreview(row.asset)" />
                    <UiButton size="sm" variant="danger" icon="delete" icon-only aria-label="削除"
                        @click="deleteAsset(row.id)" />
                </div>
            </template>
        </DataTable>

        <TableImportDialog v-model="importOpen" :on-preview="assetIo.onPreviewImport" allow-replace media-label="素材フォルダ"
            media-hint="CSVの「名前」列と同じファイル名のファイルが入ったフォルダ。ZIPなら不要です。置き換えでも、イベントが使っている素材は削除しません" />

        <UiDialog :model-value="showAddModal" title="アセットを追加" size="md" :persistent="saving"
            confirm-label="追加" :loading="saving" :confirm-disabled="!selectedFiles.length"
            @confirm="confirmAdd" @cancel="closeAddModal" @close="closeAddModal">
            <UiNotice v-if="failure" class="failure" :message="failure.message" data-testid="asset-add-error" />
            <p class="modal-lead">追加するファイルを選択してください。</p>
            <input type="file" @change="onFileChange" accept="image/*,audio/*,video/*" multiple
                class="file-input" :disabled="saving" />

            <div class="selected-files" v-if="selectedFiles.length">
                <strong>選択中（{{ selectedFiles.length }}）:</strong>
                <ul>
                    <li v-for="{ id, file: f } in selectedFiles" :key="id">
                        <div class="modal-file-row">
                            <span class="file-name">{{ f.name }}</span>
                            <span class="file-size">({{ f.size }} bytes)</span>
                        </div>
                    </li>
                </ul>
            </div>
        </UiDialog>

        <UiDialog :model-value="!!previewAsset" title="プレビュー" size="lg" @close="closePreview">
            <template v-if="previewAsset">
                <img v-if="previewAssetType === 'image'" :src="previewAsset.url" alt="preview" class="preview-media" />
                <audio v-else-if="previewAssetType === 'audio'" :src="previewAsset.url" controls />
                <video v-else-if="previewAssetType === 'video'" :src="previewAsset.url" controls class="preview-media" />
            </template>
            <template #footer>
                <UiButton @click="closePreview">閉じる</UiButton>
            </template>
        </UiDialog>

        <UiBusyOverlay :visible="saving" title="サーバーに保存しています" :message="progress" />
    </div>
</template>

<script setup lang="ts">
import { DataTable, TableImportDialog, TableIoToolbar, UiBusyOverlay, UiButton, UiDialog, UiNotice, UiToolbar, toast, useConfirm } from '@octopus/ui-kit';
import { useSave } from '@octopus/composables/use-save';
import { uploadProgressText } from '@octopus/sync-engine/commit-record';
import { ASSET_RECORD_KIND } from '../../../../model/asset/asset-repository';
import type { DataTableColumn } from '@octopus/ui-kit';
import { ref, onMounted, computed, onBeforeUnmount } from 'vue';
import { container } from 'tsyringe';
import { AssetService } from '../../../../control/asset/asset-service';
import { AppEventService } from '../../../../control/app-event/app-event-service';
import { assetTableIo } from '../../../../control/asset-table/asset-table-io';
import { MAX_BLOB_BYTES, MAX_BLOB_MB } from '@octopus/infrastructures/interfaces';
import { eventBus } from '@octopus/client-common/events/event-bus';
import { classifyMedia } from '../../../../model/media/media-kind';
import { folderOf } from '../../../../model/media/media-catalog';

const assetService = container.resolve(AssetService);

const assets = ref<any[]>([]);
// 中身のハッシュ → 画面のプレビュー用の object URL(読み直しても、同じ中身は同じ URL のまま)
const objectUrlMap = new Map<string, string>();
/** 追加するファイル。id は選んだ時点で決める(応答が失われて押し直しても、二重にならない)。 */
const selectedFiles = ref<{ id: string; file: File }[]>([]);
const selectedAssets = ref<string[]>([]);
const importOpen = ref(false);
// 追加と削除は同時に1つだけ(サーバーの応答まで画面を覆う)
const { saving, failure, progress, run, clear: clearFailure } = useSave();

// CSV の書き出し・取込。取り込んだら一覧を読み直す。
const assetIo = assetTableIo({
    assets: assetService,
    events: container.resolve(AppEventService),
    afterImport: () => fetchAssets(),
    warn: (message) => toast.error(message),
});

const columns: DataTableColumn[] = [
    { key: 'preview', label: 'プレビュー' },
    { key: 'name', label: 'アセット名', sortable: true },
    { key: 'kind', label: '種別', sortable: true },
    { key: 'folder', label: 'フォルダ', sortable: true },
    { key: 'sizeLabel', label: 'サイズ' },
    { key: 'actions', label: '操作' },
];

const rows = computed(() =>
    assets.value.map((asset) => ({
        id: asset.id,
        name: asset.name,
        kind: deriveAssetKind(asset),
        folder: folderOf(asset.directoryId),
        sizeLabel: `${(asset.size / 1024 / 1024).toFixed(2)} MB`,
        asset,
    }))
);

const { confirmDelete } = useConfirm();

const showAddModal = ref(false);
const openAddModal = () => { clearFailure(); showAddModal.value = true; };
const closeAddModal = () => { showAddModal.value = false; selectedFiles.value = []; clearFailure(); };

const previewAsset = ref<any>(null);
const previewAssetType = ref<string | null>(null);

const fetchAssets = async () => {
    const raw = await assetService.getAssets();
    const used = new Set<string>();
    assets.value = raw.map((a) => {
        const hash = a.seen!.hash;
        used.add(hash);
        let url = objectUrlMap.get(hash);
        if (!url) objectUrlMap.set(hash, (url = URL.createObjectURL(a.blob)));
        return { ...a, url };
    });
    for (const [hash, url] of objectUrlMap) {
        if (used.has(hash)) continue;
        URL.revokeObjectURL(url);
        objectUrlMap.delete(hash);
    }
    selectedAssets.value = selectedAssets.value.filter((id) => assets.value.some((a) => a.id === id));
};

// 端末の控えが変わったら(他の端末の変更を取り込んだ・保存した)一覧を読み直す
const onRecordsChanged = ({ kind }: { kind: string }) => {
    if (kind === ASSET_RECORD_KIND) void fetchAssets();
};

const onFileChange = (e: Event) => {
    const files = (e.target as HTMLInputElement).files;
    if (files) selectedFiles.value = Array.from(files, (file) => ({ id: crypto.randomUUID(), file }));
};

/** 追加する。失敗したら、ダイアログと選んだファイルを残して理由を出す。 */
const confirmAdd = async () => {
    // 上限を超えるファイルは、送っても必ず断られる。追加せず、理由を知らせる
    for (const { file: f } of selectedFiles.value.filter((s) => s.file.size > MAX_BLOB_BYTES)) {
        toast.error(`「${f.name}」は ${(f.size / 1024 / 1024).toFixed(1)}MB で、上限(${MAX_BLOB_MB}MB)を超えているため追加できません。圧縮してください`);
    }
    selectedFiles.value = selectedFiles.value.filter((s) => s.file.size <= MAX_BLOB_BYTES);
    if (!selectedFiles.value.length) return closeAddModal();
    const now = new Date().toISOString();
    const added = selectedFiles.value.map(({ id, file }) => ({ id, blob: file, name: file.name, uploadedAt: now, lastUpdated: now, size: file.size }));
    const ok = await run(async () => {
        await assetService.addAssets(added, (p) => (progress.value = uploadProgressText(p)));
    });
    if (!ok) return;
    closeAddModal();
    await fetchAssets();
};

// 表示していた内容を前提にして消す(確認を待つ間に一覧が入れ替わっても、別の内容は消さない)。複数でも保存は1回。
const deleteRows = async (ids: string[], message: string) => {
    const seen = assets.value.filter((a) => ids.includes(a.id)).map((a) => a.seen);
    if (!seen.length || !(await confirmDelete(message))) return;
    if (await run(() => assetService.deleteAssets(seen))) await fetchAssets();
};
const deleteAsset = (id: string) => deleteRows([id], 'このアセットを削除しますか?');
const deleteSelectedAssets = () => deleteRows(selectedAssets.value, `選択した${selectedAssets.value.length}件のアセットを削除しますか?`);

const reloadList = async () => {
    try {
        await assetService.pull();
        clearFailure();
    } catch (e) {
        console.error('Failed to pull assets', e);
        toast.error('最新を取得できませんでした');
    }
    await fetchAssets();
};

const onPreview = (asset: any) => { previewAsset.value = asset; previewAssetType.value = deriveAssetKind(asset); };
const closePreview = () => { previewAsset.value = null; previewAssetType.value = null; };

onBeforeUnmount(() => {
    eventBus.off('records:changed', onRecordsChanged);
    for (const url of objectUrlMap.values()) URL.revokeObjectURL(url);
    objectUrlMap.clear();
});

onMounted(() => {
    eventBus.on('records:changed', onRecordsChanged);
    void fetchAssets();
});

function deriveAssetKind(asset: any): string {
    return classifyMedia(asset.blob?.type, asset.name);
}
</script>

<style scoped>
.row-actions {
    display: flex;
    gap: var(--ui-space-2, 8px);
}

.preview-thumb {
    display: block;
    max-width: 120px;
    max-height: 80px;
    object-fit: contain;
}

.preview-audio {
    max-width: 100%;
}

.failure {
    margin-bottom: var(--ui-space-3, 12px);
}

.selected-files ul {
    margin: var(--ui-space-1, 4px) 0 0;
    padding-left: 1.2em;
    font-size: var(--ui-font-sm, 0.875rem);
}

.modal-lead {
    margin: 0 0 var(--ui-space-3, 12px);
    color: var(--ui-text-muted, #cfd6dd);
}

.preview-media {
    display: block;
    max-width: 100%;
    max-height: 70dvh;
    margin: 0 auto;
}
</style>
