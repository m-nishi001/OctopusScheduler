<template>
    <section class="volume" data-testid="volume-panel">
        <div class="volume__row">
            <label class="volume__slider">
                <span class="volume__name">音量(全体)</span>
                <input type="range" min="0" max="100" step="1" :value="shown.master" :disabled="!canSend" data-testid="volume-master"
                    @input="onInput('master', $event)" @change="onChange('master', $event)" />
                <span class="volume__value">{{ shown.master }}%</span>
            </label>
            <UiButton size="sm" :variant="shown.muted ? 'danger' : undefined" :disabled="!canSend" :aria-pressed="shown.muted"
                data-testid="volume-mute" @click="toggleMute">
                {{ shown.muted ? 'ミュート中(解除)' : 'ミュート' }}
            </UiButton>
        </div>
        <details class="volume__detail" data-testid="volume-detail">
            <summary>種類ごとの音量</summary>
            <label v-for="c in CHANNELS" :key="c.key" class="volume__slider">
                <span class="volume__name">{{ c.label }}</span>
                <input type="range" min="0" max="100" step="1" :value="shown[c.key]" :disabled="!canSend" :data-testid="`volume-${c.key}`"
                    @input="onInput(c.key, $event)" @change="onChange(c.key, $event)" />
                <span class="volume__value">{{ shown[c.key] }}%</span>
            </label>
        </details>
    </section>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { UiButton, toast } from '@octopus/ui-kit';
import { readAudioVolumes } from '@octopus/session-hub';
import type { AudioVolumes, SessionConnection, VolumeKey } from '@octopus/session-hub';
import { MEDIA_NS } from '../../../../model/media/media-command';
import { createVolumeSender } from '../../../../control/media/volume-sender';

const props = defineProps<{ connection: SessionConnection; canSend: boolean; roomData?: Record<string, unknown> }>();

const CHANNELS: ReadonlyArray<{ key: VolumeKey; label: string }> = [
    { key: 'venue', label: '場内BGM' },
    { key: 'screen', label: 'ゲーム画面BGM' },
    { key: 'effect', label: '効果音' },
    { key: 'video', label: '動画' },
];

const published = computed(() => readAudioVolumes(props.roomData));
// この端末で変えて、まだホストの公開に反映されていない値(操作中につまみが戻らないようにする)
const draft = ref<Partial<AudioVolumes>>({});
const shown = computed<AudioVolumes>(() => ({ ...published.value, ...draft.value }));

// ホストの公開が変わったら、追いついた項目の手元の値を捨てる
watch(
    () => JSON.stringify(published.value),
    () => {
        draft.value = Object.fromEntries(
            Object.entries(draft.value).filter(([key, value]) => published.value[key as keyof AudioVolumes] !== value),
        );
    },
);

const sender = createVolumeSender(
    (patch) => props.connection.issue(MEDIA_NS, 'volume', patch),
    (error) => {
        draft.value = {};
        console.warn('音量を送れませんでした', error);
        toast.error('音量を送れませんでした。通信状況を確認してください');
    },
);
onUnmounted(() => sender.dispose());

const levelOf = (event: Event) => Number((event.target as HTMLInputElement).value);
function onInput(key: VolumeKey, event: Event) {
    const patch = { [key]: levelOf(event) } as Partial<AudioVolumes>;
    draft.value = { ...draft.value, ...patch };
    sender.change(patch);
}
function onChange(key: VolumeKey, event: Event) {
    const patch = { [key]: levelOf(event) } as Partial<AudioVolumes>;
    draft.value = { ...draft.value, ...patch };
    sender.commit(patch);
}
function toggleMute() {
    const patch = { muted: !shown.value.muted };
    draft.value = { ...draft.value, ...patch };
    sender.commit(patch);
}
</script>

<style scoped>
.volume { background: var(--ui-surface, #2b3036); border-radius: 12px; padding: 10px 16px; display: flex; flex-direction: column; gap: 6px; }
.volume__row { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; }
.volume__slider { flex: 1 1 14em; display: flex; align-items: center; gap: 10px; min-width: 0; min-height: 40px; }
.volume__slider input { flex: 1; min-width: 0; }
.volume__name { flex: 0 0 8em; font-size: 0.85rem; }
.volume__value { flex: 0 0 3.2em; text-align: right; font-variant-numeric: tabular-nums; font-size: 0.85rem; }
.volume__detail summary { cursor: pointer; opacity: 0.8; padding: 4px 0; font-size: 0.85rem; }
</style>
