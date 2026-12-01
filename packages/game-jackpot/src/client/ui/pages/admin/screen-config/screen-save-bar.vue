<template>
    <div class="screen-save-bar">
        <UiNotice v-if="failure" :message="failure.message" :action-label="failure.stale ? '最新を読み込む' : undefined"
            data-testid="screen-save-error" @action="emit('reload')" />
        <div class="screen-save-bar__row">
            <UiButton :disabled="saving" @click="emit('save')">保存</UiButton>
            <slot />
            <div class="screen-save-bar__status">{{ status }}</div>
        </div>
        <UiBusyOverlay :visible="saving" title="サーバーに保存しています" :message="progress" />
    </div>
</template>

<script setup lang="ts">
import { UiBusyOverlay, UiButton, UiNotice } from '@octopus/ui-kit';
import type { SaveFailure } from '@octopus/composables/use-save';

/** 画面設定の保存ボタンと、保存の状態(送っている途中・失敗の理由)。 */
defineProps<{ saving: boolean; failure: SaveFailure | null; progress: string; status: string }>();
const emit = defineEmits<{ save: []; reload: [] }>();
</script>

<style scoped>
.screen-save-bar {
    display: flex;
    flex-direction: column;
    gap: var(--ui-space-3, 12px);
}

.screen-save-bar__row {
    display: flex;
    align-items: center;
    gap: 12px;
}

.screen-save-bar__status {
    font-size: var(--ui-font-sm, 0.875rem);
    color: var(--ui-text-muted, #cfd6dd);
}
</style>
