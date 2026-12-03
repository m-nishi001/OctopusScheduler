<template>
    <div class="member-draw">
        <div class="viewport" ref="viewport">
            <div class="track" ref="track">
                <div v-for="(m, idx) in displayMembers" :key="m.id + '-' + idx"
                    :class="['member-item', { active: idx === (activeIndex ?? -999), left1: idx === ((activeIndex ?? -999) - 1), right1: idx === ((activeIndex ?? -999) + 1) }]">
                    <img :src="memberImageMap.get(m.photo) || defaultAvatar" alt="member" :style="{
                        transform: `scale(${scales[idx] ?? 1})`,
                        transition: isAnimating ? 'none' : 'transform 220ms ease, filter 220ms ease',
                        willChange: 'transform'
                    }" />
                </div>
            </div>
        </div>
        <div class="start-button-container" ref="startButtonContainer">
            <button class="start-button" :class="{ waiting: !isAnimating, animating: isAnimating }"
                :disabled="isAnimating" type="button" @click.prevent.stop="() => { }">{{ isAnimating ? 'STOP！' :
                    'START！'
                }} </button>
        </div>
        <MemberWinnerDialog :visible="showWinnerDialog" :title="winnerTitle" :image-url="winnerImageUrl"
            @shown="onWinnerDialogShown" @closed="onWinnerDialogClosed" />
    </div>
</template>

<script lang="ts">
import { pickStopTarget } from './stop-target';
import { buildReelLap, reelScale, repeatReel, restIndex, sampleReelMembers, startButtonCenterY } from './member-reel';
import { eligibleOnly } from '@model/member/eligibility';
import { ref, onMounted, onUnmounted, watch, computed, nextTick } from 'vue';
import gsap from 'gsap';
import { container } from 'tsyringe';
import '../../../theme/jackpot-theme.css';
import type { MemberDto } from '@control/member/dto/member-dto';
import { MemberPhotoCache } from '@octopus/accounts';
import type { DrawMemberResponse } from '@control/draw/dto/draw-member-response';
import MemberWinnerDialog from './member-winner-dialog.vue';
import { shouldHoldLotteryBgm, useLotteryBgm } from '../use-lottery-bgm';
import { ScreenSettingsService } from '@control/screen-config/screen-settings-service';
import { buildMemberStopSteps, pickMemberStopPattern, requiredLeadPx, scaleStopSteps } from './member-stop-patterns';

// Public ref interface for parent components that call methods on this component
export type MemberAnimRef = {
    startDraw: (winnerId?: string | null) => void;
    start: (speed?: number) => void;
    stopAt: (id: string | null, sec?: number) => Promise<string | null>;
    stopDraw: (sec?: number) => Promise<string | null>;
};

export default {
    name: 'MemberDrawAnimation',
    components: { MemberWinnerDialog },
    props: {
        members: { type: Array as () => MemberDto[], default: () => [] },
        visibleCount: { type: Number, default: 10 },
        autoStart: { type: Boolean, default: false },
        // if true, the parent component is responsible for showing the winner dialog
        externalDialog: { type: Boolean, required: false, default: false },
        memberRes: { type: Object as () => DrawMemberResponse | null, default: null },
    },
    setup(props: any, { emit }: any) {
        const viewport = ref<HTMLDivElement | null>(null);
        const track = ref<HTMLDivElement | null>(null);
        const startButtonContainer = ref<HTMLDivElement | null>(null);
        const tweenRef: { tween: gsap.core.Tween | null } = { tween: null };
        const memberImageMap = container.resolve(MemberPhotoCache);
        // inline SVG placeholder (dark rounded avatar) as fallback so images render even when asset loading fails
        const defaultAvatar = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="100%" height="100%" fill="%23111111"/><circle cx="60" cy="44" r="30" fill="%23888"/><rect x="20" y="86" width="80" height="12" rx="6" fill="%23888"/></svg>';

        // メンバー抽選中のBGM再生はアニメーション本体と独立した関心事のため
        // composableに分離している。
        const memberBgm = useLotteryBgm('memberLotteryBgms');
        // 結果ダイアログを開いている間だけ流すBGM(開いたら再生、閉じたらすぐ止める)
        const resultBgm = useLotteryBgm('memberResultBgms');

        /** メンバー結果BGMが空か(設定を読めないときは、今までどおり停止開始でフェードアウトする)。 */
        const resultBgmEmpty = async (): Promise<boolean> => {
            try {
                const cfg = await container.resolve(ScreenSettingsService).fetchScreenSetting('main', 'main-screen-settings');
                return shouldHoldLotteryBgm(cfg?.memberResultBgms);
            } catch {
                return false;
            }
        };

        const displayMembers = ref<MemberDto[]>([]);

        /** いま並べている列の当選者(未定で並べたなら null)。 */
        let lineupWinnerId: string | null = null;

        // 列を作る。顔ぶれは抽選で決まった当選者とダミー(並びはランダム)。ダミーが無ければ、対象の人からランダムに選ぶ。
        // includeWinner=false(待機中)は、窓に当選者が映ってネタバレにならないよう、当選者を列から外す。回転を始めるとき true で組み直す。
        const buildDisplay = (winnerId: string | null = props.memberRes?.winnerId ?? null, includeWinner = true) => {
            const visible = Math.max(props.visibleCount ?? 1, 1);
            const all: MemberDto[] = props.members.slice();
            const planned: DrawMemberResponse | null = props.memberRes;
            const winner = winnerId ? all.find((m) => m.id === winnerId) ?? null : null;
            const byId = new Map(eligibleOnly(all).map((m) => [m.id, m]));
            const dummies = winner && planned?.winnerId === winner.id
                ? planned.dummyIds.map((id) => byId.get(id)).filter((m): m is MemberDto => !!m && m.id !== winner.id)
                : [];
            const shown = includeWinner ? winner : null;
            let others: MemberDto[];
            if (dummies.length) {
                // 待機中は当選者の枠が無い分、ダミーを繰り返して表示数まで埋める(空の枠を見せない)
                others = includeWinner ? dummies : Array.from({ length: Math.max(visible, dummies.length) }, (_, i) => dummies[i % dummies.length]);
            } else {
                others = sampleReelMembers([...byId.values()].filter((m) => m.id !== winner?.id), shown ? visible - 1 : visible, Math.random);
            }
            lineupWinnerId = shown?.id ?? null;
            displayMembers.value = repeatReel(buildReelLap(others, shown, visible, Math.random));
        };

        // Ensure the planned winner (if provided) is included in the visible display list.
        // Called from startDraw so stopAt can locate the planned winner among duplicated items.
        // 待機中の列は当選者を含まないので、回転の直前に当選者を含めて組み直す(組み直しの前後で位置を揃える)。
        const ensureWinnerInDisplay = async (winnerId: string | null) => {
            if (displayMembers.value.length === 0 || (winnerId && lineupWinnerId !== winnerId)) {
                try {
                    alignTrackToNearestChild(0);
                } catch (e) {
                    // ignore layout errors
                }
                buildDisplay(winnerId, true);
            }

            try {
                await loadImages();
            } catch (e) {
                console.warn('[MemberDrawAnimation] ensureWinnerInDisplay: image preload failed', e);
            }
            await nextTick();
            try {
                updateActiveIndex();
                alignTrackToNearestChild(0);
                positionStartButton();
            } catch (e) {
                // ignore layout errors
            }
        };

        // 表示するメンバーの写真を読み込む。置き場は画面の外(共有)にあるので、抽選のたびに作り直されても読み直さず、
        // 次のサイクルの下ごしらえで先に読んであればここでは待たない。読み込みは並列。
        const loadImages = async () => {
            const base = displayMembers.value.slice(0, Math.max(displayMembers.value.length / 2, 0));
            // 待機中は当選者を列に出さないが、回り始めで待たせないよう、結果が届いていれば写真は先に読んでおく
            const winnerId: string | null = props.memberRes?.winnerId ?? null;
            const winnerPhotoUrl = winnerId ? (props.members as MemberDto[]).find((m) => m.id === winnerId)?.photo : undefined;
            await memberImageMap.ensure([...base.map((m) => m?.photo), winnerPhotoUrl]);
        };

        const activeIndex = ref<number | null>(null);
        let rafId: number | null = null;
        const isAnimating = ref(false);

        const scales = ref<number[]>([]);

        const showWinnerDialog = ref(false);
        const winnerPhoto = ref('');
        const winnerName = ref('');
        const winnerTitle = computed(() => {
            const name = (winnerName.value || '').toString().trim();
            const display = name || '当選者';
            // explicit newline so the title does not wrap automatically; the CSS will use `white-space: pre`.
            return `${display} さん当選されました！\n前に出てきてください！`;
        });

        const winnerImageUrl = computed(() => {
            return memberImageMap.get(winnerPhoto.value) || defaultAvatar;
        });

        const updateActiveIndex = () => {
            if (!viewport.value || !track.value) return;
            const children = Array.from(track.value.children) as HTMLElement[];
            if (!children.length) return;
            const viewportRect = viewport.value.getBoundingClientRect();
            const viewportCenter = viewportRect.left + viewportRect.width / 2;
            let bestIdx = -1;
            let bestDist = Infinity;

            // prepare scales array
            if (scales.value.length !== children.length) scales.value = new Array(children.length).fill(1);

            const influence = viewportRect.width / 2; // この距離で拡大率が最小になる

            for (let i = 0; i < children.length; i++) {
                const c = children[i];
                const r = c.getBoundingClientRect();
                const center = r.left + r.width / 2;
                const dist = Math.abs(center - viewportCenter);

                if (dist < bestDist) {
                    bestDist = dist;
                    bestIdx = i;
                }

                scales.value[i] = reelScale(dist, influence);
            }

            if (bestIdx >= 0 && activeIndex.value !== bestIdx) {
                activeIndex.value = bestIdx;
            }
        };

        const centerTrackOnIndex = (childIdx: number, duration = 0) => {
            if (!viewport.value || !track.value) return;
            const children = Array.from(track.value.children) as HTMLElement[];
            const item = children[childIdx];
            if (!item) return;
            const viewportRect = viewport.value.getBoundingClientRect();
            const viewportCenter = viewportRect.left + viewportRect.width / 2;
            const itemRect = item.getBoundingClientRect();
            const itemCenter = itemRect.left + itemRect.width / 2;
            const currentTransform = (gsap.getProperty(track.value, 'x') as number) || 0;
            const delta = viewportCenter - itemCenter;
            if (duration && duration > 0) {
                gsap.to(track.value, { x: currentTransform + delta, duration, ease: 'power3.out' });
            } else {
                gsap.set(track.value, { x: currentTransform + delta });
            }
        };

        const alignTrackToNearestChild = (duration = 0) => {
            if (!viewport.value || !track.value) return;
            const children = Array.from(track.value.children) as HTMLElement[];
            if (!children.length) return;
            const viewportRect = viewport.value.getBoundingClientRect();
            const viewportCenter = viewportRect.left + viewportRect.width / 2;
            let bestIdx = 0;
            let bestDist = Infinity;
            for (let i = 0; i < children.length; i++) {
                const r = children[i].getBoundingClientRect();
                const center = r.left + r.width / 2;
                const d = Math.abs(center - viewportCenter);
                if (d < bestDist) {
                    bestDist = d;
                    bestIdx = i;
                }
            }
            // 回し始める前は、当選者本人を中央に置かない
            const restIdx = restIndex(displayMembers.value.map((m) => m.id), bestIdx, lineupWinnerId);
            centerTrackOnIndex(restIdx, duration);
            activeIndex.value = restIdx;
        };

        const positionStartButton = () => {
            if (!startButtonContainer.value || !viewport.value || !track.value) return;
            const children = Array.from(track.value.children) as HTMLElement[];
            const viewportRect = viewport.value.getBoundingClientRect();
            let centerY = viewportRect.top + viewportRect.height / 2;
            if (activeIndex.value != null && children[activeIndex.value]) {
                const r = children[activeIndex.value].getBoundingClientRect();
                centerY = r.top + r.height / 2;
            }
            const btn = startButtonContainer.value;
            // 画面に固定して、いつも窓に対する位置にする(横の中央寄せは CSS)
            btn.style.position = 'fixed';
            btn.style.top = `${startButtonCenterY(centerY, window.innerHeight, btn.offsetHeight || 0)}px`;
            btn.style.transform = 'translateY(-50%)';
        };

        const startActiveLoop = () => {
            if (rafId != null) return;
            const loop = () => {
                updateActiveIndex();
                // only reposition the start button when NOT animating so the button doesn't move during spin
                try {
                    if (!isAnimating.value) positionStartButton();
                } catch (e) { }
                rafId = requestAnimationFrame(loop);
            };
            rafId = requestAnimationFrame(loop);
        };

        const stopActiveLoop = () => {
            if (rafId != null) {
                cancelAnimationFrame(rafId);
                rafId = null;
            }
        };

        let plannedWinnerId: string | null = null;
        /** 画面を離れた。以降は回さず、音も鳴らさない。 */
        let unmounted = false;
        /** 止まるのを待っている stopAt を、null で終わらせる(画面を離れた・止め直した)。 */
        let cancelPendingStop: (() => void) | null = null;

        const start = (speed = 2400) => {
            if (!track.value || !viewport.value) return;
            gsap.killTweensOf(track.value);
            const trackWidth = track.value.scrollWidth / 10;
            tweenRef.tween = gsap.to({}, {
                duration: 100000, ease: 'none', onUpdate: () => {
                    gsap.set(track.value, { x: `-=${speed / 60}` });
                    const currentX = gsap.getProperty(track.value, 'x') as number;
                    if (currentX <= -9 * trackWidth) {
                        gsap.set(track.value, { x: currentX + 9 * trackWidth });
                    }
                }
            });
            isAnimating.value = true;
            startActiveLoop();
        };

        /**
         * 指定した参加者の位置(中央に近いコピー)へ止める。止めた参加者の id を返す。
         * 指定した参加者が表示の中に無いときは、別の人で止めず、例外にする(画面の当選と保存した抽選結果が食い違うため)。
         * 参加者を指定しない(null)ときだけ、中央にいちばん近い人で止める。
         */
        const stopAt = (memberId: string | null, sec?: number): Promise<string | null> => {
            return new Promise((resolve, reject) => {
                cancelPendingStop?.();
                if (unmounted || !track.value || !viewport.value) {
                    resolve(null);
                    return;
                }
                gsap.killTweensOf(track.value);
                // stop continuous tween
                if (tweenRef.tween) tweenRef.tween.kill();

                const children = Array.from(track.value.children) as HTMLElement[];
                if (!children.length) {
                    resolve(null);
                    return;
                }

                const viewportRect = viewport.value.getBoundingClientRect();
                const viewportCenter = viewportRect.left + viewportRect.width / 2;

                const childCenterDist = (i: number) => {
                    const r = children[i].getBoundingClientRect();
                    const center = r.left + r.width / 2;
                    return Math.abs(center - viewportCenter);
                };

                let targetChildIdx: number;
                try {
                    targetChildIdx = pickStopTarget(
                        children.map((_, i) => displayMembers.value[i]?.id ?? null),
                        memberId,
                        childCenterDist
                    );
                } catch (error) {
                    reject(error);
                    return;
                }

                // 止まり方を選ぶ。手前から進入する止まり方は、当選者の位置が中央より十分右にあるときだけ(無ければふつうに止まる)
                const centerOf = (i: number) => {
                    const r = children[i].getBoundingClientRect();
                    return r.left + r.width / 2;
                };
                const pitch = children.length > 1
                    ? Math.abs(children[1].getBoundingClientRect().left - children[0].getBoundingClientRect().left) || children[0].getBoundingClientRect().width
                    : children[0].getBoundingClientRect().width;
                let stopPattern = pickMemberStopPattern();
                const lead = requiredLeadPx(stopPattern, pitch);
                if (lead > 0 && targetChildIdx >= 0) {
                    const winnerId = displayMembers.value[targetChildIdx]?.id ?? null;
                    const ahead: number[] = [];
                    for (let i = 0; i < children.length; i++) {
                        if ((displayMembers.value[i]?.id ?? null) === winnerId && centerOf(i) - viewportCenter >= lead) ahead.push(i);
                    }
                    if (ahead.length) {
                        targetChildIdx = ahead.reduce((best, cur) => (centerOf(cur) < centerOf(best) ? cur : best), ahead[0]);
                    } else {
                        stopPattern = 'smooth';
                    }
                }

                const item = children[targetChildIdx];
                if (!item) {
                    resolve(null);
                    return;
                }

                const itemRect = item.getBoundingClientRect();
                const currentTransform = (gsap.getProperty(track.value, 'x') as number) || 0;
                const itemCenter = itemRect.left + itemRect.width / 2;
                const delta = viewportCenter - itemCenter;
                const finalX = currentTransform + delta;

                // 止まり方の形は変えず、全体の長さだけを `sec` に合わせて伸び縮みさせる(止まる位置は変わらない)
                const steps = scaleStopSteps(buildMemberStopSteps(stopPattern, finalX, pitch), sec);
                // e2e(jackpot-stop-patterns)が、選ばれた止まり方をこのログから読む。文言を変えるときはテストも直す。
                console.log('[MemberDrawAnimation] stopAt: pattern', stopPattern);
                const tl = gsap.timeline({
                    onComplete: () => {
                        cancelPendingStop = null;
                        const id = displayMembers.value[targetChildIdx]?.id ?? null;
                        activeIndex.value = targetChildIdx;
                        emit('stopped', id);
                        stopActiveLoop();
                        try { isAnimating.value = false; } catch (e) { }
                        try { positionStartButton(); } catch (e) { }
                        // Set winner info and show dialog
                        const winner = displayMembers.value[targetChildIdx];
                        if (winner) {
                            winnerPhoto.value = winner.photo || '';
                            winnerName.value = winner.name;
                            // only show the internal dialog when the parent is NOT handling the dialog
                            try {
                                if (!props.externalDialog) showWinnerDialog.value = true;
                            } catch (e) {
                                // defensive: if props aren't available for any reason, default to showing
                                showWinnerDialog.value = true;
                            }
                        }
                        resolve(id);
                    }
                });
                cancelPendingStop = () => {
                    cancelPendingStop = null;
                    tl.kill();
                    resolve(null);
                };
                for (const step of steps) {
                    tl.to(track.value, { x: step.x, duration: step.duration, ease: step.ease }, step.delay ? `+=${step.delay}` : undefined);
                }
            });
        };

        // High-level: start the draw by requesting a planned winner then animating
        // Start the animation with an externally-provided planned winner id.
        // The actual draw logic (remote call / winner selection) must be done
        // by an external orchestrator (e.g. draw-orchestrator-view.vue). This
        // component only receives the planned id and performs the animation.
        // 開始の準備(当選者を表示に入れる)が終わるまでを表す。stopDraw はこれを待ってから止める
        // (開始の準備中に止めると、止めたあとにリールが回り出し、二度と止まらなかった)。
        let starting: Promise<void> = Promise.resolve();
        // メンバー結果BGMが空か。開始で先に調べておき、停止では待たない(停止の開始を遅らせない)。
        let holdBgm: Promise<boolean> = Promise.resolve(false);

        const startDraw = (winnerId?: string | null) => {
            plannedWinnerId = winnerId ?? null;
            holdBgm = resultBgmEmpty();
            // Ensure winner is part of the displayed set before starting animation
            starting = (async () => {
                try {
                    await ensureWinnerInDisplay(plannedWinnerId);
                } catch (e) {
                    console.warn('[MemberDrawAnimation] startDraw: ensureWinnerInDisplay failed', e);
                }
                if (unmounted) return;
                start();
                void memberBgm.playRandom();
            })();
            return plannedWinnerId;
        };

        /** `sec`: 停止から当選者が止まるまでの長さ(秒。管理画面の設定)。省略は止まり方ごとの標準の長さ。 */
        const stopDraw = async (sec?: number): Promise<string | null> => {
            await starting;
            if (unmounted) return null;
            let id: string | null;
            try {
                // 結果BGMがあれば、停止が始まったらメンバー抽選BGMをフェードアウトする(止まるのを待たない)。
                // 結果BGMが空なら、止まるまで流して、止まったらフェードアウトする(結果の表示中は無音)
                const hold = await holdBgm;
                if (unmounted) return null;
                if (!hold) void memberBgm.fadeOut();
                id = await stopAt(plannedWinnerId || null, sec);
                if (unmounted) return null;
                if (hold) void memberBgm.fadeOut();
            } finally {
                plannedWinnerId = null;
            }
            emit('member-selected', id);
            return id;
        };

        // runAutoReroll removed — orchestrator should use start/stop APIs instead

        onMounted(async () => {
            buildDisplay(undefined, false);
            await loadImages();
            if (unmounted) return;
            updateActiveIndex();
            alignTrackToNearestChild(0);
            positionStartButton();
            window.addEventListener('resize', positionStartButton);
            startActiveLoop();
            if (props.autoStart) start();
        });

        onUnmounted(() => {
            unmounted = true;
            isAnimating.value = false;
            cancelPendingStop?.();
            if (tweenRef.tween) tweenRef.tween.kill();
            gsap.killTweensOf(track.value);
            stopActiveLoop();
            window.removeEventListener('resize', positionStartButton);
        });

        // 待機中に抽選の結果(memberRes)が届いたら、START を待たずにその顔ぶれに並べ直す。回っている間は並べ直さない。
        watch(() => [props.members, props.visibleCount, props.memberRes?.drawId, props.memberRes?.winnerId], async () => {
            if (isAnimating.value) return;
            buildDisplay(undefined, false);
            await loadImages();
            if (isAnimating.value) return;
            updateActiveIndex();
            alignTrackToNearestChild(0);
            positionStartButton();
        }, { deep: true });

        watch(activeIndex, () => {
            if (!isAnimating.value) positionStartButton();
        });

        // フォーカス管理・overflow制御はMemberWinnerDialog側に移した。ここでは
        // 外部向けの既存イベント契約(winner-dialog-shown/closed)だけを維持する。
        const onWinnerDialogShown = () => {
            void resultBgm.playRandom();
            try { emit('winner-dialog-shown'); } catch (e) { /* ignore */ }
        };
        const onWinnerDialogClosed = () => {
            void resultBgm.stop();
            try { emit('winner-dialog-closed'); } catch (e) { /* ignore */ }
        };

        const handleStart = () => {
            emit('start');
        };

        return { viewport, track, startButtonContainer, displayMembers, memberImageMap, defaultAvatar, start, stopAt, activeIndex, startDraw, stopDraw, handleStart, scales, isAnimating, showWinnerDialog, winnerPhoto, winnerName, winnerTitle, winnerImageUrl, onWinnerDialogShown, onWinnerDialogClosed };
    }
};
</script>

<style scoped>
.member-draw {
    width: 100%;
    position: relative;
    padding: 0;
    box-sizing: border-box;
}

.viewport {
    width: 100%;
    overflow: hidden;
    height: 560px;
    /* give vertical space for large centered item */
    display: flex;
    align-items: center;
}

.track {
    display: flex;
    align-items: center;
    justify-content: center;
    /* center the duplicated track so the visible items are centered */
    gap: 36px;
    /* spacing between items */
}

.member-item {
    width: 240px;
    flex: 0 0 240px;
    text-align: center;
    padding: 8px;
    box-sizing: border-box;
    transition: transform 220ms ease, opacity 200ms ease;
    opacity: 0.9;
}

.member-item img {
    width: 192px;
    height: 192px;
    border-radius: 50%;
    object-fit: cover;
    display: block;
    margin: 0 auto 6px auto;
    transition: transform 220ms ease, filter 220ms ease;
}

/* Names are intentionally hidden in this layout */
.member-item .name {
    display: none;
}

/* Active center styling: larger center, medium neighbors */
.member-item.active img {
    transform: scale(1.8);
    border-radius: 50%;
    box-shadow: 0 0 0 4px var(--jp-gold), 0 0 28px rgba(255, 213, 74, 0.8);
}

.member-item.left1 img,
.member-item.right1 img {
    transform: scale(1.08);
}

.member-item:not(.active):not(.left1):not(.right1) img {
    transform: scale(0.8);
    filter: saturate(0.6) brightness(0.9);
}

.member-item.active {
    opacity: 1;
}

.member-item.left1,
.member-item.right1 {
    opacity: 0.95;
}

.start-button-container {
    /* Full-width fixed container; horizontally center children with flex.
       JS will update `top` to position vertically. Container itself is non-interactive so clicks fall through
       to the button which is interactive. */
    position: fixed;
    left: 0;
    right: 0;
    display: flex;
    justify-content: center;
    align-items: center;
    pointer-events: none;
    width: 100%;
    box-sizing: border-box;
}

.start-button-container .start-button {
    /* allow the button itself to be interactive despite the container being inert */
    pointer-events: auto;
    display: inline-block;
}

.start-button {
    background: linear-gradient(180deg, var(--jp-gold-light), var(--jp-gold) 55%, var(--jp-gold-deep));
    color: var(--jp-ink);
    padding: 28px 56px;
    border-radius: 999px;
    border: 3px solid var(--jp-gold-light);
    font-weight: 900;
    font-size: clamp(28px, 4.5vw, 48px);
    cursor: pointer;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
    max-width: 90vw;
    box-sizing: border-box;
}

.start-button:disabled {
    cursor: not-allowed;
    opacity: 1;
}

@keyframes waiting {

    0%,
    100% {
        transform: scale(1);
        opacity: 1;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
    }

    50% {
        transform: scale(1.05);
        opacity: 0.9;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35), 0 0 10px rgba(255, 255, 255, 0.3);
    }
}

@keyframes animating {
    0% {
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35), 0 0 20px rgba(255, 255, 255, 0.5);
    }

    50% {
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35), 0 0 40px rgba(255, 213, 74, 1), 0 0 60px rgba(200, 16, 46, 0.6);
    }

    100% {
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35), 0 0 20px rgba(255, 255, 255, 0.5);
    }
}

.start-button.waiting {
    animation: waiting 1s ease-in-out infinite;
}

.start-button.animating {
    animation: animating 0.5s ease-in-out infinite;
}
</style>
