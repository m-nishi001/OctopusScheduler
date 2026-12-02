<template>
    <div class="admin-section">
        <h2>{{ title }}</h2>
        <div class="tab-content">
            <div class="screen-config">
                <div v-for="field in fields" :key="field.key" class="config-item">
                    <MediaPicker :label="field.label" kind="audio" 
                        :model-value="localConfig[field.key]" @update:model-value="form.set(field.key, $event)"
                        :options="draft.optionsOf('audio')" :preview-url="draft.urlOf(localConfig[field.key])"
                        @pick="draft.pick" />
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
import UnsavedChangesDialog from './unsaved-changes-dialog.vue';
import ScreenSaveBar from './screen-save-bar.vue';
import { useScreenSettingForm } from './use-screen-setting-form';

/**
 * demo/result画面設定が持っていた「BGM + N個のSEをプルダウンで選ぶだけ」の
 * 共通パターンを1つに集約したもの。fieldsで画面ごとのフィールド一覧
 * (キー名とラベル)を渡す。
 */
const props = defineProps<{
    screenName: string;
    settingName: string;
    title: string;
    fields: { key: string; label: string }[];
}>();

/** フィールドの値を並べたもの。保存してある値に無いフィールドは空。 */
const pick = (source: any): Record<string, string> =>
    Object.fromEntries(props.fields.map((field) => [field.key, source?.[field.key] || '']));

const { form, media: draft, saving, failure, progress, saveStatus, save, reloadLatest, showUnsavedDialog, discardAndLeave, cancelLeave } =
    useScreenSettingForm<Record<string, string>>({
        screenName: props.screenName,
        settingName: props.settingName,
        empty: pick(null),
        decode: pick,
        encode: pick,
        mediaNames: (cfg) => Object.values(cfg),
    });
const localConfig = form.view;
</script>

<style scoped>
.admin-section {
    margin-bottom: 32px;
}

.tab-content {
    padding: 8px 0;
    background: transparent;
    border-radius: 0;
}

.screen-config {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 22rem), 1fr));
    column-gap: 24px;
    margin-bottom: 12px;
}

.screen-config h3 {
    margin-bottom: 16px;
    color: var(--ui-text, #fff);
}

.config-item {
    margin-bottom: 24px;
    min-width: 0;
}

.config-item label {
    display: block;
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
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
    margin-bottom: 8px;
    width: 100%;
    box-sizing: border-box;
    max-width: 100%;
    overflow-wrap: anywhere;
}

.admin-input:focus {
    outline: 2px solid #4f8cff;
}
</style>
