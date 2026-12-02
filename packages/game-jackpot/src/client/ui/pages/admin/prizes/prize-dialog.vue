<template>
    <UiDialog :model-value="true" :title="prize ? '景品詳細' : '新しい景品を追加'" size="xl" :close-on-overlay="false" @close="emit('close')">
        <PrizeForm ref="formRef" :mode="prize ? 'edit' : 'add'" :prize="prize" :other-prizes="otherPrizes"
            @submit="emit('save', $event)" @cancel="emit('close')" />
        <UiNotice v-if="failure" :message="failure.message" :action-label="failure.stale ? '最新を読み込む' : undefined"
            data-testid="prize-save-error" @action="emit('reload')" />
        <template #footer>
            <UiButton @click="emit('close')">キャンセル</UiButton>
            <UiButton variant="primary" :disabled="saving" @click="formRef?.submit()">保存</UiButton>
        </template>
    </UiDialog>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { UiButton, UiDialog, UiNotice } from '@octopus/ui-kit';
import type { SaveFailure } from '@octopus/composables/use-save';
import PrizeForm from '../../../components/prizes/prize-form.vue';
import type { Prize, PrizeFields } from '@model/prize/prize';

/** 景品の追加・編集のダイアログ(`prize` が無ければ追加)。保存は親が行い、失敗したら閉じずに入力を残して理由を出す。 */
defineProps<{ prize?: Prize; otherPrizes: Prize[]; saving: boolean; failure: SaveFailure | null }>();
const emit = defineEmits<{
    save: [input: { fields: PrizeFields; files: Map<string, File> }];
    close: [];
    reload: [];
}>();

const formRef = ref<{ submit(): void }>();
</script>
