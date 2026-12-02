<template>
    <div class="admin-section">
        <h2>本抽選画面設定</h2>
        <div class="tab-content">
            <div class="screen-config">


                <div class="config-item">
                    <label>メンバー抽選のBGM(3つまで):</label>
                    <div v-for="(bgm, index) in localConfig.memberLotteryBgms" :key="index" class="bgm-item">
                        <MediaPicker :label="`BGM${index + 1}`" kind="audio" :model-value="bgm"
                            @update:model-value="setBgm('memberLotteryBgms', index, $event)"
                            :options="draft.optionsOf('audio')" :preview-url="draft.urlOf(bgm)"
                            @pick="draft.pick" />
                        <button @click="removeBgm('memberLotteryBgms', index)" class="remove-btn">削除</button>
                    </div>
                    <button v-if="localConfig.memberLotteryBgms.length < MAX_LOTTERY_BGMS" @click="addBgm('memberLotteryBgms')" class="add-btn">BGM追加</button>
                    <div class="hint">抽選のたびに、設定した中から1曲をランダムに選んで1回流し、停止が始まるとフェードアウトします。未設定なら無音です。</div>
                </div>

                <div class="config-item">
                    <label>メンバー抽選が止まるまでの時間(秒)</label>
                    <input type="number" v-model.number="memberStopSec" class="admin-input"
                        :min="MIN_STOP_SEC" :max="MAX_STOP_SEC" step="0.5" data-testid="member-stop-sec" />
                    <div class="hint">
                        停止ボタンを押してから、当選者が止まるまでの長さ。{{ MIN_STOP_SEC }}〜{{ MAX_STOP_SEC }}秒(0.5秒刻み)、初期値は{{ DEFAULT_MEMBER_STOP_SEC }}秒です。
                    </div>
                </div>

                <div class="config-item">
                    <label>メンバー結果のBGM(3つまで):</label>
                    <div v-for="(bgm, index) in localConfig.memberResultBgms" :key="index" class="bgm-item">
                        <MediaPicker :label="`BGM${index + 1}`" kind="audio" :model-value="bgm"
                            @update:model-value="setBgm('memberResultBgms', index, $event)"
                            :options="draft.optionsOf('audio')" :preview-url="draft.urlOf(bgm)"
                            @pick="draft.pick" />
                        <button @click="removeBgm('memberResultBgms', index)" class="remove-btn">削除</button>
                    </div>
                    <button v-if="localConfig.memberResultBgms.length < MAX_LOTTERY_BGMS" @click="addBgm('memberResultBgms')" class="add-btn" data-testid="add-member-result-bgm">BGM追加</button>
                    <div class="hint">当選者を発表するダイアログが開くたびに、設定した中から1曲をランダムに選んで1回流し、閉じると止めます。未設定なら無音です。</div>
                </div>

                <div class="config-item">
                    <label>景品抽選のBGM(3つまで):</label>
                    <div v-for="(bgm, index) in localConfig.prizeLotteryBgms" :key="index" class="bgm-item">
                        <MediaPicker :label="`BGM${index + 1}`" kind="audio" :model-value="bgm"
                            @update:model-value="setBgm('prizeLotteryBgms', index, $event)"
                            :options="draft.optionsOf('audio')" :preview-url="draft.urlOf(bgm)"
                            @pick="draft.pick" />
                        <button @click="removeBgm('prizeLotteryBgms', index)" class="remove-btn">削除</button>
                    </div>
                    <button v-if="localConfig.prizeLotteryBgms.length < MAX_LOTTERY_BGMS" @click="addBgm('prizeLotteryBgms')" class="add-btn" data-testid="add-prize-bgm">BGM追加</button>
                    <div class="hint">抽選のたびに、設定した中から1曲をランダムに選んで1回流し、停止が始まるとすぐ止めます。未設定なら無音です。</div>
                </div>

                <div class="config-item">
                    <label>景品抽選が止まるまでの時間(秒)</label>
                    <input type="number" v-model.number="prizeStopSec" class="admin-input"
                        :min="MIN_STOP_SEC" :max="MAX_STOP_SEC" step="0.5" data-testid="prize-stop-sec" />
                    <div class="hint">
                        停止ボタンを押してから、最後の景品が止まるまでの長さ。スロット・ルーレット共通。確変の演出は変わりません。
                        {{ MIN_STOP_SEC }}〜{{ MAX_STOP_SEC }}秒(0.5秒刻み)、初期値は{{ DEFAULT_PRIZE_STOP_SEC }}秒です。
                    </div>
                </div>

                <div class="config-item">
                    <label class="kakuhen-check">
                        <input type="checkbox" v-model="participantStop" data-testid="participant-stop-checkbox" />
                        <span>参加者が景品ルーレットを止めることができる</span>
                    </label>
                    <div class="hint">
                        外すと、当選した参加者のスマホに停止ボタンが出ません。会場の端末の Enter キー(物理ボタン)や管理者コンソールの「止める」では止められます。
                    </div>
                </div>

                <div class="config-item">
                    <label class="kakuhen-check">
                        <input type="checkbox" v-model="showPrizeName" data-testid="show-prize-name-checkbox" />
                        <span>当選発表で景品名を表示する</span>
                    </label>
                    <div class="hint">
                        外すと、景品の当選発表で景品名を出さず、その分の場所も当選画像に使います。画像が無い景品は「景品当選」の見出しだけになります。
                    </div>
                </div>

                <div class="config-item">
                    <label>確変の決め方</label>
                    <select v-model="kakuhenMode" class="admin-input" data-testid="kakuhen-mode">
                        <option value="auto">おまかせ（確変対応ありの景品の数だけ、ランダムな回で発生）</option>
                        <option value="none">なし（確変を起こさない。確変対応ありの景品も通常の演出で当たる）</option>
                        <option value="fixed">回を指定</option>
                    </select>
                    <div class="hint">確変は、ダミー当選→本当の当選、と2段で見せる特別な回です。その回をどう決めるかを選びます。</div>
                </div>

                <div v-if="localConfig.kakuhenMode === 'fixed'" class="config-item">
                    <label>確変の回</label>
                    <input type="text" v-model="kakuhenTimingsText" class="admin-input" placeholder="例: 3, 7"
                        data-testid="kakuhen-timings" />
                    <div class="hint">
                        「何回目の抽選か」をカンマ区切りで入力します（例: 3, 7）。空欄なら確変は起きません。
                        確変の回には確変対応ありの景品だけが当たるので、回数は確変対応ありの景品の数に合わせてください。
                        この設定は、本番の抽選を始めるときに一度だけ確定します。抽選が始まったあとに変えても、結果をリセットするまでは反映されません。
                    </div>
                </div>


                <div class="config-item kakuhen-summary" data-testid="kakuhen-summary">
                    <div class="hint">確変対応ありの景品: {{ kakuhenPrizeCount }}件
                        <template v-if="localConfig.kakuhenMode === 'auto'">（おまかせでは、確変は{{ kakuhenPrizeCount }}回になります）</template>
                    </div>
                    <div v-if="kakuhenWarning" class="warning" role="alert" data-testid="kakuhen-warning">
                        {{ kakuhenWarning }}
                    </div>
                </div>

                <!-- Per-prize animation settings removed (handled per-prize elsewhere) -->


                <!-- animation preview removed -->
            </div>
            <ScreenSaveBar :saving="saving" :failure="failure" :progress="progress" :status="saveStatus" @save="save"
                @reload="reloadLatest">
                <UiButton @click="openTestDialog">テスト</UiButton>
            </ScreenSaveBar>

            <UiBusyOverlay :visible="loading" :title="loadingStatus || 'データを読み込み中...'" message="アセットを読み込んでいます。しばらくお待ちください。" />

            <SimulationDialog :visible="testDialogVisible" @close="closeTestDialog" />

            <UnsavedChangesDialog :visible="showUnsavedDialog" @discard="discardAndLeave" @cancel="cancelLeave" />
        </div>
    </div>
</template>

<script setup lang="ts">
import { UiBusyOverlay, UiButton } from '@octopus/ui-kit';
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import { eventBus } from '@octopus/client-common/events/event-bus';
import { container } from 'tsyringe';
import MediaPicker from '@ui/components/media-picker.vue';
import SimulationDialog from './simulation-dialog.vue';
import UnsavedChangesDialog from '../unsaved-changes-dialog.vue';
import ScreenSaveBar from '../screen-save-bar.vue';
import { useScreenSettingForm } from '../use-screen-setting-form';
import { kakuhenCountWarning, parseKakuhenPlan, parseTimingsText } from '@model/draw/kakuhen-plan';
import { JackpotRepository } from '@model/jackpot-repository';
import { countKakuhenPrizes } from '@model/prize/prize-kakuhen';
import type { KakuhenMode } from '@model/draw/kakuhen-plan';
import { parseParticipantStop, DEFAULT_PARTICIPANT_STOP } from '@model/draw/participant-stop';
import { parseShowPrizeName, DEFAULT_SHOW_PRIZE_NAME } from '@model/draw/show-prize-name';
import { clampMemberStopSec, clampPrizeStopSec, parseMemberStopSec, parsePrizeStopSec, DEFAULT_MEMBER_STOP_SEC, DEFAULT_PRIZE_STOP_SEC, MIN_STOP_SEC, MAX_STOP_SEC } from '@model/draw/stop-sec';

/** 抽選BGMに設定できる曲数。 */
const MAX_LOTTERY_BGMS = 3;

const loading = ref(false);
const loadingStatus = ref('');

const testDialogVisible = ref(false);

const openTestDialog = () => {
    testDialogVisible.value = true;
};

const closeTestDialog = () => {
    testDialogVisible.value = false;
};

/** 読み込んだ値(読み込み・取り込みで更新)に、利用者が触った項目だけを重ねて持つ。入力欄は読み込み前から操作できる。 */
interface DrawConfigForm {
    memberLotteryBgms: string[];
    memberResultBgms: string[];
    prizeLotteryBgms: string[];
    kakuhenMode: KakuhenMode;
    memberStopSec: number | string;
    prizeStopSec: number | string;
    participantStop: boolean;
    showPrizeName: boolean;
    /** 確変にする回の入力欄の文字（カンマ区切り）。保存時に回の一覧にする。 */
    kakuhenTimingsText: string;
}

const decodeConfig = (cfg: any): DrawConfigForm => {
    const plan = parseKakuhenPlan(cfg);
    return {
        memberLotteryBgms: cfg?.memberLotteryBgms || [],
        memberResultBgms: cfg?.memberResultBgms || [],
        prizeLotteryBgms: cfg?.prizeLotteryBgms || [],
        kakuhenMode: plan.mode,
        memberStopSec: parseMemberStopSec(cfg),
        prizeStopSec: parsePrizeStopSec(cfg),
        participantStop: parseParticipantStop(cfg),
        showPrizeName: parseShowPrizeName(cfg),
        kakuhenTimingsText: plan.fixedTimings.join(', '),
    };
};

const { form, media: draft, saving, failure, progress, saveStatus, save, reloadLatest, showUnsavedDialog, discardAndLeave, cancelLeave } =
    useScreenSettingForm<DrawConfigForm>({
        screenName: 'main',
        settingName: 'main-screen-settings',
        empty: {
            memberLotteryBgms: [],
            memberResultBgms: [],
            prizeLotteryBgms: [],
            kakuhenMode: 'auto',
            memberStopSec: DEFAULT_MEMBER_STOP_SEC,
            prizeStopSec: DEFAULT_PRIZE_STOP_SEC,
            participantStop: DEFAULT_PARTICIPANT_STOP,
            showPrizeName: DEFAULT_SHOW_PRIZE_NAME,
            kakuhenTimingsText: '',
        },
        decode: decodeConfig,
        encode: ({ kakuhenTimingsText, ...cfg }) => ({ ...cfg, kakuhenFixedTimings: parseTimingsText(kakuhenTimingsText) }),
        normalize: (cfg) => ({
            ...cfg,
            memberStopSec: clampMemberStopSec(cfg.memberStopSec),
            prizeStopSec: clampPrizeStopSec(cfg.prizeStopSec),
            kakuhenTimingsText: parseTimingsText(cfg.kakuhenTimingsText).join(', '),
        }),
        mediaNames: (cfg) => [...cfg.memberLotteryBgms, ...cfg.memberResultBgms, ...cfg.prizeLotteryBgms],
    });
const localConfig = form.view;

const memberStopSec = computed({ get: () => localConfig.value.memberStopSec, set: (v) => form.set('memberStopSec', v) });
const prizeStopSec = computed({ get: () => localConfig.value.prizeStopSec, set: (v) => form.set('prizeStopSec', v) });
const participantStop = computed({ get: () => localConfig.value.participantStop, set: (v) => form.set('participantStop', v) });
const showPrizeName = computed({ get: () => localConfig.value.showPrizeName, set: (v) => form.set('showPrizeName', v) });
const kakuhenMode = computed({ get: () => localConfig.value.kakuhenMode, set: (v) => form.set('kakuhenMode', v) });
const kakuhenTimingsText = computed({ get: () => localConfig.value.kakuhenTimingsText, set: (v) => form.set('kakuhenTimingsText', v) });

/** 確変対応ありの景品の数。確変の回数はこれに合わせる。 */
const kakuhenPrizeCount = ref(0);
const loadKakuhenPrizeCount = async () => {
    try {
        kakuhenPrizeCount.value = countKakuhenPrizes(await container.resolve(JackpotRepository).getPrizes());
    } catch (error) {
        console.error('Failed to load prizes:', error);
    }
};
/** 回を指定したとき、その回数が確変対応ありの景品の数と違えば警告する(保存はできる)。 */
const kakuhenWarning = computed(() =>
    localConfig.value.kakuhenMode === 'fixed'
        ? kakuhenCountWarning(parseTimingsText(localConfig.value.kakuhenTimingsText).length, kakuhenPrizeCount.value)
        : null);

// 景品が変わったら、確変対応ありの数を数え直す
const reloadPrizeCount = () => { void loadKakuhenPrizeCount(); };

onMounted(() => {
    eventBus.on('records:changed', reloadPrizeCount);
    void loadKakuhenPrizeCount();
});

onBeforeUnmount(() => {
    eventBus.off('records:changed', reloadPrizeCount);
});

type BgmListKey = 'memberLotteryBgms' | 'memberResultBgms' | 'prizeLotteryBgms';

const addBgm = (key: BgmListKey) => {
    form.edit(key, (list) => { list.push(""); });
};

const setBgm = (key: BgmListKey, index: number, name: string) => {
    form.edit(key, (list) => { list[index] = name; });
};

const removeBgm = (key: BgmListKey, index: number) => {
    form.edit(key, (list) => { list.splice(index, 1); });
};

// Per-prize music/animation helpers removed

// previewAnimation and closePreview removed
</script>

<style scoped>
.kakuhen-check {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-weight: 600;
    cursor: pointer;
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
    margin-bottom: 12px;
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
}

.admin-input:focus {
    outline: 2px solid #4f8cff;
}

.asset-mode {
    display: flex;
    gap: 16px;
    margin-bottom: 16px;
}

.asset-mode label {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--ui-text, #fff);
}

.admin-input {
    box-sizing: border-box;
    max-width: 100%;
    overflow-wrap: anywhere;
}

.asset-mode {
    flex-wrap: wrap;
}

.config-item {
    min-width: 0;
}

.bgm-item {
    display: flex;
    gap: 8px;
    align-items: center;
    margin-bottom: 8px;
}

.remove-btn,
.add-btn {
    padding: 6px 12px;
    background: #4f8cff;
    color: var(--ui-text, #fff);
    border: none;
    border-radius: 4px;
    cursor: pointer;
}

.remove-btn:hover,
.add-btn:hover {
    background: #3a7bd5;
}

.prize-music-item,
.prize-animation-item {
    margin-bottom: 16px;
    padding: 12px;
    background: #1a1a1a;
    border-radius: 8px;
}

.prize-name {
    font-weight: bold;
    margin-bottom: 8px;
    color: var(--ui-text, #fff);
}

.music-selects,
.animation-selects {
    display: flex;
    gap: 16px;
}

.animation-selects>div {
    flex: 1;
}

.preview-btn {
    padding: 6px 12px;
    background: #28a745;
    color: var(--ui-text, #fff);
    border: none;
    border-radius: 4px;
    cursor: pointer;
    margin-left: 8px;
}

.preview-btn:hover {
    background: #218838;
}

.animation-preview {
    margin-top: 24px;
    padding: 16px;
    background: #1a1a1a;
    border-radius: 8px;
    text-align: center;
}

.animation-preview h4 {
    color: var(--ui-text, #fff);
    margin-bottom: 16px;
}

.close-btn {
    margin-top: 16px;
    padding: 8px 16px;
    background: #dc3545;
    color: var(--ui-text, #fff);
    border: none;
    border-radius: 4px;
    cursor: pointer;
}

.close-btn:hover {
    background: #c82333;
}

.warning {
    margin-top: 6px;
    padding: 8px 12px;
    border-radius: 8px;
    border: 1px solid #e0a800;
    background: rgba(224, 168, 0, 0.15);
    color: var(--ui-text, #fff);
    font-size: var(--ui-font-sm, 0.875rem);
}

.hint {
    font-size: var(--ui-font-xs, 0.75rem);
    color: var(--ui-text-muted, #cfd6dd);
    margin-top: 4px;
}
</style>