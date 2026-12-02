import "reflect-metadata";
import { afterEach, describe, expect, it, vi } from "vitest";
import { eventBus } from "@octopus/client-common/events/event-bus";
import { registerMediaSyncPublisher } from "./media-sync-publisher";
import type { HostMediaSlice } from "@model/media/media-catalog";

const NOW = 1_700_000_000_000;

/** HostAgent の代わり。接続の状態を変えて入室を再現し、公開された `media` を記録する。 */
function fakeAgent() {
  const listeners = new Set<(s: { phase: string; role: string }) => void>();
  const published: HostMediaSlice[] = [];
  const agent = {
    active: true,
    connection: { subscribe: (l: (s: { phase: string; role: string }) => void) => (listeners.add(l), () => listeners.delete(l)) },
    publishSlice: vi.fn(async (ns: string, data: unknown) => {
      expect(ns).toBe("media");
      published.push(data as HostMediaSlice);
    }),
  };
  const connect = (phase: string) => listeners.forEach((l) => l({ phase, role: "host" }));
  return { agent: agent as never, state: agent, published, join: () => connect("connected"), leave: () => connect("idle"), listeners };
}

const disposers: (() => void)[] = [];
const register = (agent: never) => {
  const publisher = registerMediaSyncPublisher(agent, () => NOW);
  disposers.push(publisher.dispose);
  return publisher;
};
afterEach(() => disposers.splice(0).forEach((d) => d()));

describe("registerMediaSyncPublisher(ホスト)", () => {
  it("ホストとして入室したら公開する。番号は入室時の時刻から始まり、入室し直すと取り直す", () => {
    const { agent, published, join, leave } = fakeAgent();
    register(agent);
    join();
    join(); // 同じ接続の通知では公開しない
    leave();
    join();
    expect(published).toEqual([{ rev: NOW + 1 }, { rev: NOW + 1 }]);
  });

  it("素材の控えが変わるたびに番号を増やして公開する。ほかの種類では公開しない", () => {
    const { agent, published, join } = fakeAgent();
    register(agent);
    join();
    eventBus.emit("records:changed", { kind: "assets" });
    eventBus.emit("records:changed", { kind: "quizzes" });
    expect(published.map((p) => p.rev)).toEqual([NOW + 1, NOW + 2]);
  });

  it("再生の失敗は lastError に載せて、以後も残す", () => {
    const { agent, published, join } = fakeAgent();
    const publisher = register(agent);
    join();
    publisher.reportFailure("a1");
    eventBus.emit("records:changed", { kind: "assets" });
    expect(published.slice(1)).toEqual([
      { rev: NOW + 2, lastError: { assetId: "a1", at: NOW } },
      { rev: NOW + 3, lastError: { assetId: "a1", at: NOW } },
    ]);
  });

  it("ホストでないあいだは公開せず、dispose で購読を外す", () => {
    const { agent, state, published, join, listeners } = fakeAgent();
    const publisher = register(agent);
    state.active = false;
    join();
    expect(published).toEqual([]);
    publisher.dispose();
    state.active = true;
    eventBus.emit("records:changed", { kind: "assets" });
    expect(published).toEqual([]);
    expect(listeners.size).toBe(0);
  });
});
