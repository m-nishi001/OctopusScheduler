import { ref } from "vue";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ActionQueue, type Step } from "./action-queue";
import { DrawFlowController } from "./draw-flow-controller";
import { toDrawProgress } from "@control/draw/dto/draw-progress";
import { buildCycle, buildSkipCycle, normalPrizeSteps, remainingSteps } from "./draw-cycle";
import { SETTLE_SEC } from "./settle-sec";
import { DrawStateError } from "./draw-context";
import { canStopAt, SHOW_PRIZE_RESULT } from "@model/jackpot-host-state";
import { createTestContext } from "./draw-context.test-helper";
import { playWinningBgm } from "./bgm";

vi.mock("./bgm", () => ({ playBgm: vi.fn().mockResolvedValue(undefined), fadeOutWinningBgm: vi.fn(), playWinningBgm: vi.fn().mockResolvedValue(undefined), preloadBgm: vi.fn().mockResolvedValue(undefined) }));

const labelsOf = (steps: Step[]) => steps.filter((s) => s.label).map((s) => s.label);
/** 各ステップが「Enter待ちか」を 1 / 0 で並べる。進行の“形”を固定するための表現。 */
const pauseShape = (steps: Step[]) => steps.map((s) => (s.pause ? "P" : "."));

describe("buildCycle の形(進行の停止位置・ラベル)", () => {
  it("通常: 停止ステップのラベルは stopMemberDraw と stopPrizeDraw だけ(遠隔の停止ボタンの根拠)", () => {
    const steps = buildCycle(createTestContext(), false);
    expect(labelsOf(steps)).toEqual(["stopMemberDraw", "stopPrizeDraw"]);
  });

  it("確変: 利用者が止めるのは member / dummy の2つ。本抽選は操作なしで止まるので、結果が見える印(止める操作ではない)", () => {
    const labels = labelsOf(buildCycle(createTestContext(), true));
    expect(labels).toEqual(["stopMemberDraw", "stopKakuhenDummyDraw", SHOW_PRIZE_RESULT]);
    expect(labels.map((l) => canStopAt(l))).toEqual([true, true, false]);
  });

  it("通常: Enter待ちの位置が従来どおり(メンバー4回 + 景品2回 + 当選ダイアログ1回)", () => {
    // 従来は wait() が次のEnterを待つ区切りだった。区切りの位置をここで固定する。
    expect(pauseShape(buildCycle(createTestContext(), false)).join("")).toBe(
      // member: 開始P / 回転開始P / 停止P / 景品へP,  prize: 回転開始P / 停止,  dialog: 表示P / 閉じる,  残数(半分の通知): 1ステップ(終了は進行役が判定)
      ".P.P.P.P" + ".P." + ".P." + "."
    );
  });

  it("確変: Enter待ちの位置が従来どおり", () => {
    expect(pauseShape(buildCycle(createTestContext(), true)).join("")).toBe(
      ".P.P.P.P" + ".P......." + ".P." + "."
    );
  });
});

describe("演出の待ち時間(SETTLE_SEC)", () => {
  it("待ちは差し替えられ、各 pause は決めた秒数だけ待つ(時間を進めずに確かめられる)", async () => {
    const wait = vi.fn().mockResolvedValue(undefined);
    const steps = buildCycle(createTestContext({ wait }), false);
    for (const s of steps.filter((x) => x.pause)) await s.run();
    expect(wait.mock.calls.map((c) => c[0])).toEqual([
      SETTLE_SEC.memberStage,
      SETTLE_SEC.spinning,
      SETTLE_SEC.stopped,
      SETTLE_SEC.prizeStage,
      SETTLE_SEC.prizeSpinning,
      SETTLE_SEC.dialog,
    ]);
  });

  it("メンバー抽選の画面を出した後の待ちは、写真を先に読んである分だけ他より短い。ほかは演出に要る1秒を保つ", () => {
    expect(SETTLE_SEC.memberStage).toBeLessThan(1);
    expect(SETTLE_SEC.memberStage).toBeGreaterThan(0);
    for (const k of ["spinning", "stopped", "prizeStage", "prizeSpinning", "dialog"] as const) expect(SETTLE_SEC[k]).toBe(1);
  });

  it("半分の知らせの3秒も、差し替えた待ちで待つ", async () => {
    const wait = vi.fn().mockResolvedValue(undefined);
    const ctx = createTestContext({ wait, prizeCounts: ref({ total: 10, before: 6, after: 5 }) });
    await remainingSteps(ctx)[0].run();
    expect(wait).toHaveBeenCalledWith(3);
    expect(ctx.showHalfRemainingDialog.value).toBe(false);
  });
});

describe("サイクルを実際に進める(DrawFlowController と組み合わせ)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function run(ctx: ReturnType<typeof createTestContext>, isKakuhen = false) {
    const queue = new ActionQueue();
    const settled = vi.fn();
    const flow = new DrawFlowController({
      queue,
      // サイクルが終わったら止める(景品が尽きた)
      nextCycle: async () => ({ kind: "finished" as const, progress: toDrawProgress(0, 0, 1, 3) }),
      onDrawError: vi.fn(),
      onStepError: vi.fn(),
      onFinished: vi.fn(),
      onLeave: vi.fn(),
      onSettled: settled,
    });
    flow.ready = true;
    // 景品が尽きた状態だと最初の抽選ができないので、先にサイクルを積む
    queue.addCycle(buildCycle(ctx, isKakuhen));
    const advance = async () => {
      const p = flow.advance();
      await vi.runAllTimersAsync();
      await p;
    };
    return { advance, queue, settled };
  }

  it("通常サイクルを Enter ごとに進めると、画面の状態が期待どおりに変わる", async () => {
    const ctx = createTestContext({ prizeStopSec: 6 });
    ctx.selectedPrize.value = { id: "p1", bgm1: "win.mp3" };
    const { advance, queue } = run(ctx);

    await advance(); // メンバー抽選の画面へ
    expect(ctx.phase.value).toBe("member");

    await advance(); // メンバー抽選を回し始める
    expect(ctx.memberAnim.value.startDraw).toHaveBeenCalledWith("m1");

    await advance(); // 止める
    expect(ctx.memberAnim.value.stopDraw).toHaveBeenCalledWith(3.5); // 管理画面で決めた、メンバー抽選の停止秒数

    await advance(); // 景品抽選の画面へ
    expect(ctx.phase.value).toBe("prize");

    await advance(); // ルーレットを回し始める
    expect(ctx.prizeAnim.value.startSpin).toHaveBeenCalledTimes(1);

    await advance(); // 止めて、当選ダイアログを出す
    expect(ctx.prizeAnim.value.stopSpin).toHaveBeenCalledWith(6, "p1", 1); // 管理画面で決めた、止まるまでの秒数
    expect(ctx.showPrizeWinningDialog.value).toBe(true);
    expect(ctx.prizeLotteryBgm.stop).toHaveBeenCalledTimes(1); // 景品抽選BGMは停止開始で即止める
    expect(playWinningBgm).toHaveBeenCalledWith("win.mp3", 6, ctx); // 当選BGMは停止秒に合わせて消える

    await advance(); // ダイアログを閉じて、残数を確認する
    expect(ctx.showPrizeWinningDialog.value).toBe(false);
    expect(queue.isEmpty()).toBe(true);
  });
});

describe("景品抽選BGM(通常)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("開始で景品抽選BGMを流し、停止で 景品抽選BGMを即止め → ♪当選(停止秒つき)の順に進める", async () => {
    const ctx = createTestContext();
    ctx.selectedPrize.value = { id: "p1", bgm1: "win.mp3" };
    const order: string[] = [];
    ctx.prizeLotteryBgm.playRandom.mockImplementation(async () => void order.push("lottery:play"));
    ctx.prizeLotteryBgm.stop.mockImplementation(async () => void order.push("lottery:stop"));
    (playWinningBgm as any).mockImplementation(async () => void order.push("win:play"));
    ctx.prizeAnim.value.stopSpin.mockImplementation(async () => void order.push("stopSpin"));
    const [start, , stop] = normalPrizeSteps(ctx);

    await start.run();
    expect(ctx.prizeAnim.value.startSpin).toHaveBeenCalledTimes(1);
    await stop.run();

    expect(order).toEqual(["lottery:play", "lottery:stop", "win:play", "stopSpin"]);
    expect(playWinningBgm).toHaveBeenCalledWith("win.mp3", 4, ctx);
  });

  it("当選BGMが空なら、景品抽選BGMは即止めず、ルーレットが止まってからフェードアウトする", async () => {
    const ctx = createTestContext();
    ctx.selectedPrize.value = { id: "p1", bgm1: "" };
    const order: string[] = [];
    ctx.prizeLotteryBgm.stop.mockImplementation(async () => void order.push("lottery:stop"));
    ctx.prizeLotteryBgm.fadeOut.mockImplementation(async () => void order.push("lottery:fadeOut"));
    ctx.prizeAnim.value.stopSpin.mockImplementation(async () => void order.push("stopSpin"));
    const [start, , stop] = normalPrizeSteps(ctx);
    await start.run();
    await stop.run();
    expect(order).toEqual(["stopSpin", "lottery:fadeOut"]);
  });

  it("当選BGMがあれば、止めるときにフェードアウトはしない(即止めるだけ)", async () => {
    const ctx = createTestContext();
    ctx.selectedPrize.value = { id: "p1", bgm1: "win.mp3" };
    const [start, , stop] = normalPrizeSteps(ctx);
    await start.run();
    await stop.run();
    expect(ctx.prizeLotteryBgm.fadeOut).not.toHaveBeenCalled();
  });

  it("景品抽選BGMが未設定(何も鳴らさない)でも、今までどおり進む", async () => {
    const ctx = createTestContext();
    ctx.selectedPrize.value = { id: "p1" };
    const [start, , stop] = normalPrizeSteps(ctx);
    await expect(start.run()).resolves.toBeUndefined();
    await expect(stop.run()).resolves.toBeUndefined();
    expect(ctx.prizeAnim.value.stopSpin).toHaveBeenCalledWith(4, "p1", 1);
  });
});

describe("音が終わらなくても進行は止まらない(退行: 抽選BGMの再生・フェードを待たない)", () => {
  beforeEach(() => vi.clearAllMocks());
  const forever = () => new Promise<void>(() => {});

  it("通常: 景品抽選BGMの再生・停止が永久に解決しなくても、開始・停止のステップは最後まで進む", async () => {
    const ctx = createTestContext();
    ctx.selectedPrize.value = { id: "p1", bgm1: "win.mp3" };
    ctx.prizeLotteryBgm.playRandom.mockImplementation(forever);
    ctx.prizeLotteryBgm.stop.mockImplementation(forever);
    const [start, , stop] = normalPrizeSteps(ctx);
    await start.run();
    await stop.run();
    expect(ctx.prizeAnim.value.stopSpin).toHaveBeenCalledWith(4, "p1", 1);
  });
});

describe("normalPrizeSteps", () => {
  it("景品が選ばれていない状態で動かしても、null 参照ではなく原因の分かるエラーになる(今回の不具合)", async () => {
    const ctx = createTestContext();
    ctx.selectedPrize.value = null;
    const [start, , stop] = normalPrizeSteps(ctx);

    await expect(start.run()).rejects.toBeInstanceOf(DrawStateError);
    await expect(stop.run()).rejects.toBeInstanceOf(DrawStateError);
    await expect(start.run()).rejects.toThrow("抽選された景品がありません");
  });

  it("演出コンポーネントがまだ無くても落ちない(開始・停止とも何もしない)", async () => {
    const ctx = createTestContext({ prizeAnim: { value: null } });
    ctx.selectedPrize.value = { id: "p1" };
    const [start, , stop] = normalPrizeSteps(ctx);

    await expect(start.run()).resolves.toBeUndefined();
    await expect(stop.run()).resolves.toBeUndefined();
  });
});

describe("remainingSteps", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const withCount = (counts: { total: number; before: number; after: number } | null) => createTestContext({ prizeCounts: ref(counts) });

  it("ちょうど半分になったら、3秒間だけ「半分」ダイアログを出して閉じる", async () => {
    const ctx = withCount({ total: 10, before: 6, after: 5 });
    const [half] = remainingSteps(ctx);

    const p = half.run();
    await vi.advanceTimersByTimeAsync(1000);
    expect(ctx.showHalfRemainingDialog.value).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    await p;
    expect(ctx.showHalfRemainingDialog.value).toBe(false);
  });

  it("半分でなければ「半分」ダイアログは出さない", async () => {
    const ctx = withCount({ total: 10, before: 4, after: 3 });
    await remainingSteps(ctx)[0].run();
    expect(ctx.showHalfRemainingDialog.value).toBe(false);
  });

  it("判定はこの抽選を確定した時点の数だけで決まる。次の抽選の先読みが済んでいても(保存先の残数が減っていても)同じ回に出る", async () => {
    const ctx = withCount({ total: 10, before: 6, after: 5 });
    const wait = vi.fn().mockResolvedValue(undefined);
    Object.assign(ctx, { wait });
    await remainingSteps(ctx)[0].run();
    expect(wait).toHaveBeenCalledWith(3);
  });

  it("奇数(全体7)でも、半分以下になった最初の回(4→3)に1度だけ出る。次の回(3→2)では出ない", async () => {
    const wait = vi.fn().mockResolvedValue(undefined);
    const shown: boolean[] = [];
    for (const [before, after] of [[5, 4], [4, 3], [3, 2], [2, 1]]) {
      const ctx = createTestContext({ wait, prizeCounts: ref({ total: 7, before, after }) });
      await remainingSteps(ctx)[0].run();
      shown.push(wait.mock.calls.length > shown.filter(Boolean).length);
    }
    expect(shown).toEqual([false, true, false, false]);
  });

  it("抽選の数が無いとき(まだ抽選していない)は出さない", async () => {
    const ctx = withCount(null);
    await remainingSteps(ctx)[0].run();
    expect(ctx.showHalfRemainingDialog.value).toBe(false);
  });
});

describe("buildSkipCycle(当選者を飛ばしたあと: メンバー抽選だけやり直し、景品は結果だけ見せる)", () => {
  it("メンバー抽選の停止と、景品の結果の印(showPrizeResult)だけがラベル。景品の回転・確変の演出のステップは無い", () => {
    const steps = buildSkipCycle(createTestContext(), false);
    expect(labelsOf(steps)).toEqual(["stopMemberDraw", "showPrizeResult"]);
  });

  it("Enter待ちの位置: メンバー4回 + 当選ダイアログ1回。元のサイクルに残数の確認が残っていたときだけ末尾に付く", () => {
    expect(pauseShape(buildSkipCycle(createTestContext(), false)).join("")).toBe(".P.P.P.P" + "." + ".P." );
    expect(pauseShape(buildSkipCycle(createTestContext(), true)).join("")).toBe(".P.P.P.P" + "." + ".P." + ".");
  });

  it("ルーレットは回さず、当選ダイアログを出して閉じる。確変の演出(オーバーレイ)も出さない", async () => {
    const ctx = createTestContext({ wait: vi.fn().mockResolvedValue(undefined) });
    for (const s of buildSkipCycle(ctx, false)) await s.run();
    expect(ctx.prizeAnim.value.startSpin).not.toHaveBeenCalled();
    expect(ctx.prizeAnim.value.stopSpin).not.toHaveBeenCalled();
    expect(ctx.kakuhenOverlayVisible.value).toBe(false);
    expect(ctx.showPrizeWinningDialog.value).toBe(false);
    expect(ctx.phase.value).toBe("prize");
  });

  it("ステップの順に、新しい当選者を発表してから景品の結果が見える(参加者への公開の基準と同じ)", async () => {
    const { RevealTracker } = await import("@model/jackpot-host-state");
    const tracker = new RevealTracker();
    const queue = new ActionQueue();
    queue.onDequeue = (label) => tracker.onAction(label);
    queue.addCycle(buildSkipCycle(createTestContext({ wait: vi.fn().mockResolvedValue(undefined) }), false));
    const seen: Array<[boolean, boolean]> = [];
    for (let step = queue.dequeue(); step; step = queue.dequeue()) {
      await step.run();
      seen.push([tracker.memberRevealed, tracker.prizeRevealed]);
    }
    expect(seen.some(([m, p]) => m && !p)).toBe(true);
    expect(seen[seen.length - 1]).toEqual([true, true]);
    expect(tracker.prizeRevealed && tracker.memberRevealed).toBe(true);
  });
});
