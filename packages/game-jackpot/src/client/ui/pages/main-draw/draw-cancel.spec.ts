import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionQueue, delay, type Step } from "./action-queue";
import { DrawCancelledError } from "./cancellation";
import { DrawFlowController, type NextCycle } from "./draw-flow-controller";
import { waitForWindowEvent } from "./wait-for-window-event";
import { fadeOutWinningBgm } from "./bgm";
import { kakuhenPrizeSteps } from "./kakuhen-session";
import { createTestContext } from "./draw-context.test-helper";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(nextCycle: () => Promise<NextCycle>) {
  const deps = {
    queue: new ActionQueue(),
    nextCycle,
    onDrawError: vi.fn(),
    onStepError: vi.fn(),
    onFinished: vi.fn(),
    onLeave: vi.fn(),
    onSettled: vi.fn(),
  };
  const flow = new DrawFlowController(deps);
  flow.ready = true;
  return { flow, deps };
}

describe("抽選の進行の打ち切り(画面を離れた)", () => {
  it("終わらないステップの実行中でも進行がすぐ終わり、続きのステップも、状態の公開・失敗の通知もしない", async () => {
    const after = vi.fn(async () => undefined);
    const steps: Step[] = [{ run: () => new Promise<void>(() => undefined) }, { run: after }];
    const { flow, deps } = setup(async () => ({ kind: "cycle", steps }));

    const advancing = flow.advance();
    await vi.advanceTimersByTimeAsync(0);
    flow.cancel();
    await advancing;

    expect(flow.busy).toBe(false);
    expect(after).not.toHaveBeenCalled();
    expect(deps.onStepError).not.toHaveBeenCalled();
    expect(deps.onSettled).not.toHaveBeenCalled();
    await flow.advance();
    expect(after).not.toHaveBeenCalled();
  });

  it("次の抽選を用意している間に打ち切ると、あとから届いた終了・離脱・失敗は扱わない", async () => {
    for (const result of ["leave", "finished", "error"] as const) {
      let resolve!: () => void;
      const gate = new Promise<void>((r) => (resolve = r));
      const { flow, deps } = setup(async () => {
        await gate;
        if (result === "error") throw new Error("x");
        return result === "leave" ? { kind: "leave" } : { kind: "finished", progress: { endReason: "no-prizes" } as never };
      });
      const advancing = flow.advance();
      flow.cancel();
      await advancing;
      resolve();
      await vi.advanceTimersByTimeAsync(0);
      for (const f of [deps.onLeave, deps.onFinished, deps.onDrawError, deps.onSettled]) expect(f, result).not.toHaveBeenCalled();
    }
  });

  it("待ち(delay・window のイベント待ち)は、打ち切るとタイマーを残さず DrawCancelledError になる", async () => {
    const aborter = new AbortController();
    const shown = vi.fn();
    const waits = [delay(60, aborter.signal), waitForWindowEvent("x", 60_000, shown, aborter.signal)];
    const results = Promise.allSettled(waits);
    aborter.abort();
    for (const r of await results) expect((r as PromiseRejectedResult).reason).toBeInstanceOf(DrawCancelledError);
    expect(vi.getTimerCount()).toBe(0);
    await expect(delay(1, aborter.signal)).rejects.toBeInstanceOf(DrawCancelledError);
    await expect(waitForWindowEvent("x", 1, shown, aborter.signal)).rejects.toBeInstanceOf(DrawCancelledError);
    expect(shown).toHaveBeenCalledTimes(1);
  });

  it("当選BGMのフェードの予約は、打ち切ると消える", () => {
    const aborter = new AbortController();
    const stop = vi.fn(async () => undefined);
    fadeOutWinningBgm("bgm", 5, { sound: { screen: { stop } } as never, signal: aborter.signal });
    expect(vi.getTimerCount()).toBe(1);
    aborter.abort();
    expect(vi.getTimerCount()).toBe(0);
    expect(stop).not.toHaveBeenCalled();
  });

  it("確変の演出の途中で打ち切ると、以降のステップはタイマーを残さず止まる", async () => {
    const aborter = new AbortController();
    const ctx = createTestContext({ signal: aborter.signal });
    const steps = kakuhenPrizeSteps(ctx);
    // 「だが」のメッセージを出すステップ(利用者が止める回転の3つ + ダミー当選ダイアログの次)
    const message = steps[4].run();
    const rejected = expect(message).rejects.toBeInstanceOf(DrawCancelledError);
    expect(ctx.kakuhenOverlayVisible.value).toBe(true);
    aborter.abort();
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
  });
});
