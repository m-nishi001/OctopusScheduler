import "reflect-metadata";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope } from "vue";
import { usePrizeOrchestrator } from "./use-prize-orchestrator";

const sound = { play: vi.fn(), stop: vi.fn(async () => undefined) };
vi.mock("./use-quiz-sound", () => ({ useQuizSound: () => sound }));

const others = { correctBgm: null, introBgm: null, rankingBgm: null };
const settings = { ...others, prizeBgm: new Blob(["x"]), prizeImage: null, prizeName: "景品" };
const pressEnter = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

function setup() {
  let release!: () => void;
  sound.play.mockImplementation(() => new Promise<void>((resolve) => (release = resolve)));
  const onNavigateHome = vi.fn();
  const scope = effectScope();
  const prize = scope.run(() => usePrizeOrchestrator({ getQuiz: () => ({ settings }), onNavigateHome }))!;
  return { prize, onNavigateHome, release: () => release() };
}

describe("usePrizeOrchestrator: 景品ダイアログの段階", () => {
  beforeEach(() => vi.clearAllMocks());

  it("景品の音を待つ前に、段階が prizeOpening に変わる。音が始まったら prizeOpen", async () => {
    const { prize, release } = setup();
    expect(prize.step.value).toEqual({ kind: "ranking" });
    const shown = prize.showPrizeDialog();
    expect(prize.step.value).toEqual({ kind: "prizeOpening" });
    release();
    await shown;
    expect(prize.step.value).toEqual({ kind: "prizeOpen" });
    await prize.hidePrizeDialog();
  });

  it("開く途中の2回目は、音を鳴らし直さず、Enter の受付も二重にしない", async () => {
    const { prize, onNavigateHome, release } = setup();
    const first = prize.showPrizeDialog();
    void prize.showPrizeDialog();
    expect(sound.play).toHaveBeenCalledTimes(1);
    release();
    await first;
    await prize.showPrizeDialog();
    expect(sound.play).toHaveBeenCalledTimes(1);

    pressEnter();
    expect(onNavigateHome).toHaveBeenCalledTimes(1);
    await prize.hidePrizeDialog();
    pressEnter();
    expect(onNavigateHome).toHaveBeenCalledTimes(1);
  });

  it("景品が設定されていないクイズでは、ダイアログを開かず、Enter も受け付けない", async () => {
    const onNavigateHome = vi.fn();
    const empty = { ...others, prizeBgm: null, prizeImage: null, prizeName: " " };
    const prize = effectScope().run(() => usePrizeOrchestrator({ getQuiz: () => ({ settings: empty }), onNavigateHome }))!;
    await prize.showPrizeDialog();
    expect(prize.step.value).toEqual({ kind: "ranking" });
    pressEnter();
    expect(onNavigateHome).not.toHaveBeenCalled();
  });

  it("開く途中で画面を離れたら、あとからダイアログを開かず、Enter も受け付けない", async () => {
    const { prize, onNavigateHome, release } = setup();
    const shown = prize.showPrizeDialog();
    prize.dispose();
    release();
    await shown;
    expect(prize.step.value).toEqual({ kind: "ranking" });
    pressEnter();
    expect(onNavigateHome).not.toHaveBeenCalled();
  });
});
