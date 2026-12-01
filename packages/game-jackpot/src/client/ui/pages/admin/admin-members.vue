<template>
  <div class="admin-section">
    <UiToolbar>
      <UiButton variant="primary" icon="add" @click.prevent="openAdd">追加</UiButton>
      <UiButton v-if="selectedMembers.length" variant="danger" icon="restore" :loading="saving" @click="resetSelected">
        選択の設定を初期値に戻す({{ selectedMembers.length }})
      </UiButton>
      <TableIoToolbar :count="members.length" :on-export="memberIo.onExport" @import="importOpen = true" />
    </UiToolbar>

    <UiNotice v-if="failure && !modal" class="members-failure" :message="failure.message"
      :action-label="failure.stale ? '最新を読み込む' : undefined" data-testid="member-list-error" @action="reloadList" />

    <MemberList :members="members" v-model:selected="selectedMembers" :get-member-image-src="getMemberImageSrc"
      @edit="openEdit" @delete="resetOne" />
  </div>

  <TableImportDialog v-model="importOpen" :on-preview="memberIo.onPreviewImport" csv-only />

  <MemberFormDialog v-if="modal" :key="modal.key" :mode="modal.seen ? 'edit' : 'add'" :member="modal.seen" :new-id="modal.newId"
    :existing-directory-members="availableDirectoryMembers" :saving="saving" :failure="failure" @submit="onFormSubmit"
    @cancel="closeModal" @reload="reloadDialog" />
  <UiBusyOverlay :visible="saving" title="サーバーに保存しています" />
</template>

<script setup lang="ts">
import { TableImportDialog, TableIoToolbar, UiBusyOverlay, UiButton, UiNotice, UiToolbar, toast, useConfirm } from '@octopus/ui-kit';
import { ref, shallowRef, onMounted, onBeforeUnmount } from 'vue';
import { container } from 'tsyringe';
import { eventBus } from '@octopus/client-common/events/event-bus';
import { useSave } from '@octopus/composables/use-save';
import { AccountsRepository, MemberPhotoCache, rosterTableIo } from '@octopus/accounts';
import { MemberRepository } from '@model/member/member-repository';
import { MEMBER_EXTRAS_KIND } from '@model/jackpot-record-kinds';
import { CryptoIdGenerator } from '@model/common/crypto-id-generator';
import { jackpotMemberTable } from '@control/member-table/jackpot-member-table';
import type { MemberDto } from '@control/member/dto/member-dto';
import { useMembers } from './use-members';
import type { MemberFormInput } from './use-members';
import MemberList from './components/member-list.vue';
import MemberFormDialog from './components/member-form-dialog.vue';

const {
  members,
  availableDirectoryMembers,
  selectedMembers,
  getMemberImageSrc,
  fetchMembers,
  addMember,
  updateMember,
  resetMembers,
} = useMembers();

const repo = container.resolve(MemberRepository);
const ids = container.resolve(CryptoIdGenerator);
const { confirm } = useConfirm();
// 保存は同時に1つだけ(サーバーの応答まで画面を覆う)
const { saving, failure, run: runSave, clear: clearFailure } = useSave();

// CSV の書き出し・取込は設定>メンバーと同じ部品(写真の縮小・送信も同じ)。共有の名簿は消さないので、置き換えは付けない。
// 当選しやすさの列は、名簿に書いたあと、拡張設定へ1回で反映する。
const memberIo = rosterTableIo({
  repo: container.resolve(AccountsRepository),
  photos: container.resolve(MemberPhotoCache),
  table: jackpotMemberTable(repo),
  afterImport: fetchMembers,
  warn: (message) => toast.error(message),
});
const importOpen = ref(false);

/**
 * 開いているダイアログ。`seen` は開いたときに表示していた内容で、保存の前提になる(追加なら無し)。
 * `newId` は新規に追加するメンバーの id で、開いた時点で決める(押し直しが二重にならない)。
 */
const modal = shallowRef<{ seen?: MemberDto; newId: string; key: number } | null>(null);
let modalKey = 0;
const open = (seen?: MemberDto) => {
  clearFailure();
  modal.value = { seen, newId: ids.nextId(), key: ++modalKey };
};
const openAdd = () => open();
const openEdit = (member: MemberDto) => open({ ...member });
const closeModal = () => {
  modal.value = null;
  clearFailure();
};

const onFormSubmit = async (input: MemberFormInput) => {
  const current = modal.value;
  if (!current) return;
  const ok = await runSave(() => (current.seen ? updateMember(current.seen, input) : addMember(input)));
  if (!ok) return;
  closeModal();
  await fetchMembers();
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
  await fetchMembers();
  return true;
};

const reloadList = async () => {
  if (await pullLatest()) clearFailure();
};

// 他の人が更新していたとき: 入力を捨てて、最新の内容で入力欄を作り直す
const reloadDialog = async () => {
  const id = modal.value?.seen?.id ?? modal.value?.newId;
  if (!(await confirm({ message: '入力は破棄されます。続けますか?', confirmLabel: '破棄して読み込む', danger: true }))) return;
  if (!(await pullLatest())) return;
  const latest = members.value.find((m) => m.id === id);
  if (latest) openEdit(latest);
  else closeModal();
};

/** 名簿からは消さず、ジャックポットの設定(当選しやすさ)だけを初期値に戻す。表示していた内容が前提。 */
const reset = async (rows: MemberDto[], message: string) => {
  const ok = await confirm({ title: '設定を初期値に戻す', message: `${message}名簿からは削除されません(メンバーの追加・削除は 設定 > メンバー で行います)。`, confirmLabel: '初期値に戻す', danger: true });
  if (!ok) return;
  if (await runSave(() => resetMembers(rows))) await fetchMembers();
};
const rowsOf = (targets: readonly string[]) => members.value.filter((m) => targets.includes(m.id)).map((m) => ({ ...m }));
const resetOne = (id: string) => reset(rowsOf([id]), 'このメンバーのジャックポットの設定(当選しやすさ)を初期値に戻しますか?');
const resetSelected = () => {
  const rows = rowsOf(selectedMembers.value);
  return reset(rows, `選択した${rows.length}人のジャックポットの設定(当選しやすさ)を初期値に戻しますか?`);
};

// 控えが変わったら(他の端末の変更を取り込んだ・保存した)一覧を読み直す。開いているダイアログは、開いたときの内容を保つ。
const onRecordsChanged = ({ kind }: { kind: string }) => {
  if (kind === MEMBER_EXTRAS_KIND) void fetchMembers();
};

onMounted(async () => {
  eventBus.on('records:changed', onRecordsChanged);
  await fetchMembers();
});

onBeforeUnmount(() => {
  eventBus.off('records:changed', onRecordsChanged);
});
</script>

<style scoped>
.members-failure {
  margin-bottom: var(--ui-space-3, 12px);
}
</style>
