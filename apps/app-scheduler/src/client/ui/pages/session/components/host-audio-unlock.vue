<template>
    <p v-if="visible" class="host-audio-unlock" role="status" data-testid="host-audio-hint">
        音を出すには、この画面を一度クリックしてください。
    </p>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { container } from 'tsyringe';
import { HostAgent, useConnectionState } from '@octopus/session-hub';
import type { SoundSystem } from '@octopus/client-common/audio/sound-system';
import { SoundSystemToken } from '../../../../control/media/audio';

/**
 * 音の自動再生の制限の解除。アプリの最上位に置くので、ホスト・副ホストはどの画面を直接開いても・リロードで復帰しても使える。
 * 管理端末の指示で鳴らす音は利用者の操作なしの再生になるので、制限が残っている(suspended)間は、画面のどこかの
 * クリックやキー操作で解除する。案内を出すのはホストとして接続している間だけで、解除できたらすぐ消す。
 */
const sound = container.isRegistered(SoundSystemToken) ? container.resolve<SoundSystem>(SoundSystemToken) : null;
const agent = container.isRegistered(HostAgent) ? container.resolve(HostAgent) : null;
const connection = agent ? useConnectionState(agent.connection) : null;

const audioState = ref(sound?.audioState ?? 'running');
const refresh = () => {
    if (sound) audioState.value = sound.audioState;
};
const visible = computed(() => audioState.value === 'suspended' && !!connection?.value && !!agent?.active);

function unlock() {
    if (!sound || sound.audioState === 'running') return;
    void sound.unlock().then(refresh);
}

// 画面側が操作を止めても(副ホスト)届くように、捕捉の段階で受ける
const GESTURES = ['pointerdown', 'keydown'] as const;
const stopWatching = sound?.onAudioStateChange(refresh);
onMounted(() => GESTURES.forEach((type) => window.addEventListener(type, unlock, true)));
onUnmounted(() => {
    GESTURES.forEach((type) => window.removeEventListener(type, unlock, true));
    stopWatching?.();
});
</script>

<style scoped>
.host-audio-unlock {
    position: fixed;
    left: 50%;
    bottom: 16px;
    transform: translateX(-50%);
    z-index: 30000;
    margin: 0;
    padding: 8px 16px;
    border-radius: 8px;
    background: rgba(0, 0, 0, 0.82);
    color: #ffd54f;
    pointer-events: none;
    white-space: nowrap;
}
</style>
