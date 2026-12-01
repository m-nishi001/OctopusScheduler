import { describe, expect, it, vi } from "vitest";
import { ActionQueue, type Step } from "./action-queue";
import { DrawFlowController } from "./draw-flow-controller";
import { createMirrorDraw } from "./mirror-draw";
import type { JackpotCue } from "@model/mirror-cue";

const cue = (patch: Partial<JackpotCue> = {}): JackpotCue => ({ screen: "s1", demoDraw: false, drawId: "d1", take: 0, presses: 1, counts: null, round: 0, ...patch });
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** 進行3回ぶんのサイクルを持つ、副ホストの抽選画面の代わり。実行したステップを記録する。 */
function setup(options: { failFirstBuild?: boolean } = {}) {
  const log: string[] = [];
  const queue = new ActionQueue();
  let drawId: string | null = null;
  let flow!: DrawFlowController;
  let fail = options.failFirstBuild ?? false;
  const resetStage = vi.fn();
  const onFinished = vi.fn();
  const steps = (name: string): Step[] =>
    [1, 2, 3].map((n) => ({ pause: true, run: async () => void log.push(`${name}-${n}`) }));
  const mirror = createMirrorDraw({
    flow: () => flow,
    drawId: () => drawId,
    resetStage,
    build: async (from) => {
      if (fail) {
        fail = false;
        throw new Error("読めない");
      }
      drawId = from.drawId;
      return steps(`${from.drawId}.${from.take}`);
    },
  });
  queue.onDequeue = () => mirror.stepStarted();
  const errors: unknown[] = [];
  flow = new DrawFlowController({
    queue,
    nextCycle: mirror.nextCycle,
    nextReady: mirror.nextReady,
    onDrawError: (e) => errors.push(e),
    onStepError: (e) => errors.push(e),
    onFinished,
    onLeave: () => undefined,
    onStarted: mirror.pressStarted,
    onSettled: mirror.settled,
  });
  flow.ready = true;
  return { mirror, log, errors, resetStage, onFinished, flow: () => flow };
}

describe("createMirrorDraw", () => {
  it("合図が来るまで抽選せず、主ホストが始めた進行の数だけ進める", async () => {
    const s = setup();
    s.mirror.update(null);
    await flush();
    expect(s.log).toEqual([]);
    s.mirror.update(cue());
    await flush();
    expect(s.log).toEqual(["d1.0-1"]);
    s.mirror.update(cue());
    await flush();
    expect(s.log).toEqual(["d1.0-1"]);
    s.mirror.update(cue({ presses: 2 }));
    await flush();
    expect(s.log).toEqual(["d1.0-1", "d1.0-2"]);
  });

  it("途中から開いたら、主ホストの進み具合まで追いつく", async () => {
    const s = setup();
    s.mirror.update(cue({ presses: 3 }));
    await flush();
    expect(s.log).toEqual(["d1.0-1", "d1.0-2", "d1.0-3"]);
  });

  it("次の抽選へは、残りのステップを進めてから切り替える。次の合図が無い間は待つ", async () => {
    const s = setup();
    s.mirror.update(cue({ presses: 3 }));
    await flush();
    s.mirror.update(cue({ drawId: "d2" }));
    await flush();
    expect(s.log.slice(3)).toEqual(["d2.0-1"]);
  });

  it("引き直し(take)は、片付けてから同じ抽選を組み直す", async () => {
    const s = setup();
    s.mirror.update(cue({ presses: 2 }));
    await flush();
    s.mirror.update(cue({ take: 1 }));
    await flush();
    expect(s.resetStage).toHaveBeenCalledTimes(1);
    expect(s.log.slice(2)).toEqual(["d1.1-1"]);
  });

  it("主ホストの画面の開き直し(screen)も組み直し、1回目から数える", async () => {
    const s = setup();
    s.mirror.update(cue({ presses: 2 }));
    await flush();
    s.mirror.update(cue({ screen: "s2" }));
    await flush();
    expect(s.log.slice(2)).toEqual(["d1.0-1"]);
    s.mirror.update(cue({ screen: "s2", presses: 2 }));
    await flush();
    expect(s.log.slice(3)).toEqual(["d1.0-2"]);
  });

  it("主ホストが終了したら終了の画面にして、以後は進めない", async () => {
    const s = setup();
    s.mirror.update(cue({ presses: 3 }));
    await flush();
    s.mirror.update(cue({ presses: 3, end: { reason: "members", eligibleMembers: 4 } }));
    await flush();
    expect(s.onFinished).toHaveBeenCalledWith("members", expect.objectContaining({ eligibleMembers: 4 }));
    expect(s.flow().finished).toBe(true);
  });

  it("材料を用意できなければ、同じ合図ではやり直さず、合図が変わったらやり直す", async () => {
    const s = setup({ failFirstBuild: true });
    s.mirror.update(cue());
    await flush();
    s.mirror.update(cue());
    await flush();
    expect(s.errors).toHaveLength(1);
    expect(s.log).toEqual([]);
    s.mirror.update(cue({ presses: 2 }));
    await flush();
    expect(s.log).toEqual(["d1.0-1", "d1.0-2"]);
  });

  it("画面を離れたら、待っていた抽選を進めない", async () => {
    const s = setup();
    s.mirror.update(cue({ presses: 3 }));
    await flush();
    void s.flow().advance();
    s.mirror.dispose();
    await flush();
    expect(s.log).toHaveLength(3);
    expect(s.errors).toEqual([]);
  });
});
