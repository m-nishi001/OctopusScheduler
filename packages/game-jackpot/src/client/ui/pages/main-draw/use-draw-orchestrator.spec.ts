import "reflect-metadata";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { container } from "tsyringe";
import { DrawApplicationService } from "@control/draw/draw-application-service";
import { createInMemoryDrawApp } from "@control/draw/in-memory-draw-app";
import { JackpotRepository } from "@model/jackpot-repository";
import { MemberRepository } from "@model/member/member-repository";
import { ScreenSettingsService } from "@control/screen-config/screen-settings-service";
import { MemberPhotoCache } from "@octopus/accounts";
import type { Prize } from "@model/prize/prize";
import { useDrawOrchestrator } from "./use-draw-orchestrator";

const channel = { play: vi.fn(async () => undefined), stop: vi.fn(async () => undefined) };
vi.mock("vue-router", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@octopus/composables/use-sound", () => ({ useSound: () => ({ screen: channel }) }));
vi.mock("../../composables/use-screen-sound", () => ({ useScreenSound: () => channel }));
vi.mock("./use-lottery-bgm", () => ({ useLotteryBgm: () => channel }));
vi.mock("../../composables/use-jackpot-session", () => ({ useJackpotSession: () => ({ to: (p: string) => p, isDemoDraw: false }) }));
vi.mock("../../composables/use-jackpot-host", () => ({ useJackpotHost: () => ({ hold: vi.fn(), publish: vi.fn() }) }));

describe("useDrawOrchestrator: 景品が0件で抽選画面を開く", () => {
  const prizes: Prize[] = [];
  const { app, store } = createInMemoryDrawApp({ members: [], prizes });

  beforeEach(() => {
    container.clearInstances();
    container.register(DrawApplicationService, { useValue: app });
    container.register(JackpotRepository, { useValue: { getPrizes: async () => [...prizes] } as never });
    container.register(MemberRepository, { useValue: { getMembers: async () => [] } as never });
    container.register(ScreenSettingsService, { useValue: { fetchScreenSetting: async () => null } as never });
    container.register(MemberPhotoCache, { useValue: { ensure: async () => undefined } as never });
  });

  async function open() {
    let state!: ReturnType<typeof useDrawOrchestrator>;
    const wrapper = mount(
      defineComponent({
        setup() {
          state = useDrawOrchestrator();
          return () => h("div");
        },
      })
    );
    await flushPromises();
    return { wrapper, state: () => state };
  }

  it("確変の予定を作らず、画面にエラーを出す(アラートは出さない)。景品が届いてから開き直すと、予定が作られる", async () => {
    const alert = vi.spyOn(window, "alert").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const ensurePlan = vi.spyOn(store, "ensurePlan");

    const first = await open();
    expect(first.state().setupError.value).toContain("抽選できる景品がありません");
    expect(ensurePlan).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
    first.wrapper.unmount();

    prizes.push({ id: "p1", name: "特賞", order: 1, rank: 3, animation: "roulette" });
    const second = await open();
    expect(second.state().setupError.value).toBeNull();
    expect(ensurePlan).toHaveBeenCalledOnce();
    second.wrapper.unmount();
  });
});
