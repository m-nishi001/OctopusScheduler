<template>
    <div class="admin-section">
        <h2>デモ抽選画面設定</h2>
        <p class="section-hint">説明のあと、本抽選の前に、本番と同じルーレット/スロットで練習として回します。結果は記録も公開もしません(参加者のスマホにも出ません)。OFF にすると、説明から本抽選へそのまま進みます。</p>
        <div class="tab-content">
            <div class="screen-config">
                <div class="config-item">
                    <label class="check-row">
                        <input type="checkbox" data-testid="demo-enabled" :checked="localConfig.enabled"
                            @change="form.set('enabled', ($event.target as HTMLInputElement).checked)" />
                        デモ抽選をする
                    </label>
                </div>
                <div class="config-item">
                    <label class="field-label" for="demo-rounds">回す回数(1〜3回)</label>
                    <select id="demo-rounds" data-testid="demo-rounds" class="admin-input" :value="localConfig.rounds"
                        :disabled="!localConfig.enabled" @change="form.set('rounds', Number(($event.target as HTMLSelectElement).value))">
                        <option v-for="n in ROUNDS" :key="n" :value="n">{{ n }}回</option>
                    </select>
                </div>
                <div class="config-item">
                    <MediaPicker label="BGM(デモ抽選を始めるまで流す)" kind="audio" :model-value="localConfig.bgm"
                        @update:model-value="form.set('bgm', $event)" :options="draft.optionsOf('audio')"
                        :preview-url="draft.urlOf(localConfig.bgm)" @pick="draft.pick" />
                </div>
            </div>
            <ScreenSaveBar :saving="saving" :failure="failure" :progress="progress" :status="saveStatus" @save="save"
                @reload="reloadLatest" />

            <UnsavedChangesDialog :visible="showUnsavedDialog" @discard="discardAndLeave" @cancel="cancelLeave" />
        </div>
    </div>
</template>

<script setup lang="ts">
import MediaPicker from '@ui/components/media-picker.vue';
import { DEFAULT_DEMO_DRAW, MAX_DEMO_ROUNDS, MIN_DEMO_ROUNDS, parseDemoDrawSettings, type DemoDrawSettings } from '@model/screen-config/demo-draw-setting';
import UnsavedChangesDialog from './unsaved-changes-dialog.vue';
import ScreenSaveBar from './screen-save-bar.vue';
import { useScreenSettingForm } from './use-screen-setting-form';

const ROUNDS = Array.from({ length: MAX_DEMO_ROUNDS - MIN_DEMO_ROUNDS + 1 }, (_, i) => MIN_DEMO_ROUNDS + i);

const { form, media: draft, saving, failure, progress, saveStatus, save, reloadLatest, showUnsavedDialog, discardAndLeave, cancelLeave } =
    useScreenSettingForm<DemoDrawSettings>({
        screenName: 'demo',
        settingName: 'demo-screen-settings',
        empty: { ...DEFAULT_DEMO_DRAW },
        decode: parseDemoDrawSettings,
        encode: (cfg) => ({ enabled: cfg.enabled, rounds: cfg.rounds, bgm: cfg.bgm }),
        mediaNames: (cfg) => [cfg.bgm],
    });
const localConfig = form.view;
</script>

<style scoped>
.section-hint {
    color: var(--ui-text-muted, #cfd6dd);
    font-size: var(--ui-font-sm, 0.875rem);
    margin: 0 0 12px;
}

.admin-section {
    margin-bottom: 32px;
}

.tab-content {
    padding: 8px 0;
}

.screen-config {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 22rem), 1fr));
    column-gap: 24px;
    margin-bottom: 12px;
}

.config-item {
    margin-bottom: 24px;
    min-width: 0;
}

.check-row,
.field-label {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
    font-weight: bold;
    color: var(--ui-text, #fff);
}

.admin-input {
    padding: 10px 16px;
    border-radius: 8px;
    border: none;
    background: var(--ui-surface, #2b3036);
    color: var(--ui-text, #fff);
    font-size: var(--ui-font-md, 1rem);
    width: 100%;
    box-sizing: border-box;
    max-width: 100%;
}
</style>
