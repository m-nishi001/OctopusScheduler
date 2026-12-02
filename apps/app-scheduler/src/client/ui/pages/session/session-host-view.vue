<template>
    <div class="host-view">
        <header class="host-view__header">
            <ConnectionBanner :phase="state.phase" :failure-count="state.failureCount" />
            <div class="host-view__tools">
                <UiButton size="sm" @click="router.push('/sessions')">セッション一覧</UiButton>
                <UiButton v-if="joined" size="sm" variant="ghost" @click="leave">{{ isMirror ? '副ホストをやめる' : 'ホストをやめる' }}</UiButton>
            </div>
        </header>

        <main class="host-view__main">
            <template v-if="joined && state.session">
                <h1 class="host-view__title">
                    {{ state.session.name }}
                    <span v-if="state.session.mode === 'demo'" class="host-view__tag">デモ</span>
                </h1>
                <p v-if="isMirror" class="host-view__mirror" data-testid="host-mirror">副ホスト（確認用ミラー）: 主ホストと同じ画面と音を出します。この端末では操作できません。</p>
                <p class="host-view__count" data-testid="host-count">
                    <span class="host-view__count-num">{{ state.presence?.clientCount ?? 0 }}</span>
                    <span class="host-view__count-unit">人が参加中</span>
                </p>
                <p class="host-view__guide" data-testid="host-guide">
                    参加者は、スマホで受付のQRコード(またはIDとパスワード)からログインして、参加者ポータルに入ります。
                </p>
                <p class="host-view__presence">管理端末 {{ state.presence?.admins.length ?? 0 }} 台</p>
                <p class="host-view__hint" data-testid="prepare-status">{{ prepareText }}</p>
                <p class="host-view__hint">{{ isMirror ? 'この画面は主ホストに合わせて切り替わります。' : 'この画面は管理端末からの操作で切り替わります。' }}</p>
            </template>

            <template v-else-if="state.phase === 'replaced' && state.session?.id === sessionId">
                <p class="host-view__error" role="alert" data-testid="replaced">
                    別の端末がこのセッションのホストを引き継ぎました。この端末は操作を受け付けません。
                </p>
                <UiButton variant="primary" :loading="joining" @click="takeOver">この端末をホストに戻す</UiButton>
                <UiButton :loading="joining" @click="joinAsMirror">副ホストとして参加する</UiButton>
            </template>

            <template v-else-if="errorMessage">
                <p class="host-view__error" role="alert">{{ errorMessage }}</p>
                <UiButton variant="primary" :loading="joining" @click="join(false)">もう一度接続する</UiButton>
            </template>

            <p v-else class="host-view__hint">ホストとして接続しています…</p>
        </main>

        <UiDialog v-model="takeoverOpen" title="主ホストが接続中です" size="sm">
            <p>{{ takeoverMessage }}</p>
            <p>副ホストは、主ホストをそのままにして同じ画面と音を出します(別の部屋・別のスクリーン用)。</p>
            <p>主ホストを引き継ぐと、これまでのホスト端末はコマンドを受け取れなくなります。</p>
            <template #footer>
                <UiButton :disabled="joining" @click="takeoverOpen = false">キャンセル</UiButton>
                <UiButton :loading="joining" @click="takeOver">主ホストを引き継ぐ</UiButton>
                <UiButton variant="primary" :loading="joining" @click="joinAsMirror">副ホストとして参加する</UiButton>
            </template>
        </UiDialog>
    </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { container } from 'tsyringe';
import { UiButton, UiDialog, useConfirm } from '@octopus/ui-kit';
import { HostAgent, parseHubErrorCode, stripHubErrorCode, useConnectionState } from '@octopus/session-hub';
import { useAuthSession } from '../../../control/auth/auth-session';
import { prepareHostData } from '../../../control/session/prepare-host-data';
import ConnectionBanner from './components/connection-banner.vue';

const route = useRoute();
const router = useRouter();
const agent = container.resolve(HostAgent);
const state = useConnectionState(agent.connection);
const { currentMember } = useAuthSession();
const { confirm } = useConfirm();

const sessionId = computed(() => String(route.params.id ?? ''));
const joining = ref(false);
const errorMessage = ref('');
const takeoverOpen = ref(false);
const takeoverMessage = ref('');
const prepareState = ref<'idle' | 'running' | 'done' | 'failed'>('idle');
const prepareErrors = ref<string[]>([]);
const prepareText = computed(() => {
    if (prepareState.value === 'running') return 'ゲームのデータを取り込んでいます…(完了するまで本番画面を開かないでください)';
    if (prepareState.value === 'done') return 'ゲームのデータの準備ができました。';
    if (prepareState.value === 'failed') return `一部のデータを取り込めませんでした(${prepareErrors.value.join(' / ')})。管理画面で設定を同期してから再度開いてください。`;
    return '';
});

/** この端末で開く役割。`?mirror=1`、またはこのセッションの副ホストとして接続中なら副ホスト。 */
const role = ref<'host' | 'mirror'>(
    route.query.mirror === '1' || (agent.connection.state.role === 'mirror' && agent.connection.state.session?.id === sessionId.value) ? 'mirror' : 'host',
);
const isMirror = computed(() => role.value === 'mirror');

async function prepare() {
    prepareState.value = 'running';
    const result = await prepareHostData();
    prepareErrors.value = result.errors;
    prepareState.value = result.ok ? 'done' : 'failed';
}

const joined = computed(
    () => state.value.role === role.value && state.value.session?.id === sessionId.value && state.value.phase !== 'idle' && state.value.phase !== 'ended' && state.value.phase !== 'unauthorized' && state.value.phase !== 'replaced',
);

function deviceLabel(): string {
    const who = currentMember.value?.name ?? '管理者';
    return isMirror.value ? `${who}の副ホスト端末` : `${who}のホスト端末`;
}

async function join(takeover: boolean) {
    if (joining.value) return;
    joining.value = true;
    errorMessage.value = '';
    try {
        // 別のセッションのホストとして接続中なら、切り替える前に確認する。
        const current = state.value.session;
        if (agent.active && current && current.id !== sessionId.value) {
            const ok = await confirm({
                title: 'ホストの切り替え',
                message: `この端末は「${current.name}」のホストとして接続中です。このセッションに切り替えますか?`,
                confirmLabel: '切り替える',
            });
            if (!ok) {
                await router.replace(`/session/host/${current.id}`);
                return;
            }
            agent.connection.leave();
        } else if (isMirror.value && agent.active && agent.isPrimary && current) {
            // このタブが主ホストのまま副ホストになると、主ホストがいなくなる
            const ok = await confirm({
                title: '副ホストへの切り替え',
                message: 'この端末はこのセッションの主ホストです。副ホストに切り替えると、主ホストがいなくなります。切り替えますか?',
                confirmLabel: '切り替える',
            });
            if (!ok) {
                await showRole('host');
                return;
            }
        }
        await agent.connection.joinOperator({ sessionId: sessionId.value, role: role.value, label: deviceLabel(), takeover });
        takeoverOpen.value = false;
        await agent.publishSlice('session', { path: route.fullPath });
        void prepare();
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (parseHubErrorCode(message) === 'HOST_ALREADY_CONNECTED') {
            takeoverMessage.value = stripHubErrorCode(message);
            takeoverOpen.value = true;
        } else {
            takeoverOpen.value = false;
            errorMessage.value = stripHubErrorCode(message);
        }
    } finally {
        joining.value = false;
    }
}

/** 開く役割を切り替える。アドレスにも残し、リロードしても同じ役割で開く。 */
async function showRole(next: 'host' | 'mirror') {
    role.value = next;
    await router.replace({ path: route.path, query: next === 'mirror' ? { mirror: '1' } : {} });
}

async function takeOver() {
    await showRole('host');
    await join(true);
}

async function joinAsMirror() {
    takeoverOpen.value = false;
    await showRole('mirror');
    await join(false);
}

function leave() {
    agent.connection.leave();
    void router.push('/sessions');
}

onMounted(() => {
    // リロード後は、保存済みの入室情報から復帰済み(アプリ起動時に agent.restore)。同じセッションなら何もしない。
    if (joined.value) return;
    void join(false);
});
</script>

<style scoped>
.host-view {
    min-height: 100vh;
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
    background: var(--ui-bg, #23252b);
    color: var(--ui-text, #fff);
    box-sizing: border-box;
}

.host-view__header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    padding: 12px 4vw;
}

.host-view__tools { display: flex; gap: 8px; }

.host-view__main {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 16px;
    padding: 16px 4vw 32px;
    text-align: center;
}

.host-view__title { margin: 0; font-size: clamp(1.4rem, 5vmin, 3rem); }
.host-view__tag { margin-left: 8px; padding: 2px 10px; border-radius: 999px; background: #ffb300; color: #000; font-size: 0.5em; vertical-align: middle; }
.host-view__presence { margin: 0; font-size: clamp(1rem, 3vmin, 1.6rem); }
.host-view__count { margin: 0; display: flex; align-items: baseline; justify-content: center; gap: 1vw; }
.host-view__count-num { font-size: clamp(3rem, 12vmin, 8rem); font-weight: 900; font-variant-numeric: tabular-nums; line-height: 1; color: #ffd54a; }
.host-view__count-unit { font-size: clamp(1rem, 3vmin, 2rem); font-weight: 800; }
.host-view__guide { margin: 0; max-width: 40em; line-height: 1.8; font-size: clamp(1rem, 2.6vmin, 1.5rem); opacity: 0.85; }
.host-view__hint { margin: 0; opacity: 0.6; }
.host-view__mirror { margin: 0; padding: 6px 14px; border-radius: 8px; background: rgba(79, 195, 247, 0.18); color: #81d4fa; font-weight: 700; }
.host-view__error { color: #ff8a80; max-width: 40em; }
</style>
