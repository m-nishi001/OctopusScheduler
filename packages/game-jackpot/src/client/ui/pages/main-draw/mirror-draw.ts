import type { DrawProgress } from "@control/draw/dto/draw-progress";
import type { Step } from "./action-queue";
import type { DrawFlowController, NextCycle } from "./draw-flow-controller";
import { CycleProgress, decideMirrorAction, isNewCycle, type JackpotCue, type MirrorPosition } from "@model/mirror-cue";

export interface MirrorDrawDeps {
  flow: () => Pick<DrawFlowController, "advance" | "replaceCycle" | "busy" | "finished" | "ready">;
  /** 合図の抽選の材料を用意して画面の状態に反映し、そのサイクルのステップを返す。 */
  build(cue: JackpotCue): Promise<Step[]>;
  /** 組み直す前に、前の演出(ダイアログ・音)を片付ける。 */
  resetStage(): void;
  /** いま演出している抽選の ID。 */
  drawId(): string | null;
}

/**
 * 副ホストの抽選画面の進行役。主ホストの合図に追いつくまで、同じ進行({@link DrawFlowController})を行う。
 * 抽選・確定・公開はしない。次の抽選の材料が必要になったら、合図が次の抽選を指すまで待つ。
 */
export function createMirrorDraw(deps: MirrorDrawDeps) {
  const progress = new CycleProgress();
  let cue: JackpotCue | null = null;
  /** いま演出している材料を作った合図の画面と、引き直しの回。 */
  let source: { screen: string; take: number } | null = null;
  /** 材料を用意できなかった合図。合図が変わるまで、やり直さない(失敗を繰り返さない)。 */
  let failed: string | null = null;
  let wake: (() => void) | null = null;
  let disposed = false;

  const position = (): MirrorPosition => ({
    screen: source?.screen ?? null,
    drawId: progress.drawId,
    take: progress.take,
    presses: progress.presses,
  });
  const nextAvailable = (): boolean => cue !== null && (cue.end !== undefined || isNewCycle(cue, position()));

  const build = async (from: JackpotCue): Promise<Step[]> => {
    try {
      const steps = await deps.build(from);
      source = { screen: from.screen, take: from.take };
      return steps;
    } catch (error) {
      failed = JSON.stringify(from);
      throw error;
    }
  };

  const sync = (): void => {
    const flow = deps.flow();
    if (disposed || !cue || !flow.ready || flow.busy || flow.finished || failed === JSON.stringify(cue)) return;
    const action = decideMirrorAction(cue, position());
    if (action === "advance") void flow.advance();
    if (action === "restart") {
      const target = cue;
      void flow.replaceCycle(async () => {
        deps.resetStage();
        const steps = await build(target);
        // 画面を開き直した場合も、同じ抽選を最初の回として数え直す
        progress.drawId = null;
        return steps;
      });
    }
  };

  return {
    /** 主ホストの合図が変わった。 */
    update(next: JackpotCue | null): void {
      cue = next;
      wake?.();
      sync();
    },
    /** 進行が止まったら、まだ追いついていなければ続ける。 */
    settled: (): void => queueMicrotask(sync),
    pressStarted: () => progress.pressStarted(),
    stepStarted(): void {
      if (source) progress.stepStarted(deps.drawId(), source.take);
    },
    nextReady: nextAvailable,
    /** 次の抽選の材料。主ホストの合図が次の抽選(または終了)を指すまで待つ。画面を離れたら、解決しないまま捨てる。 */
    async nextCycle(): Promise<NextCycle> {
      while (!disposed && !nextAvailable()) {
        await new Promise<void>((resolve) => (wake = resolve));
        wake = null;
      }
      if (disposed) return new Promise<never>(() => undefined);
      const target = cue!;
      if (target.end) {
        const progressAtEnd: DrawProgress = { remainingPrizes: 0, remainingMembers: 0, drawn: 0, eligibleMembers: target.end.eligibleMembers ?? 0, endReason: target.end.reason };
        return { kind: "finished", progress: progressAtEnd };
      }
      return { kind: "cycle", steps: await build(target) };
    },
    dispose(): void {
      disposed = true;
      wake?.();
    },
  };
}

export type MirrorDraw = ReturnType<typeof createMirrorDraw>;
