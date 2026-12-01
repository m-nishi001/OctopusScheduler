import "reflect-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, shallowRef } from "vue";
import { container } from "tsyringe";
import { HostAgent, readPublishedNextStep } from "@octopus/session-hub";
import { joinParticipant, makeDevice, makeHub, pressNext } from "@octopus/session-hub/testing";
import { sessionService as svc } from "@octopus/session-hub/engine";
import { useQuizHost } from "./use-quiz-host";
import { QuizRoundGateway } from "../../model/quiz-round-gateway";
import type { QuizHostHandlers } from "./use-quiz-host";
import { buildQuizHostState } from "../../model/quiz-host-state";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
  container.clearInstances();
});
afterEach(() => vi.useRealTimers());

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function scene() {
  const hub = makeHub();
  const meta = await svc.createSession(hub.deps, { name: "x" }, "a");
  const hostDevice = makeDevice(hub, { memberId: "a" });
  container.register(HostAgent, { useValue: new HostAgent(hostDevice.conn) });
  await hostDevice.conn.joinOperator({ sessionId: meta.id, role: "host", label: "PC" });
  const admin = makeDevice(hub, { memberId: "b" });
  await admin.conn.joinOperator({ sessionId: meta.id, role: "admin", label: "A" });
  const client = await joinParticipant(hub, meta.id);
  return { admin, client };
}

const advanceOf = (run = vi.fn()) => ({ position: shallowRef({ kind: "first" }), run });

function mount(handlers: QuizHostHandlers<{ kind: string }>) {
  const scope = effectScope();
  const host = scope.run(() => useQuizHost(handlers))!;
  return { host, stop: () => scope.stop() };
}

describe("useQuizHost", () => {
  it("HostAgent 未登録(ホストでない端末)では何もしない", () => {
    const { host } = mount({ advance: advanceOf() });
    expect(() => host.publish(buildQuizHostState({ page: "intro", quizId: "q1" }))).not.toThrow();
  });

  it("画面を離れたあとの公開は何もしない(取り下げたクイズの状態を出し直さない)", async () => {
    await scene();
    const agent = container.resolve(HostAgent);
    const publishSlice = vi.spyOn(agent, "publishSlice");
    container.register(QuizRoundGateway, { useValue: new QuizRoundGateway() });
    const { host, stop } = mount({ advance: advanceOf() });
    host.publish(buildQuizHostState({ page: "intro", quizId: "q1" }));
    expect(publishSlice.mock.calls.filter(([ns]) => ns === "quiz")).toHaveLength(1);
    stop();
    host.publish(buildQuizHostState({ page: "intro", quizId: "q1" }));
    expect(publishSlice.mock.calls.filter(([ns]) => ns === "quiz")).toHaveLength(1);
  });

  it("advance を指定した画面ではそのハンドラが呼ばれ、Enter は再現されない", async () => {
    const { admin } = await scene();
    const advance = advanceOf();
    mount({ advance });
    await tick(4000);
    const keys: string[] = [];
    const onKey = (e: KeyboardEvent) => keys.push(e.key);
    document.addEventListener("keydown", onKey);
    await pressNext(admin.conn, "quiz");
    await tick(4000);
    document.removeEventListener("keydown", onKey);
    expect(advance.run).toHaveBeenCalledTimes(1);
    expect(keys).toEqual([]);
  });

  it("closeAnswers は指定した画面でだけ処理され、未指定の画面では無視される", async () => {
    const { admin } = await scene();
    const closeAnswers = vi.fn();
    const first = mount({ advance: advanceOf(), closeAnswers });
    await admin.conn.issue("quiz", "closeAnswers");
    await tick(4000);
    expect(closeAnswers).toHaveBeenCalledTimes(1);
    first.stop();

    mount({ advance: advanceOf() }); // closeAnswers を持たない画面
    await admin.conn.issue("quiz", "closeAnswers");
    await tick(4000);
    expect(closeAnswers).toHaveBeenCalledTimes(1);
  });

  it("未知のコマンドは無視する", async () => {
    const { admin } = await scene();
    const advance = advanceOf();
    mount({ advance });
    await admin.conn.issue("quiz", "somethingNew");
    await tick(4000);
    expect(advance.run).not.toHaveBeenCalled();
  });

  it("公開した状態が参加者に届き、画面を離れると取り下げられてコマンドも受けなくなる", async () => {
    const { admin, client } = await scene();
    const advance = advanceOf();
    const { host, stop } = mount({ advance });
    host.publish(buildQuizHostState({ page: "intro", quizId: "q1", title: "第1問" }));
    await tick(5000);
    expect((client.conn.state.roomState?.data as { quiz?: { title: string } }).quiz?.title).toBe("第1問");
    stop();
    await tick(5000);
    expect((client.conn.state.roomState?.data as { quiz?: unknown }).quiz).toBeUndefined();
    await pressNext(admin.conn, "quiz");
    await tick(4000);
    expect(advance.run).not.toHaveBeenCalled();
  });

  it("公開した段階を添えた「次へ」は受け付け、画面の段階を渡す。段階が進めば、前の段階を見て押した2回目は実行されない", async () => {
    const { admin } = await scene();
    const advance = advanceOf();
    advance.run.mockImplementation(() => {
      advance.position.value = { kind: "second" };
    });
    mount({ advance });
    await tick(4000);
    const seen = readPublishedNextStep(admin.conn.state.roomState?.data, "quiz");
    expect(seen).toEqual({ screenInstanceId: expect.any(String), kind: "first" });

    await admin.conn.issue("quiz", "advance", { step: seen });
    await tick(4000);
    expect(advance.run).toHaveBeenCalledWith(seen);
    expect(readPublishedNextStep(admin.conn.state.roomState?.data, "quiz")).toEqual({ ...(seen as object), kind: "second" });

    await admin.conn.issue("quiz", "advance", { step: seen });
    await tick(4000);
    expect(advance.run).toHaveBeenCalledTimes(1);
  });

  it("次のクイズ画面を開いたあとに届いた、前の画面の「次へ」は実行されない(画面を飛ばさない)", async () => {
    const { admin } = await scene();
    const first = mount({ advance: advanceOf() });
    await tick(4000);
    const seen = readPublishedNextStep(admin.conn.state.roomState?.data, "quiz");
    first.stop();
    const advance = advanceOf();
    mount({ advance });
    await tick(4000);
    await admin.conn.issue("quiz", "advance", { step: seen });
    await tick(4000);
    expect(advance.run).not.toHaveBeenCalled();
  });
});
