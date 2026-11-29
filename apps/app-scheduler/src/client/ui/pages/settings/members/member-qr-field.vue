<template>
    <div class="member-qr-field" data-testid="member-qr-field">
        <p class="member-qr-field__status">受付QR: {{ member.hasLoginKey ? '発行済み' : '未発行' }}</p>
        <p v-if="adminSelected" class="member-qr-field__note">管理者は受付QRの対象外です。管理者にして保存すると、受付QRは無効になります。</p>
        <div class="member-qr-field__actions">
            <UiButton size="sm" :disabled="adminSelected || !!busy" :loading="busy === 'download'"
                data-testid="member-qr-png" @click="download">
                {{ member.hasLoginKey ? 'QRを再ダウンロード(同じQR)' : 'QRを発行してダウンロード' }}
            </UiButton>
            <UiButton size="sm" variant="danger" :disabled="adminSelected || !!busy || !member.hasLoginKey"
                :loading="busy === 'revoke'" data-testid="member-qr-invalidate" @click="revoke">
                QRを無効化
            </UiButton>
        </div>
        <label class="member-qr-field__check">
            <input v-model="revokeSessions" type="checkbox" :disabled="adminSelected || !!busy || !member.hasLoginKey"
                data-testid="member-qr-field-sessions" />
            無効化するとき、ログイン中のセッションも終了する
        </label>
        <p v-if="notice" class="member-qr-field__note" role="status">{{ notice }}</p>
        <p v-if="error" class="member-qr-field__error" role="alert">{{ error }}</p>
    </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { container } from 'tsyringe';
import { UiButton, useConfirm } from '@octopus/ui-kit';
import { AccountsRepository } from '@octopus/accounts';
import type { Member } from '@octopus/accounts';
import { SessionAdminRepository, buildLoginUrl } from '@octopus/session-hub';
import { saveFile } from '@octopus/client-common/blob/save-file';
import { createMemberQrFileNameResolver, qrPngBytes } from './login-qr';

const props = defineProps<{
    /** 保存済みの一般メンバー(名簿のいまの状態)。 */
    member: Member;
    /** 編集フォームで「管理者にする」を選んでいる。 */
    adminSelected: boolean;
    reload: () => Promise<void>;
}>();

const repo = container.resolve(AccountsRepository);
const sessionAdmin = container.resolve(SessionAdminRepository);
const { confirm } = useConfirm();

const busy = ref<'download' | 'revoke' | null>(null);
const revokeSessions = ref(false);
const notice = ref('');
const error = ref('');

async function run(kind: 'download' | 'revoke', failure: string, action: () => Promise<void>) {
    busy.value = kind;
    notice.value = '';
    error.value = '';
    try {
        await action();
        await props.reload();
    } catch (e) {
        error.value = `${failure}: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
        busy.value = null;
    }
}

async function download() {
    if (busy.value) return;
    const { id, name } = props.member;
    await run('download', '受付QRを出力できませんでした', async () => {
        const keys = await repo.issueLoginKeys([id]);
        const url = buildLoginUrl(id, keys[id], await sessionAdmin.appBaseUrl());
        saveFile({ filename: createMemberQrFileNameResolver()(id, name), mime: 'image/png', bytes: qrPngBytes(url) });
    });
}

async function revoke() {
    if (busy.value) return;
    const { id, name } = props.member;
    const sessions = revokeSessions.value;
    const ok = await confirm({
        title: '受付QRの無効化',
        message: `${name}さんの受付QRを無効化します。配布済みのQRは使えなくなります。差し替える場合は、続けて[QRを発行してダウンロード]を押してください。${sessions ? '\nログイン中のセッションも終了します。' : ''}`,
        confirmLabel: '無効化',
        danger: true,
    });
    if (!ok) return;
    await run('revoke', '受付QRを無効化できませんでした', async () => {
        await repo.revokeLoginKeys([id], { revokeSessions: sessions });
        notice.value = '無効化しました。新しいQRは[QRを発行してダウンロード]から発行できます';
    });
}
</script>

<style scoped>
.member-qr-field {
    display: flex;
    flex-direction: column;
    gap: var(--ui-space-2, 8px);
    font-size: var(--ui-font-sm, 0.875rem);
}

.member-qr-field__status,
.member-qr-field__note,
.member-qr-field__error {
    margin: 0;
}

.member-qr-field__note {
    color: var(--ui-text-muted, #cfd6dd);
}

.member-qr-field__error {
    color: var(--ui-danger, #e5484d);
    overflow-wrap: anywhere;
}

.member-qr-field__actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--ui-space-2, 8px);
}

.member-qr-field__actions :deep(.ui-button) {
    white-space: normal;
}

.member-qr-field__check {
    display: flex;
    align-items: center;
    gap: var(--ui-space-2, 8px);
}
</style>
