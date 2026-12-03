import "reflect-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { container } from "tsyringe";
import { createMemoryHistory, createRouter } from "vue-router";
import { HostAgent, readPublishedNextStep } from "@octopus/session-hub";
import { makeDevice, makeHub } from "@octopus/session-hub/testing";
import { sessionService as svc } from "@octopus/session-hub/engine";
import { FakeSoundBackend } from "@octopus/client-common/audio/fake-sound-backend";
import { SoundSystem } from "@octopus/client-common/audio/sound-system";
import { SOUND_KEY } from "@octopus/composables/use-sound";
import { StartQuizUseCase } from "../../../control/use-cases/start-quiz-use-case";
import { QuizRoundGateway } from "../../../model/quiz-round-gateway";
import QuizResult from "./quiz-result.vue";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
  container.clearInstances();
});
afterEach(() => vi.useRealTimers());

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const winnerAnswers = [{ userId: "p1", displayName: "太郎", optionNo: 1, serverTimestampMs: 1_700_000_001_000 }];

async function scene(answers: typeof winnerAnswers | [], settings: Record<string, unknown> = { prizeName: "景品" }, unloaded?: Record<string, string>) {
  const hub = makeHub();
  const meta = await svc.createSession(hub.deps, { name: "x" }, "a");
  const hostDevice = makeDevice(hub, { memberId: "a" });
  const agent = new HostAgent(hostDevice.conn);
  const takeReturnPath = vi.fn<() => string | null>().mockReturnValueOnce("/slides").mockReturnValue(null);
  agent.setReturnPathSource(takeReturnPath);
  container.register(HostAgent, { useValue: agent });
  container.register(StartQuizUseCase, {
    useValue: { execute: async () => ({ id: "q1", title: "第1問", correctNo: 1, settings, unloaded }) } as unknown as StartQuizUseCase,
  });
  container.register(QuizRoundGateway, {
    useValue: {
      answers: async () => ({ answers, openedAtMs: 1_700_000_000_000 }),
      roundKey: () => "q1:live",
      publish: (state: unknown) => void agent.publishSlice("quiz", state),
      clear: () => void agent.clearSlice("quiz"),
      recordResult: async () => undefined,
    } as unknown as QuizRoundGateway,
  });
  await hostDevice.conn.joinOperator({ sessionId: meta.id, role: "host", label: "PC" });
  const admin = makeDevice(hub, { memberId: "b" });
  await admin.conn.joinOperator({ sessionId: meta.id, role: "admin", label: "A" });

  const blank = { template: "<div />" };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/quiz/:id/result", component: QuizResult },
      { path: "/slides", component: blank },
      { path: "/session/host/:id", component: blank },
    ],
  });
  await router.push("/quiz/q1/result");
  await router.isReady();
  const wrapper = mount({ template: "<router-view />" }, { global: { plugins: [router], stubs: { teleport: true }, provide: { [SOUND_KEY as symbol]: new SoundSystem(new FakeSoundBackend()) } } });
  await flushPromises();
  await tick(30_000);
  const publishedStep = () => readPublishedNextStep(admin.conn.state.roomState?.data, "quiz");
  const pressTwice = async (step: unknown) => {
    await admin.conn.issue("quiz", "advance", { step });
    await admin.conn.issue("quiz", "advance", { step });
    await tick(5000);
    await flushPromises();
  };
  return { wrapper, router, publishedStep, pressTwice, takeReturnPath };
}

describe("クイズの順位発表の画面: 管理端末の「次へ」", () => {
  it("公開した段階の「次へ」で景品が開いて段階が変わる。順位を見て押した2回目は、景品を閉じない", async () => {
    const { wrapper, router, publishedStep, pressTwice } = await scene(winnerAnswers);
    const ranking = publishedStep();
    expect(ranking).toEqual({ screenInstanceId: expect.any(String), kind: "ranking" });

    await pressTwice(ranking);
    expect(wrapper.text()).toContain("おめでとうございます");
    expect(publishedStep()).toEqual({ ...(ranking as object), kind: "prizeOpen" });
    expect(router.currentRoute.value.path).toBe("/quiz/q1/result");
  });

  it("景品を見て2回押しても、戻り先を取り出すのは1回だけで、開始前の画面へ戻る", async () => {
    const { router, publishedStep, pressTwice, takeReturnPath } = await scene(winnerAnswers);
    await pressTwice(publishedStep());
    await pressTwice(publishedStep());
    expect(takeReturnPath).toHaveBeenCalledTimes(1);
    expect(router.currentRoute.value.path).toBe("/slides");
  });

  it("景品が設定されていなければ、当選者がいても景品を出さずに、開始前の画面へ戻る", async () => {
    const { wrapper, router, publishedStep, pressTwice, takeReturnPath } = await scene(winnerAnswers, { prizeName: "", prizeImage: null, prizeBgm: null });
    await pressTwice(publishedStep());
    expect(wrapper.text()).not.toContain("おめでとうございます");
    expect(takeReturnPath).toHaveBeenCalledTimes(1);
    expect(router.currentRoute.value.path).toBe("/slides");
  });

  it("景品の画像がまだ端末に届いていなくても、景品があるクイズは景品のダイアログを出す", async () => {
    const { wrapper, publishedStep, pressTwice } = await scene(winnerAnswers, { prizeName: "", prizeImage: null, prizeBgm: null }, { prizeImage: "gift.png" });
    await pressTwice(publishedStep());
    expect(wrapper.text()).toContain("おめでとうございます");
  });

  it("当選者がいないときに2回届いた「次へ」でも、戻り先を取り出すのは1回だけで、開始前の画面へ戻る", async () => {
    const { router, publishedStep, pressTwice, takeReturnPath } = await scene([]);
    await pressTwice(publishedStep());
    expect(takeReturnPath).toHaveBeenCalledTimes(1);
    expect(router.currentRoute.value.path).toBe("/slides");
  });
});
