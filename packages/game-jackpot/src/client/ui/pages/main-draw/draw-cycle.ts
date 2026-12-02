import { pause, step, type Step } from "./action-queue";
import { SHOW_PRIZE_RESULT } from "@model/jackpot-host-state";
import { requireSelectedPrize, waitOf, type DrawContext } from "./draw-context";
import { kakuhenPrizeSteps } from "./kakuhen-session";
import { operatorStoppedSpinSteps } from "./prize-spin";
import { SETTLE_SEC } from "./settle-sec";
import { crossedHalf } from "@model/draw/half-remaining";

/**
 * 抽選1回ぶんのステップ。メンバー抽選 → 景品抽選(通常 or 確変) → 当選ダイアログ → 残数の確認。
 * pause のところでEnter待ちになる。label 付きは「ここで止める操作」(参加者のスマホにも停止ボタンを出す)。
 */
export function buildCycle(ctx: DrawContext, isKakuhen: boolean): Step[] {
  return [
    ...memberSteps(ctx),
    ...(isKakuhen ? kakuhenPrizeSteps(ctx) : normalPrizeSteps(ctx)),
    ...winningDialogSteps(ctx),
    ...remainingSteps(ctx),
  ];
}

/**
 * 当選者を飛ばして引き直したあとのステップ。メンバー抽選だけやり直し、景品は演出し直さずに結果(当選ダイアログ)だけ見せる
 * (景品はもう決まっている。確変の演出もやり直さない)。`withRemaining`: 元のサイクルの「残数の確認」がまだだったときだけ付ける。
 */
export function buildSkipCycle(ctx: DrawContext, withRemaining: boolean): Step[] {
  return [
    ...memberSteps(ctx),
    // 景品が画面に見えた印だけ(参加者のスマホに停止ボタンは出ない)。次の操作で当選ダイアログを出す
    step(() => undefined, SHOW_PRIZE_RESULT),
    ...winningDialogSteps(ctx),
    ...(withRemaining ? remainingSteps(ctx) : []),
  ];
}

function memberSteps(ctx: DrawContext): Step[] {
  return [
    step(() => {
      ctx.phase.value = "member";
    }),
    pause(SETTLE_SEC.memberStage, waitOf(ctx)),
    step(() => ctx.memberAnim.value?.startDraw(ctx.result.value?.wonMember?.id ?? null)),
    pause(SETTLE_SEC.spinning, waitOf(ctx)),
    step(() => ctx.memberAnim.value?.stopDraw(ctx.memberStopSec), "stopMemberDraw"),
    pause(SETTLE_SEC.stopped, waitOf(ctx)),
    step(() => {
      ctx.phase.value = "prize";
    }),
    pause(SETTLE_SEC.prizeStage, waitOf(ctx)),
  ];
}

/** 通常の景品抽選。利用者が止める回転が1回。 */
export function normalPrizeSteps(ctx: DrawContext): Step[] {
  return operatorStoppedSpinSteps(ctx, "stopPrizeDraw", {
    winningBgm: () => requireSelectedPrize(ctx).bgm1,
    stopSec: () => ctx.prizeStopSec,
    target: () => requireSelectedPrize(ctx).id,
  });
}

function winningDialogSteps(ctx: DrawContext): Step[] {
  return [
    step(() => {
      ctx.showPrizeWinningDialog.value = true;
    }),
    pause(SETTLE_SEC.dialog, waitOf(ctx)),
    step(() => {
      ctx.showPrizeWinningDialog.value = false;
    }),
  ];
}

/**
 * 景品が半分以下になった最初の回に、1度だけ知らせる(判定は crossedHalf。この抽選を確定した時点の数で見る)。
 * 終了(景品かメンバーが尽きた)は、サイクルの外で進行役が抽選の前に判定する(DrawFlowController)。
 */
export function remainingSteps(ctx: DrawContext): Step[] {
  return [
    step(async () => {
      const counts = ctx.prizeCounts.value;
      if (counts && crossedHalf(counts)) {
        ctx.showHalfRemainingDialog.value = true;
        await waitOf(ctx)(3);
        ctx.showHalfRemainingDialog.value = false;
      }
    }),
  ];
}
