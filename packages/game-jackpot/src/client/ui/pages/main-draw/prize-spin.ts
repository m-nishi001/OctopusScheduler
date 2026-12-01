import { delay, pause, step, type Step } from "./action-queue";
import { fadeOutWinningBgm, playBgm, playWinningBgm, preloadBgm } from "./bgm";
import { waitOf, type DrawContext } from "./draw-context";
import { throwIfCancelled } from "./cancellation";
import { SHOW_PRIZE_RESULT, type StopLabel } from "@model/jackpot-host-state";
import { SETTLE_SEC } from "./settle-sec";
import { shouldHoldLotteryBgm } from "./use-lottery-bgm";

/**
 * 景品の回転1回ぶんの中身(通常・確変のダミー・確変の本抽選)。止め方とBGMはここに持たせず、
 * 下の2つの組み立て方のどちらを使うかで決まる。
 *
 * - `operatorStoppedSpinSteps`: 利用者が止める回。回り始めに景品抽選BGM、止める操作で当選BGM。
 * - `autoStoppedSpinSteps`: 止める操作が無い回。回り始めから当選BGM(景品抽選BGMは流さない)。
 *
 * 景品抽選BGMを流すのは `operatorStoppedSpinSteps` だけ(停止ラベルが要る)。
 */
export interface PrizeSpin {
  /** 回し始める前の準備(ルーレットの景品の差し替えなど)。 */
  prepare?(): Promise<void>;
  /** この回の当選BGM(空は無し)。ステップを実行する時点で読む。この回を始められない状態なら `DrawStateError`。 */
  winningBgm(): string | null | undefined;
  /** 停止の開始から止まるまでの長さ(秒)。 */
  stopSec(): number;
  /** 減速を始める直前に、止まる先の景品の ID を決める。 */
  target(): string | null | Promise<string | null>;
  /** 止まったあとの後始末。 */
  settled?(): Promise<void>;
}

/** 準備して回し始める(当選BGMは先に読んでおく)。BGMは呼ぶ側が流す。 */
async function spinUp(ctx: DrawContext, spin: PrizeSpin): Promise<void> {
  await spin.prepare?.();
  throwIfCancelled(ctx.signal);
  await preloadBgm(spin.winningBgm(), ctx);
  throwIfCancelled(ctx.signal);
  try {
    await ctx.prizeAnim.value?.startSpin?.();
  } catch (e) {
    console.warn("[PrizeSpin] failed to start the spin", e);
  }
}

/** 減速して止まるまで待ち、後始末をする。`onDecelerate` は、減速を始める直前に呼ぶ。 */
async function spinDown(ctx: DrawContext, spin: PrizeSpin, onDecelerate: (stopSec: number) => Promise<void> | void): Promise<void> {
  const target = await spin.target();
  throwIfCancelled(ctx.signal);
  const sec = spin.stopSec();
  await onDecelerate(sec);
  throwIfCancelled(ctx.signal);
  await ctx.prizeAnim.value?.stopSpin?.(sec, target, 1);
  throwIfCancelled(ctx.signal);
  await spin.settled?.();
}

/**
 * 利用者が止める回転。回り始めに景品抽選BGMを流し、次の操作(`stopLabel`)で当選BGMを1回鳴らして止める。
 * 景品抽選BGMは、当選BGMがあれば停止開始で即止め、無ければ止まるまで流して、止まったらフェードアウトする(どちらも結果の表示中は無音)。
 */
export function operatorStoppedSpinSteps(ctx: DrawContext, stopLabel: StopLabel, spin: PrizeSpin): Step[] {
  return [
    step(async () => {
      await spinUp(ctx, spin);
      ctx.prizeLotteryBgm.playRandom(); // 待たない(音の都合で進行を止めない)
    }),
    pause(SETTLE_SEC.prizeSpinning, waitOf(ctx)),
    step(async () => {
      const winningBgm = spin.winningBgm();
      const hold = shouldHoldLotteryBgm(winningBgm);
      await spinDown(ctx, spin, async (sec) => {
        if (!hold) void ctx.prizeLotteryBgm.stop();
        await playWinningBgm(winningBgm, sec, ctx);
      });
      if (hold) void ctx.prizeLotteryBgm.fadeOut();
    }, stopLabel),
  ];
}

/**
 * 利用者の操作なしで止まる回転。全速で `fullSpeedMs` 回したら、続けて減速する(間に操作待ちは無い)。
 * 当選BGMは回り始めから流し、減速の開始で止まる瞬間に無音になるフェードを予約する(同じ1回の再生のまま。鳴らし直さない)。
 * 当選BGMが空なら無音(景品抽選BGMは流さない)。
 */
export function autoStoppedSpinSteps(ctx: DrawContext, fullSpeedMs: number, spin: PrizeSpin): Step[] {
  return [
    step(async () => {
      await spinUp(ctx, spin);
      void playBgm(spin.winningBgm(), ctx); // 待たない(音の都合で進行を止めない)
      await delay(fullSpeedMs / 1000, ctx.signal);
    }),
    step(async () => {
      const winningBgm = spin.winningBgm();
      await spinDown(ctx, spin, (sec) => fadeOutWinningBgm(winningBgm, sec, ctx));
    }, SHOW_PRIZE_RESULT),
  ];
}
