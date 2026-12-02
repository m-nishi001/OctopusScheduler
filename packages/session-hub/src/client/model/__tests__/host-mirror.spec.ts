import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as service from "../../../server/engine/session-service";
import type { Command } from "../../../shared/session-types";
import { PORTAL_EVENT_NS } from "../../../shared/portal-event";
import { loadCredentials } from "../device-store";
import { HostAgent } from "../host-agent";
import { makeDevice, makeHub, tick } from "./harness";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
});
afterEach(() => vi.useRealTimers());

async function scene() {
  const hub = makeHub();
  const meta = await service.createSession(hub.deps, { name: "x" }, "a");
  const host = makeDevice(hub, { memberId: "a" });
  const hostAgent = new HostAgent(host.conn);
  await host.conn.joinOperator({ sessionId: meta.id, role: "host", label: "主" });
  const mirror = makeDevice(hub, { memberId: "a" });
  const mirrorAgent = new HostAgent(mirror.conn);
  await mirror.conn.joinOperator({ sessionId: meta.id, role: "mirror", label: "副" });
  const admin = makeDevice(hub, { memberId: "b" });
  await admin.conn.joinOperator({ sessionId: meta.id, role: "admin", label: "A" });
  await tick(5000);
  return { hub, meta, host, hostAgent, mirror, mirrorAgent, admin };
}

describe("副ホスト(mirror)", () => {
  it("主ホストを追い出さず、何台でも入れる。両方とも接続し続ける", async () => {
    const { hub, meta, host, mirror } = await scene();
    const second = makeDevice(hub, { memberId: "a" });
    await second.conn.joinOperator({ sessionId: meta.id, role: "mirror", label: "副2" });
    await tick(60_000);
    expect(host.conn.state.phase).toBe("connected");
    expect(mirror.conn.state.phase).toBe("connected");
    expect(second.conn.state.phase).toBe("connected");
    expect(mirror.conn.state.session?.hostDeviceId).toBe(host.conn.state.deviceId);
  });

  it("主ホストの在席・適用済みの seq・管理端末と参加者の人数に影響しない", async () => {
    const { host, admin } = await scene();
    await admin.conn.issue("media", "stop");
    await tick(10_000);
    const presence = admin.conn.state.presence!;
    expect(presence.host?.deviceId).toBe(host.conn.state.deviceId);
    expect(presence.admins).toHaveLength(1);
    expect(presence.clientCount).toBe(0);
  });

  it("主ホストがいないセッションに先に入っても、ホストにならず、あとから主ホストが入れる", async () => {
    const hub = makeHub();
    const meta = await service.createSession(hub.deps, { name: "x" }, "a");
    const mirror = makeDevice(hub, { memberId: "a" });
    const result = await mirror.conn.joinOperator({ sessionId: meta.id, role: "mirror", label: "副" });
    expect(result.session.hostDeviceId).toBeNull();
    expect(result.session.status).toBe("lobby");
    const host = makeDevice(hub, { memberId: "a" });
    await expect(host.conn.joinOperator({ sessionId: meta.id, role: "host", label: "主" })).resolves.toBeTruthy();
  });

  it("コマンドは主ホストと同じように届くが、ゲームの指示は処理せず、音楽・スクリーンの指示だけ処理する", async () => {
    const { hostAgent, mirrorAgent, admin } = await scene();
    const handled: Record<"host" | "mirror", string[]> = { host: [], mirror: [] };
    for (const [name, agent] of [["host", hostAgent], ["mirror", mirrorAgent]] as const) {
      for (const game of ["media", "event", "session"]) {
        agent.router.register(game, (c: Command) => void handled[name].push(`${c.game}.${c.type}`), null);
      }
    }
    await admin.conn.issue("event", "closeEntry");
    await admin.conn.issue("session", "navigate", { path: "/event-entry" });
    await admin.conn.issue("media", "stop");
    await tick(5000);
    expect(handled.host).toEqual(["event.closeEntry", "session.navigate", "media.stop"]);
    expect(handled.mirror).toEqual(["media.stop"]);
    // 画面が自分で発行するコマンドも、副ホストでは処理しない
    await mirrorAgent.router.dispatch({ seq: 0, requestId: "local", game: "event", type: "end", payload: undefined, issuedBy: "m", issuerRole: "host", atMs: 0 });
    expect(handled.mirror).toEqual(["media.stop"]);
  });

  it("副ホストの書き込みは何もしない(状態の公開・抽選の確定や公開・結果の保存)", async () => {
    const { mirrorAgent, mirror, admin } = await scene();
    expect(mirrorAgent.active).toBe(true);
    expect(mirrorAgent.isPrimary).toBe(false);
    await mirrorAgent.publishSlice("jackpot", { page: "main-draw" }, [{ key: "jackpot.stopRoulette" }]);
    await mirrorAgent.clearSlice("jackpot");
    await mirrorAgent.commitJackpotDraw({ drawId: "d", memberId: "m", memberName: "M", prizeId: "p", prizeName: "P", isKakuhen: false, atMs: 0 });
    await mirrorAgent.revealJackpotDraw("d");
    await mirrorAgent.skipJackpotWinner({ drawId: "d", newMemberId: "n", newMemberName: "N" });
    await mirrorAgent.resetJackpot();
    await mirrorAgent.updateAudioVolumes({ master: 10 });
    await mirrorAgent.recordQuizResult({} as never);
    await expect(mirrorAgent.ensureJackpotPlan({ kakuhenTimings: [1], reservedPrizeIds: [] })).resolves.toMatchObject({ kakuhenTimings: [1] });
    await tick(5000);
    expect(mirror.api.calls.publishState ?? 0).toBe(0);
    for (const write of ["commitJackpotDraw", "revealJackpotDraw", "skipJackpotWinner", "resetJackpot", "putQuizResult", "ensureJackpotPlan"] as const) {
      expect(mirror.api.calls[write] ?? 0).toBe(0);
    }
    expect(admin.conn.state.roomState?.clientInput ?? []).toEqual([]);
  });

  it("サーバーも、副ホストからの状態の公開・受付の開始と締切・回答の取り消し・コマンドの発行を拒否する", async () => {
    const { mirror } = await scene();
    await expect(mirror.conn.publish({ a: 1 })).rejects.toThrow("NOT_HOST");
    await expect(mirror.conn.openRound("k", [{ no: 1, text: "a" }, { no: 2, text: "b" }], 5000)).rejects.toThrow("NOT_HOST");
    await expect(mirror.conn.closeRound("k")).rejects.toThrow("FORBIDDEN");
    await expect(mirror.conn.removeAnswer("k", "m")).rejects.toThrow("FORBIDDEN");
    await expect(mirror.conn.issue("jackpot", "advance")).rejects.toThrow("FORBIDDEN");
  });

  it("発生中のイベントは、主ホストが公開した状態から読む", async () => {
    const { hostAgent, mirrorAgent } = await scene();
    await hostAgent.publishSlice(PORTAL_EVENT_NS, { id: "ev1", title: "t", startedAtMs: 1 });
    await tick(5000);
    expect(mirrorAgent.eventId).toBe("ev1");
  });

  it("リロードしても副ホストとして復帰する。役割を切り替えたら、前の役割の入室情報は残さない", async () => {
    const { hub, meta, mirror } = await scene();
    const reloaded = makeDevice(hub, { memberId: "a", store: mirror.store });
    const agent = new HostAgent(reloaded.conn);
    expect(agent.restore()).toBe(true);
    await tick(5000);
    expect(reloaded.conn.state.role).toBe("mirror");
    expect(agent.mirroring).toBe(true);
    await reloaded.conn.joinOperator({ sessionId: meta.id, role: "host", label: "主へ", takeover: true });
    expect(loadCredentials(mirror.store, "mirror")).toBeNull();
    expect(loadCredentials(mirror.store, "host")).not.toBeNull();
  });
});
