<template>
  <UiDialog :model-value="true" :title="mode === 'edit' ? 'メンバー詳細' : 'メンバーを追加'" size="lg" nested
    :close-on-overlay="false" confirm-label="保存" :loading="saving" :confirm-disabled="!canSubmit"
    @confirm="submit" @close="$emit('cancel')">

        <div v-if="mode === 'add'" class="form-group">
          <label>登録方法</label>
          <div class="photo-mode">
            <label><input type="radio" v-model="attachMode" value="new" /> 新規作成</label>
            <label>
              <input type="radio" v-model="attachMode" value="existing"
                :disabled="!existingDirectoryMembers.length" /> 共有マスタから選択
            </label>
          </div>
        </div>

        <div v-if="mode === 'add' && attachMode === 'existing'" class="form-group">
          <label>メンバー</label>
          <select v-model="selectedExistingId">
            <option value="">選択してください</option>
            <option v-for="m in existingDirectoryMembers" :key="m.id" :value="m.id">{{ m.name }}</option>
          </select>
        </div>

        <div class="form-group">
          <label>名前</label>
          <input v-model="name" type="text" placeholder="メンバー名"
            :disabled="mode === 'add' && attachMode === 'existing'" />
        </div>

        <div class="form-group">
          <label>メンバー抽選の当選しやすさ（{{ MIN_WEIGHT }}〜{{ MAX_WEIGHT }}）</label>
          <input v-model.number="weight" type="number" :min="MIN_WEIGHT" :max="MAX_WEIGHT" step="1" data-testid="member-weight" />
          <div class="hint">大きいほどメンバー抽選で選ばれやすい。標準は{{ DEFAULT_WEIGHT }}</div>
        </div>

        <div class="form-group">
          <label><input v-model="eligible" type="checkbox" data-testid="member-eligible" /> ジャックポットの抽選の対象にする</label>
          <div class="hint">管理者かどうかとは関係なく、ここで選んだ人だけが抽選に入ります。</div>
        </div>

        <p class="hint">顔写真は、設定の「メンバー」(共通の名簿)で設定します。</p>

        <UiNotice v-if="failure" :message="failure.message" :action-label="failure.stale ? '最新を読み込む' : undefined"
          data-testid="member-save-error" @action="$emit('reload')" />
  </UiDialog>
</template>

<script setup lang="ts">
import { UiDialog, UiNotice } from '@octopus/ui-kit';
import type { SaveFailure } from '@octopus/composables/use-save';
import { ref, computed, watch } from 'vue';
import { DEFAULT_WEIGHT, MAX_WEIGHT, MIN_WEIGHT, resolveWeight } from '@model/draw/weighted-selector';
import { DEFAULT_ELIGIBLE } from '@model/member/eligibility';
import type { Member as DirectoryMember } from '@octopus/accounts';
import type { MemberFormInput } from '../use-members';

const props = defineProps({
  mode: { type: String as () => 'add' | 'edit', required: true },
  member: { type: Object, default: null },
  existingDirectoryMembers: { type: Array as () => DirectoryMember[], default: () => [] },
  /** 新規に追加するメンバーの id(ダイアログを開いた時点で決まる)。 */
  newId: { type: String, required: true },
  saving: { type: Boolean, default: false },
  failure: { type: Object as () => SaveFailure | null, default: null },
});

const emit = defineEmits<{
  submit: [input: MemberFormInput];
  cancel: [];
  reload: [];
}>();

const name = ref('');
const weight = ref<number>(DEFAULT_WEIGHT);
const eligible = ref<boolean>(DEFAULT_ELIGIBLE);
const attachMode = ref<'new' | 'existing'>('new');
const selectedExistingId = ref('');

watch(attachMode, (value) => {
  if (value === 'new') {
    selectedExistingId.value = '';
    name.value = '';
  }
});

watch(selectedExistingId, (id) => {
  const found = props.existingDirectoryMembers.find((m) => m.id === id);
  name.value = found ? found.name : '';
});

const canSubmit = computed(() => {
  if (props.saving) return false;
  if (!Number.isInteger(weight.value) || weight.value < MIN_WEIGHT || weight.value > MAX_WEIGHT) return false;
  if (props.mode === 'add' && attachMode.value === 'existing') {
    return !!selectedExistingId.value;
  }
  return !!name.value.trim();
});

const loadFromMember = (member: any) => {
  name.value = member.name;
  weight.value = resolveWeight(member.weight);
  eligible.value = member.eligible ?? DEFAULT_ELIGIBLE;
};

if (props.mode === 'edit' && props.member) {
  loadFromMember(props.member);
}

const submit = () => {
  if (!canSubmit.value) return;
  const existing = props.mode === 'add' && attachMode.value === 'existing' ? selectedExistingId.value : undefined;
  emit('submit', {
    id: props.member?.id ?? existing ?? props.newId,
    name: name.value,
    weight: weight.value,
    eligible: eligible.value,
  });
};

</script>
