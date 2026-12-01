<template>
    <div ref="root" class="ui-notice" role="alert">
        <p class="ui-notice__message">{{ message }}</p>
        <UiButton v-if="actionLabel" size="sm" @click="emit('action')">{{ actionLabel }}</UiButton>
    </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import UiButton from '../ui-button/ui-button.vue';

/** その場に出す失敗の知らせ(保存できなかった・最新を取得できない)。次の操作があれば、ボタンを1つ出す。 */
defineProps<{ message: string; actionLabel?: string }>();
const emit = defineEmits<{ action: [] }>();

// 長いダイアログの下に出ても気づけるように、出たら見える位置までスクロールする
const root = ref<HTMLElement>();
onMounted(() => root.value?.scrollIntoView?.({ block: 'nearest' }));
</script>

<style scoped>
.ui-notice {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--ui-space-3, 12px);
    padding: var(--ui-space-2, 8px) var(--ui-space-3, 12px);
    border: 1px solid var(--ui-danger, #ff8a80);
    border-radius: var(--ui-radius, 6px);
}

.ui-notice__message {
    margin: 0;
    color: var(--ui-danger, #ff8a80);
    overflow-wrap: anywhere;
}
</style>
