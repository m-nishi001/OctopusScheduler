<template>
    <MainLayout>
        <Loader v-if="phase === 'idle' && !setupError" label="準備中..." />
        <div class="orchestrator container mx-auto p-6 jp-stage-host">

            <DrawResultDialog v-if="showPrizeWinningDialog && selectedPrize" title="景品当選" :prize="selectedPrize"
                :showPrizeName="showPrizeName" primaryLabel="次へ" />

            <HalfRemainingDialog v-if="showHalfRemainingDialog" :visible="showHalfRemainingDialog" />
            <EndDialog v-if="endReason" :reason="endReason" :eligible-members="eligibleMembers" @close="advance" />
            <p v-if="isDemoDraw" class="draw-badge" data-testid="demo-draw-badge">デモ抽選<template v-if="demoRound > 0"> {{ demoRound }}/{{ demoRoundTotal }}回目</template>(練習です。結果は記録・公開されません)</p>
            <p v-else-if="rehearsal" class="draw-badge" data-testid="rehearsal-badge">リハーサル（結果は保存されません）</p>
            <p v-if="notice" class="draw-notice" role="alert" data-testid="draw-notice">{{ notice }}</p>
            <p v-if="setupError" class="draw-setup-error" role="alert" data-testid="draw-setup-error">{{ setupError }}</p>
            <button v-if="pullFailed" type="button" class="draw-reload" data-testid="draw-reload" @click="reload">再取得</button>

            <div class="rich-layout">
                <section class="member-area-fullscreen jp-stage" v-if="phase === 'member'">
                    <div class="jp-rays" aria-hidden="true"></div>
                    <div class="member-stage-fullscreen">
                        <MemberDrawAnimation :key="memberAnimKey" ref="memberAnimRef" :members="members" :externalDialog="false"
                            :memberRes="currentMemberRes" />
                    </div>
                </section>

                <section v-if="phase === 'prize'" class="center-area jp-stage">
                    <div class="jp-rays" aria-hidden="true"></div>
                    <div class="roulette-panel">
                        <component :is="currentPrizeComponent" ref="animationRef" :prizes="prizes"
                            :preparedPrizes="preparedPrizes" :selectedPrize="selectedPrize"
                            :showResult="showPrizeWinningDialog" />
                    </div>
                </section>
            </div>

        </div>
        <teleport to="body">
            <KakuhenOverlay :visible="kakuhenOverlayVisible" />
        </teleport>
    </MainLayout>
</template>

<script lang="ts">
import MainLayout from '../common/main-layout.vue';
import Loader from '../common/loader.vue';
import MemberDrawAnimation from './member-draw/member-draw-animation.vue';
import DrawResultDialog from './prize-winning-dialog.vue';
import HalfRemainingDialog from './half-remaining-dialog.vue';
import EndDialog from './end-dialog.vue';
import SlotAnimation from './slot/slot-animation.vue';
import RouletteAnimation from './roulette/roulette-animation.vue';
import { useDrawOrchestrator } from './use-draw-orchestrator';
import KakuhenOverlay from './kakuhen-overlay.vue';
import '../../theme/jackpot-theme.css';

export default {
    name: 'DrawOrchestratorPage',
    components: { MainLayout, Loader, MemberDrawAnimation, RouletteAnimation, SlotAnimation, DrawResultDialog, HalfRemainingDialog, EndDialog, KakuhenOverlay },
    setup() {
        const s = useDrawOrchestrator();
        return { ...s } as any;
    }
};
</script>

<style scoped>
.draw-badge,
.draw-notice {
    position: fixed;
    left: 50%;
    transform: translateX(-50%);
    z-index: 120;
    margin: 0;
    padding: 4px 14px;
    border-radius: 999px;
    font-size: 0.85rem;
    pointer-events: none;
}

.draw-badge {
    top: 8px;
    background: rgba(0, 0, 0, 0.55);
    color: #fff;
}

.draw-notice {
    bottom: 16px;
    background: #b42318;
    color: #fff;
    font-size: 1rem;
    padding: 8px 18px;
}

.orchestrator {
    max-width: 1024px;
}

.draw-reload {
    display: block;
    margin: 12px auto 0;
    padding: 8px 24px;
    border-radius: 8px;
    background: #fff;
    color: #b42318;
    font-weight: bold;
}
.draw-setup-error {
    margin: 30vh auto 0;
    max-width: 32em;
    padding: 20px 28px;
    border-radius: 12px;
    background: #b42318;
    color: #fff;
    font-size: 1.25rem;
    text-align: center;
}

.btn-primary {
    background: linear-gradient(90deg, #6d28d9, #ec4899);
    color: white;
    padding: 8px 14px;
    border-radius: 6px;
}

/* Layout tweaks for draw screen */
.rich-layout .member-area-fullscreen {
    position: fixed;
    top: 0;
    left: 0;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    z-index: 50;
}

.member-stage-fullscreen {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
}

/* 賞品抽選(ルーレット/スロット)は画面全体を舞台にして、中央に置く */
.center-area {
    position: fixed;
    inset: 0;
    z-index: 50;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
}

.center-area>.roulette-panel,
.member-area-fullscreen>.member-stage-fullscreen {
    position: relative;
    z-index: 1;
}

.roulette-panel {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 480px;
}

.result-panel,
.guide-panel {
    min-height: 220px;
}

/* Modal styles already semi-handled by utility classes, add center stacking */
.fixed.inset-0.z-50 {
    display: flex;
    align-items: center;
    justify-content: center;
}

.kakuhen-overlay {
    position: absolute;
    top: 40%;
    left: 50%;
    transform: translate(-50%, -50%);
    z-index: 1000;
    font-size: 64px;
    color: #ffffff;
    background: rgba(0, 0, 0, 0.6);
    padding: 20px 40px;
    border-radius: 12px;
    border: 3px solid #ff6b6b;
    box-shadow: 0 0 30px rgba(255, 107, 107, 0.6);
}

.kakuhen-overlay-global {
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    z-index: 20000;
    /* above dialog which uses 10000 */
    font-size: 64px;
    color: #ffffff;
    background: rgba(0, 0, 0, 0.6);
    padding: 20px 40px;
    border-radius: 12px;
    border: 3px solid #ff6b6b;
    box-shadow: 0 0 30px rgba(255, 107, 107, 0.6);
}
</style>
