import { describe, expect, it, vi } from "vitest";
import type { ServiceDeps } from "@octopus/session-hub/engine";
import type { SessionSummary } from "@octopus/session-hub/shared";
import { createDoBackend } from "../session-hub-backend";
import { runWithRequestEnv } from "../request-context";

const summary = (id: string, status: "active" | "closed" = "active"): SessionSummary =>
  ({ id, status, createdAtMs: 1_000, expiresAtMs: 9_999_999_999_999 }) as unknown as SessionSummary;

function setup(sessions: SessionSummary[], failIds: string[] = []) {
  const calls: { id: string; body: { op: string; args: unknown } }[] = [];
  const ns = {
    idFromName: (id: string) => id,
    get: (id: string) => ({
      fetch: async (_url: string, init: { body: string }) => {
        const body = JSON.parse(init.body);
        calls.push({ id, body });
        if (failIds.includes(id)) throw new Error("room down");
        return { json: async () => ({ ok: true, data: null }) };
      },
    }),
  };
  const deps = { index: { list: async () => sessions }, now: () => 2_000 } as unknown as ServiceDeps;
  const backend = createDoBackend(() => deps);
  const run = <T>(fn: () => Promise<T>): Promise<T> => runWithRequestEnv({ SESSION_ROOM: ns } as never, fn);
  return { backend, calls, run };
}

describe("notifyDataUpdated", () => {
  it("終了済みには送らず、進行中の全部屋へ送る", async () => {
    const { backend, calls, run } = setup([summary("a"), summary("b", "closed"), summary("c")]);
    const r = await run(() => backend.notifyDataUpdated({ categories: ["members"] }));
    expect(r).toEqual({ notified: 2 });
    expect(calls.map((c) => c.id).sort()).toEqual(["a", "c"]);
    expect(calls[0].body).toMatchObject({ op: "notifyDataUpdated", args: { categories: ["members"] } });
  });

  it("1部屋が失敗しても残りへ送り、成功数だけ返す", async () => {
    const { backend, calls, run } = setup([summary("a"), summary("b"), summary("c")], ["b"]);
    const r = await run(() => backend.notifyDataUpdated({ categories: ["prizes"] }));
    expect(r).toEqual({ notified: 2 });
    expect(calls).toHaveLength(3);
  });

  it("30部屋までに抑える", async () => {
    const { backend, calls, run } = setup(Array.from({ length: 40 }, (_, i) => summary(`s${i}`)));
    const r = await run(() => backend.notifyDataUpdated({ categories: ["assets"] }));
    expect(r).toEqual({ notified: 30 });
    expect(calls).toHaveLength(30);
  });

  it("空・未知のカテゴリは拒否する", async () => {
    const { backend, run } = setup([summary("a")]);
    await expect(run(() => backend.notifyDataUpdated({ categories: [] }))).rejects.toThrow("INVALID_ARGUMENT");
    await expect(run(() => backend.notifyDataUpdated({ categories: ["nope"] as never }))).rejects.toThrow("INVALID_ARGUMENT");
  });
});
