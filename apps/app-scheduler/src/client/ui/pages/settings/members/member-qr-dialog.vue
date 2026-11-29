<template>
    <UiDialog :model-value="modelValue" title="受付QR" size="md" :persistent="!!progress"
        @update:model-value="emit('update:modelValue', $event)">
        <div class="member-qr" data-testid="member-qr-dialog">
            <fieldset class="member-qr__targets" :disabled="!!progress">
                <legend>対象</legend>
                <label v-for="option in options" :key="option.value" class="member-qr__check">
                    <input v-model="target" type="radio" name="member-qr-target" :value="option.value"
                        :disabled="option.value === 'selected' && candidates.selected.length === 0"
                        :data-testid="`member-qr-target-${option.value}`" />
                    {{ option.label }}({{ candidates[option.value].length }}人)
                </label>
            </fieldset>

            <details class="member-qr__info">
                <summary>ⓘ 受付QRの仕組み</summary>
                <ul>
                    <li>何度出力しても同じQRです。無効化するまで有効です。</li>
                    <li>管理者は受付QRの対象外です。</li>
                    <li>無効化したあとに出力すると、新しいQRになります。</li>
                    <li>QRを差し替えるには: 無効化 → 出力</li>
                    <li>受付QRは本人専用のログイン用です。ほかの人に渡さないでください。</li>
                </ul>
            </details>

            <section class="member-qr__action">
                <UiButton variant="primary" :disabled="!!progress || targets.length === 0"
                    :loading="progress?.kind === 'issue'" data-testid="member-qr-download" @click="download">
                    PNGをZIPでダウンロード
                </UiButton>
                <p class="member-qr__note" data-testid="member-qr-note">
                    発行済みの人は前回と同じQR、未発行の人は新しいQRになります(発行済み{{ issued.length }}人/新規{{ targets.length - issued.length }}人)
                </p>
            </section>

            <section class="member-qr__action">
                <label class="member-qr__check">
                    <input v-model="revokeSessions" type="checkbox" :disabled="!!progress" data-testid="member-qr-revoke-sessions" />
                    ログイン中のセッションも終了する
                </label>
                <UiButton variant="danger" :disabled="!!progress || issued.length === 0" :loading="progress?.kind === 'revoke'"
                    data-testid="member-qr-revoke" @click="revoke">
                    QRを無効化(発行済み{{ issued.length }}人)
                </UiButton>
            </section>

            <p v-if="progress" class="member-qr__note" role="status" data-testid="member-qr-progress">
                {{ progress.kind === 'issue' ? '発行中' : '無効化中' }}… {{ progress.done }} / {{ progress.total }}人
            </p>
            <p v-if="error" class="member-qr__error" role="alert">{{ error }}</p>
        </div>
        <template #footer>
            <UiButton :disabled="!!progress" @click="emit('update:modelValue', false)">閉じる</UiButton>
        </template>
    </UiDialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { container } from 'tsyringe';
import { UiButton, UiDialog, toast, useConfirm } from '@octopus/ui-kit';
import { AccountsRepository } from '@octopus/accounts';
import type { Member } from '@octopus/accounts';
import { SessionAdminRepository, buildLoginUrl } from '@octopus/session-hub';
import { saveFile } from '@octopus/client-common/blob/save-file';
import { buildMemberQrZip, memberQrZipFileName } from './login-qr';
import { inQrBatches, memberQrTargets } from './member-qr-targets';
import type { QrTarget } from './member-qr-targets';

const props = defineProps<{
    modelValue: boolean;
    members: Member[];
    selectedIds: string[];
    /** 名簿を読み直す(発行済み・未発行の表示を更新する)。 */
    reload: () => Promise<void>;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>();

const repo = container.resolve(AccountsRepository);
const sessionAdmin = container.resolve(SessionAdminRepository);
const { confirm } = useConfirm();

const options: { value: QrTarget; label: string }[] = [
    { value: 'selected', label: '選択中の一般メンバー' },
    { value: 'all', label: '一般メンバー全員' },
    { value: 'missing', label: '未発行の一般メンバーのみ' },
];

const target = ref<QrTarget>('all');
const revokeSessions = ref(false);
/** 実行中の操作。null なら待機中。 */
const progress = ref<{ kind: 'issue' | 'revoke'; done: number; total: number } | null>(null);
const error = ref('');

const candidates = computed(() => memberQrTargets(props.members, props.selectedIds));
const targets = computed(() => candidates.value[target.value]);
const issued = computed(() => targets.value.filter((m) => m.hasLoginKey));

watch(
    () => props.modelValue,
    (open) => {
        if (!open || progress.value) return;
        target.value = candidates.value.selected.length ? 'selected' : 'all';
        revokeSessions.value = false;
        error.value = '';
    },
    { immediate: true },
);

/** 10人ずつ実行して進捗を出し、成否にかかわらず名簿を読み直す(途中で失敗しても、済んだ分は反映されている)。 */
async function runBatches<T>(
    kind: 'issue' | 'revoke',
    items: T[],
    failure: string,
    run: (batch: T[]) => Promise<void>,
    finish: () => Promise<void> | void,
) {
    error.value = '';
    progress.value = { kind, done: 0, total: items.length };
    try {
        await inQrBatches(items, run, (done) => (progress.value = { kind, done, total: items.length }));
        await finish();
    } catch (e) {
        error.value = `${failure}: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
        await props.reload();
        progress.value = null;
    }
}

/** 発行は何度実行しても同じキーになるので、失敗したらもう一度押せばよい。 */
async function download() {
    if (progress.value || targets.value.length === 0) return;
    const rows = [...targets.value];
    const keys: Record<string, string> = {};
    await runBatches(
        'issue',
        rows,
        '受付QRを出力できませんでした。もう一度お試しください',
        async (batch) => {
            Object.assign(keys, await repo.issueLoginKeys(batch.map((m) => m.id)));
        },
        async () => {
            const base = await sessionAdmin.appBaseUrl();
            const items = rows.map((m) => ({ id: m.id, name: m.name, url: buildLoginUrl(m.id, keys[m.id], base) }));
            saveFile({ filename: memberQrZipFileName(), mime: 'application/zip', bytes: buildMemberQrZip(items) });
            toast.success(`${rows.length}人の受付QRを出力しました`);
        },
    );
}

async function revoke() {
    if (progress.value || issued.value.length === 0) return;
    const ids = issued.value.map((m) => m.id);
    const sessions = revokeSessions.value;
    const ok = await confirm({
        title: '受付QRの無効化',
        message: `${ids.length}人の受付QRを無効化します。配布済みのQRは使えなくなります。差し替える場合は、続けて[PNGをZIPでダウンロード]を押してください。\n${sessions ? 'ログイン中のセッションも終了します。' : 'ログイン中のセッションは終了しません。'}`,
        confirmLabel: '無効化',
        danger: true,
    });
    if (!ok) return;
    await runBatches(
        'revoke',
        ids,
        '受付QRを無効化できませんでした。もう一度お試しください',
        (batch) => repo.revokeLoginKeys(batch, { revokeSessions: sessions }),
        () => {
            toast.success(`${ids.length}人の受付QRを無効化しました`);
        },
    );
}
</script>

<style scoped>
.member-qr {
    display: flex;
    flex-direction: column;
    gap: var(--ui-space-3, 12px);
    font-size: var(--ui-font-sm, 0.875rem);
}

.member-qr__targets {
    display: flex;
    flex-direction: column;
    gap: var(--ui-space-2, 8px);
    margin: 0;
    padding: var(--ui-space-3, 12px);
    border: 1px solid var(--ui-border, #3a424a);
    border-radius: var(--ui-radius, 8px);
    min-width: 0;
}

.member-qr__check {
    display: flex;
    align-items: center;
    gap: var(--ui-space-2, 8px);
}

.member-qr__info summary {
    cursor: pointer;
}

.member-qr__info ul {
    margin: var(--ui-space-2, 8px) 0 0;
    padding-left: 1.4em;
}

.member-qr__action {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--ui-space-2, 8px);
}

.member-qr__note {
    margin: 0;
    color: var(--ui-text-muted, #cfd6dd);
}

.member-qr__error {
    margin: 0;
    color: var(--ui-danger, #e5484d);
    overflow-wrap: anywhere;
}
</style>
