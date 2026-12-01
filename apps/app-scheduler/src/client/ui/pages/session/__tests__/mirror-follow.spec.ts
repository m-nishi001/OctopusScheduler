import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { container } from "tsyringe";
import { registerMirrorFollow } from "../../../../control/session/mirror-follow";
import { makeDevice, makeRouter, registerHostAgent, setupSessionEnv, settle } from "./session-test-kit";
import type { SessionEnv } from "./session-test-kit";
import { HostAgent } from "@octopus/session-hub";

let env: SessionEnv;
let dispose: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
  container.clearInstances();
  env = setupSessionEnv();
});
afterEach(() => {
  dispose?.();
  dispose = null;
  vi.useRealTimers();
});

async function scene(role: "host" | "mirror" = "mirror") {
  const meta = await env.repo.create({ name: "x" });
  const primaryDevice = makeDevice(env.hub, { memberId: "admin1" });
  const primary = new HostAgent(primaryDevice.conn);
  await primaryDevice.conn.joinOperator({ sessionId: meta.id, role: "host", label: "主" });
  await primary.publishSlice("session", { path: `/session/host/${meta.id}` });
  const { agent } = registerHostAgent(env);
  const router = makeRouter(`/session/host/${meta.id}?mirror=1`);
  await router.isReady();
  dispose = registerMirrorFollow(agent, router);
  if (role === "mirror") await agent.connection.joinOperator({ sessionId: meta.id, role, label: "副" });
  else await agent.connection.joinOperator({ sessionId: meta.id, role, label: "主", takeover: true });
  await settle(5000);
  const show = async (path: string) => {
    await primary.publishSlice("session", { path });
    await settle(5000);
  };
  return { meta, agent, router, show };
}

describe("registerMirrorFollow", () => {
  it("主ホストの画面へ移り、主ホストがロビーに戻れば副ホストのロビーを出す", async () => {
    const { meta, router, show } = await scene();
    await show("/execute/jackpot-opening");
    expect(router.currentRoute.value.fullPath).toBe("/execute/jackpot-opening");
    await show(`/session/host/${meta.id}`);
    expect(router.currentRoute.value.fullPath).toBe(`/session/host/${meta.id}?mirror=1`);
  });

  it("許可されていない画面は追わない", async () => {
    const { router, show } = await scene();
    const before = router.currentRoute.value.fullPath;
    await show("/settings");
    expect(router.currentRoute.value.fullPath).toBe(before);
  });

  it("画面が自分で次へ進もうとしても、主ホストが進むまで止める。セッション一覧へは出られる", async () => {
    const { router, show } = await scene();
    await show("/execute/jackpot-opening");
    await router.push("/execute/jackpot-ending");
    expect(router.currentRoute.value.fullPath).toBe("/execute/jackpot-opening");
    await router.push("/sessions");
    expect(router.currentRoute.value.fullPath).toBe("/sessions");
    await router.push("/session/host/other");
    expect(router.currentRoute.value.fullPath).toBe("/session/host/other");
  });

  it("ゲームの画面では、キー操作とクリックを画面に届けない(ロビーでは届く)", async () => {
    const { router, show } = await scene();
    const seen: string[] = [];
    const listen = (e: Event) => seen.push(e.type);
    window.addEventListener("keydown", listen);
    window.addEventListener("click", listen);
    const press = () => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    };
    press();
    expect(seen).toEqual(["keydown", "click"]);
    await show("/execute/jackpot-opening");
    expect(router.currentRoute.value.fullPath).toBe("/execute/jackpot-opening");
    seen.length = 0;
    press();
    expect(seen).toEqual([]);
    window.removeEventListener("keydown", listen);
    window.removeEventListener("click", listen);
  });

  it("主ホストの画面には何もしない(自分の遷移・入力はそのまま)", async () => {
    const { router } = await scene("host");
    await router.push("/execute/jackpot-ending");
    expect(router.currentRoute.value.fullPath).toBe("/execute/jackpot-ending");
  });
});
