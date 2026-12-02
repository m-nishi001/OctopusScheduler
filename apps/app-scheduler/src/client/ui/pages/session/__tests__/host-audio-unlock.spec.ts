import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import type { VueWrapper } from "@vue/test-utils";
import { container } from "tsyringe";

import HostAudioUnlock from "../components/host-audio-unlock.vue";
import { SoundSystemToken } from "../../../../control/media/audio";
import { registerHostAgent, setupSessionEnv, settle } from "./session-test-kit";
import type { SessionEnv } from "./session-test-kit";

let env: SessionEnv;
let wrapper: VueWrapper | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
  container.clearInstances();
  env = setupSessionEnv();
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  vi.useRealTimers();
});

/** 自動再生の制限を真似た音の中心。 */
function fakeAudio(initial: "suspended" | "running") {
  let state = initial;
  const listeners = new Set<() => void>();
  const audio = {
    get audioState() { return state; },
    unlock: vi.fn(async () => { state = "running"; listeners.forEach((l) => l()); }),
    onAudioStateChange: (l: () => void) => { listeners.add(l); return () => listeners.delete(l); },
  };
  container.register(SoundSystemToken, { useValue: audio });
  return audio;
}

const hint = () => wrapper!.find('[data-testid="host-audio-hint"]');

describe("host-audio-unlock", () => {
  it.each(["host", "mirror"] as const)("%s として接続中で音の制限が残る間だけ案内を出し、どこをクリックしても解除して消す", async (role) => {
    const meta = await env.repo.create({ name: "音" });
    const { agent } = registerHostAgent(env);
    const audio = fakeAudio("suspended");
    await agent.connection.joinOperator({ sessionId: meta.id, role, label: "PC" });
    wrapper = mount(HostAudioUnlock);
    expect(hint().text()).toContain("クリック");

    // 画面の側が操作を止めても(副ホスト)、先に受け取る
    const stop = (e: Event) => e.stopPropagation();
    document.body.addEventListener("pointerdown", stop);
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    document.body.removeEventListener("pointerdown", stop);
    await settle();

    expect(audio.unlock).toHaveBeenCalled();
    expect(hint().exists()).toBe(false);
  });

  it("ホストとして接続していない端末には案内を出さない", () => {
    registerHostAgent(env);
    fakeAudio("suspended");
    wrapper = mount(HostAudioUnlock);
    expect(hint().exists()).toBe(false);
  });

  it("音が出せる状態(running)なら、案内は出さず、解除もしない", async () => {
    const meta = await env.repo.create({ name: "音" });
    const { agent } = registerHostAgent(env);
    const audio = fakeAudio("running");
    await agent.connection.joinOperator({ sessionId: meta.id, role: "host", label: "PC" });
    wrapper = mount(HostAudioUnlock);
    window.dispatchEvent(new Event("pointerdown"));
    expect(hint().exists()).toBe(false);
    expect(audio.unlock).not.toHaveBeenCalled();
  });
});
