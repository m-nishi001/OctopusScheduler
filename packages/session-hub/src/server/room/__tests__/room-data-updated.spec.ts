import { describe, expect, it } from "vitest";
import { FakeClock, FakeRoom } from "../../../testing";
import type { JoinResult } from "../../../shared/protocol";
import type { SessionMeta } from "../../../shared/session-types";
import { isDataCategory, receivesDataUpdated } from "../../../shared/ws-protocol";

const SID = "session-data";
const meta = (): SessionMeta => ({
  id: SID, name: "会場", ownerMemberId: "admin1", status: "lobby", mode: "live",
  createdAtMs: 1_700_000_000_000, expiresAtMs: 1_700_000_000_000 + 12 * 3600 * 1000, hostDeviceId: null,
});

describe("notifyDataUpdated", () => {
  it("host / mirror / admin だけが受け取り、client には送らない", async () => {
    const room = new FakeRoom(new FakeClock(1_700_000_000_000));
    await room.init(meta());
    const ws: Record<string, Awaited<ReturnType<FakeRoom["connectAndAuth"]>>> = {};
    for (const role of ["host", "mirror", "admin"] as const) {
      const j = await room.call<JoinResult>("joinOperator", { sessionId: SID, role, label: role }, "admin1");
      ws[role] = await room.connectAndAuth({ sessionId: SID, deviceId: j.deviceId, token: j.token });
    }
    const c = await room.call<JoinResult>("joinPortal", { label: "太郎" }, "u1");
    ws.client = await room.connectAndAuth({ sessionId: SID, deviceId: c.deviceId, token: c.token });

    await room.call("notifyDataUpdated", { categories: ["assets", "prizes"] });
    const got = (r: string) => ws[r].received.filter((m) => m.t === "dataUpdated");
    for (const r of ["host", "mirror", "admin"]) {
      expect(got(r)).toEqual([{ t: "dataUpdated", categories: ["assets", "prizes"], at: 1_700_000_000_000 }]);
    }
    expect(got("client")).toHaveLength(0);
  });

  it("接続が無い部屋でも例外にならない", async () => {
    const room = new FakeRoom(new FakeClock(1_700_000_000_000));
    await room.init(meta());
    await expect(room.call("notifyDataUpdated", { categories: ["members"] })).resolves.toBeNull();
  });

  it("未知のカテゴリ・空配列は拒否する", async () => {
    const room = new FakeRoom(new FakeClock(1_700_000_000_000));
    await room.init(meta());
    await expect(room.call("notifyDataUpdated", { categories: ["bogus"] })).rejects.toThrow(/categories/);
    await expect(room.call("notifyDataUpdated", { categories: [] })).rejects.toThrow(/categories/);
  });

  it("純関数: 役割フィルタとカテゴリ判定", () => {
    expect(["host", "mirror", "admin", "client"].map((r) => receivesDataUpdated(r as never))).toEqual([true, true, true, false]);
    expect(isDataCategory("quizzes")).toBe(true);
    expect(isDataCategory("x")).toBe(false);
  });
});
