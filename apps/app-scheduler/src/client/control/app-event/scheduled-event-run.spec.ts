import "reflect-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScheduledEventRun, eventWaitMs } from "./scheduled-event-run";
import { createEmptyAppEvent } from "./app-event";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const events = () => [
  { ...createEmptyAppEvent("AudioEvent"), id: "a", audioId: "x" },
  { ...createEmptyAppEvent("ScreenEvent"), id: "b" },
];

function recorder() {
  const calls: string[] = [];
  const execute = vi.fn(async (ev: { id: string }, isStart: boolean) => void calls.push(`${ev.id}:${isStart ? "start" : "end"}`));
  return { calls, execute };
}

describe("ScheduledEventRun", () => {
  it("1件ずつ、開始して待ってから終了する", async () => {
    const { calls, execute } = recorder();
    const run = new ScheduledEventRun();
    const done = run.run(events(), execute);
    expect(run.running.value).toBe(true);
    await vi.advanceTimersByTimeAsync(eventWaitMs(events()[0]) + eventWaitMs(events()[1]));
    await done;
    expect(calls).toEqual(["a:start", "a:end", "b:start", "b:end"]);
    expect(run.running.value).toBe(false);
  });

  it.each([
    ["中断ボタン", (run: ScheduledEventRun) => run.interrupt()],
    ["Escape", () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))],
  ])("%s で打ち切ると、終了も次の開始も実行せず、タイマーも残らない", async (_name, interrupt) => {
    const { calls, execute } = recorder();
    const run = new ScheduledEventRun();
    const done = run.run(events(), execute);
    await vi.advanceTimersByTimeAsync(0);
    interrupt(run);
    await done;
    expect(calls).toEqual(["a:start"]);
    expect(run.running.value).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
