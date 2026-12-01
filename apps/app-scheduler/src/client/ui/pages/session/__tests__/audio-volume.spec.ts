import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { container } from "tsyringe";
import { readAudioVolumes } from "@octopus/session-hub";
import { SoundSystem } from "@octopus/client-common/audio/sound-system";
import { FakeSoundBackend } from "@octopus/client-common/audio/fake-sound-backend";
import VolumePanel from "../components/volume-panel.vue";
import { registerMediaCommands } from "../../../../control/media/host-media-commands";
import { registerAudioVolumeSync } from "../../../../control/media/audio-volume-sync";
import { makeDevice, registerHostAgent, setupSessionEnv, settle } from "./session-test-kit";
import type { SessionEnv } from "./session-test-kit";

let env: SessionEnv;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
  container.clearInstances();
  env = setupSessionEnv();
});
afterEach(() => vi.useRealTimers());

async function scene() {
  const meta = await env.repo.create({ name: "会場" });
  const { agent, device } = registerHostAgent(env);
  const backend = new FakeSoundBackend();
  const sound = new SoundSystem(backend);
  registerMediaCommands(agent, () => {
    throw new Error("音量の指示は、再生の部品を使わない");
  });
  registerAudioVolumeSync(agent, () => sound);
  await agent.connection.joinOperator({ sessionId: meta.id, role: "host", label: "PC" });
  await settle(5000);
  const admin = makeDevice(env.hub, { memberId: "admin2" });
  await admin.conn.joinOperator({ sessionId: meta.id, role: "admin", label: "A" });
  await settle(5000);
  return { meta, agent, device, admin, backend };
}

describe("会場の音量", () => {
  it("管理端末の media.volume を主ホストが audio に保存し、公開された値が音に反映される", async () => {
    const { admin, backend } = await scene();
    await admin.conn.issue("media", "volume", { master: 40, video: 20 });
    await admin.conn.issue("media", "volume", { muted: true });
    await settle(8000);
    expect(readAudioVolumes(admin.conn.state.roomState?.data)).toMatchObject({ master: 40, video: 20, muted: true, venue: 100 });
    expect(backend.mix).toMatchObject({ master: 0, video: 0.2, venue: 1 });

    await admin.conn.issue("media", "volume", { muted: false });
    await settle(8000);
    expect(backend.mix.master).toBe(0.4);
  });

  it("別のセッションに入り直した主ホストに、前のセッションの音量を持ち込まない", async () => {
    const { agent, admin, backend } = await scene();
    await admin.conn.issue("media", "volume", { master: 30 });
    await settle(8000);
    agent.connection.leave();
    const other = await env.repo.create({ name: "別会場" });
    await agent.connection.joinOperator({ sessionId: other.id, role: "host", label: "PC" });
    await agent.publishSlice("session", { path: "/" });
    await settle(8000);
    expect(readAudioVolumes(agent.connection.state.roomState?.data).master).toBe(100);
    expect(backend.mix.master).toBe(1);
  });

  it("リロードで入り直した主ホストは、サーバーの記録の音量を保つ", async () => {
    const { meta, admin, device } = await scene();
    await admin.conn.issue("media", "volume", { master: 25 });
    await settle(8000);
    device.conn.dispose();

    const { agent } = registerHostAgent(env);
    const backend = new FakeSoundBackend();
    registerAudioVolumeSync(agent, () => new SoundSystem(backend));
    await agent.connection.joinOperator({ sessionId: meta.id, role: "host", label: "PC2", takeover: true });
    await agent.publishSlice("session", { path: "/" });
    await settle(8000);
    expect(readAudioVolumes(admin.conn.state.roomState?.data).master).toBe(25);
    expect(backend.mix.master).toBe(0.25);
  });
});

describe("VolumePanel(管理端末)", () => {
  it("スライダーとミュートは media.volume を送り、公開が追いついたら公開の値を表示する", async () => {
    const { admin, backend } = await scene();
    const issue = vi.spyOn(admin.conn, "issue");
    const wrapper = mount(VolumePanel, { props: { connection: admin.conn, canSend: true, roomData: undefined } });
    const master = wrapper.find<HTMLInputElement>('[data-testid="volume-master"]');
    master.element.value = "60";
    await master.trigger("input");
    master.element.value = "50";
    await master.trigger("input");
    await master.trigger("change");
    await settle(8000);
    expect(issue.mock.calls.map((c) => c[2])).toEqual([{ master: 60 }, { master: 50 }]);
    expect(backend.mix.master).toBe(0.5);

    await wrapper.setProps({ roomData: admin.conn.state.roomState?.data });
    await wrapper.find('[data-testid="volume-mute"]').trigger("click");
    await settle(8000);
    expect(issue).toHaveBeenLastCalledWith("media", "volume", { muted: true });
    expect(backend.mix.master).toBe(0);
  });
});
