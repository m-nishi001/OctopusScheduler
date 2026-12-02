<template>
    <footer class="device-cache">
        <span v-if="usage !== null" data-testid="storage-usage">この端末の使用容量: {{ formatUsage(usage) }}</span>
        <UiButton size="sm" :disabled="disabled" :loading="busy" data-testid="clear-cache" @click="onClear">キャッシュを削除</UiButton>
        <p v-if="message" class="device-cache__message" role="status" data-testid="clear-cache-message">{{ message }}</p>
    </footer>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { UiButton, useConfirm } from '@octopus/ui-kit';
import { getStorageUsage } from '@octopus/client-common/storage/app-indexeddb-manager';
import { clearDeviceCache } from '../../../control/auth/auth-session';

/** ログイン画面の下の、端末に保存したデータの使用容量と削除。共用の端末で、手動で消すための手段。 */
defineProps<{ disabled?: boolean }>();
const emit = defineEmits<{ clearing: [value: boolean] }>();
const { confirm } = useConfirm();

const usage = ref<number | null>(null);
const busy = ref(false);
const message = ref('');

const formatUsage = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

async function refreshUsage() {
    usage.value = await getStorageUsage();
}

async function onClear() {
    const ok = await confirm({ title: 'キャッシュを削除', message: 'この端末に保存した控えを消します。サーバーのデータは消えません。続けますか?', confirmLabel: '削除', danger: true });
    if (!ok) return;
    busy.value = true;
    message.value = '';
    emit('clearing', true);
    try {
        await clearDeviceCache();
        message.value = 'キャッシュを削除しました。';
    } catch (e) {
        message.value = e instanceof Error ? e.message : String(e);
    } finally {
        await refreshUsage();
        busy.value = false;
        emit('clearing', false);
    }
}

onMounted(refreshUsage);
</script>

<style scoped>
.device-cache {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--ui-space-2, 8px);
    margin-top: var(--ui-space-5, 24px);
    color: var(--ui-text-muted, #cfd6dd);
    font-size: var(--ui-font-sm, 0.875rem);
}

.device-cache__message {
    width: 100%;
    margin: 0;
}
</style>
