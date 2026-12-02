import { describe, expect, it } from "vitest";
import { CycleProgress, decideMirrorAction, isNewCycle, readJackpotCue, JACKPOT_CUE_NS, type JackpotCue, type MirrorPosition } from "./mirror-cue";

const cue = (patch: Partial<JackpotCue> = {}): JackpotCue => ({ screen: "s1", demoDraw: false, drawId: "d1", take: 0, presses: 2, counts: null, round: 1, ...patch });
const mine = (patch: Partial<MirrorPosition> = {}): MirrorPosition => ({ screen: "s1", drawId: "d1", take: 0, presses: 2, ...patch });

describe("CycleProgress", () => {
  it("進行操作ごとに1つ数え、同じ操作の中の次のステップは数えない", () => {
    const p = new CycleProgress();
    p.pressStarted();
    expect(p.stepStarted("d1", 0)).toBe(true);
    expect(p.stepStarted("d1", 0)).toBe(false);
    p.pressStarted();
    expect(p.stepStarted("d1", 0)).toBe(true);
    expect(p.presses).toBe(2);
  });

  it("1回の操作が前の抽選の残りから次の抽選へ続くときは、次の抽選の1回目", () => {
    const p = new CycleProgress();
    p.pressStarted();
    p.stepStarted("d1", 0);
    p.pressStarted();
    p.stepStarted("d1", 0);
    p.stepStarted("d2", 0);
    expect([p.drawId, p.presses]).toEqual(["d2", 1]);
    expect(p.stepStarted("d2", 0)).toBe(false);
  });

  it("引き直しは同じ抽選の次の回として1から数える。抽選が無ければ数えない", () => {
    const p = new CycleProgress();
    p.pressStarted();
    p.stepStarted("d1", 0);
    p.pressStarted();
    p.stepStarted("d1", 1);
    expect([p.take, p.presses]).toEqual([1, 1]);
    expect(p.stepStarted(null, 0)).toBe(false);
  });
});

describe("decideMirrorAction", () => {
  it.each([
    ["追いついていれば待つ", cue(), mine(), "wait"],
    ["先に進んでいても待つ", cue({ presses: 1 }), mine(), "wait"],
    ["主ホストが進んでいれば進む", cue({ presses: 3 }), mine(), "advance"],
    ["次の抽選は進行で切り替える", cue({ drawId: "d2", presses: 1 }), mine(), "advance"],
    ["まだ抽選が無ければ待つ", cue({ drawId: null, presses: 0 }), mine({ drawId: null, screen: null }), "wait"],
    ["引き直しは組み直す", cue({ take: 1, presses: 1 }), mine(), "restart"],
    ["主ホストが画面を開き直したら組み直す", cue({ screen: "s2", presses: 1 }), mine(), "restart"],
    ["終了は進行で終了の画面にする", cue({ end: { reason: "prizes", eligibleMembers: 3 } }), mine(), "advance"],
  ] as const)("%s", (_label, published, position, expected) => {
    expect(decideMirrorAction(published, position)).toBe(expected);
  });

  it("次の材料を渡せるのは、合図が別の抽選(別の回・別の画面)を指すとき", () => {
    expect(isNewCycle(cue(), mine())).toBe(false);
    expect(isNewCycle(cue({ drawId: "d2" }), mine())).toBe(true);
    expect(isNewCycle(cue({ take: 1 }), mine())).toBe(true);
    expect(isNewCycle(cue({ drawId: null }), mine({ drawId: null }))).toBe(false);
  });
});

describe("readJackpotCue", () => {
  it("形の合う合図だけを読む", () => {
    expect(readJackpotCue({ [JACKPOT_CUE_NS]: cue() })).toEqual(cue());
    expect(readJackpotCue({ [JACKPOT_CUE_NS]: { screen: 1 } })).toBeNull();
    expect(readJackpotCue(null)).toBeNull();
  });
});
