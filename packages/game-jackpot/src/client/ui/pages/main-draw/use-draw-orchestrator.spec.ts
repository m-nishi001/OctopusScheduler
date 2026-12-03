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
import { PullJackpotUseCase } from "@control/use-cases/pull-jackpot-use-case";
import { MemberPhotoCache } from "@octopus/accounts";
import type { Prize } from "@model/prize/prize";
import { hostDataBus } from "@octopus/composables";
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
    container.register(PullJackpotUseCase, { useValue: { execute: async () => undefined } as never });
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

describe("useDrawOrchestrator: 開くとき最新のデータを取り込む", () => {
  let prizes: Prize[];
  let calls: string[];
  let pull: () => Promise<void>;
  const prize = (id: string): Prize => ({ id, name: id, order: 1, rank: 3, animation: "roulette" });

  function setup() {
    const created = createInMemoryDrawApp({ members: [], prizes: [] });
    container.clearInstances();
    container.register(DrawApplicationService, { useValue: created.app });
    container.register(PullJackpotUseCase, {
      useValue: {
        execute: () => {
          calls.push("pull");
          return pull();
        },
      } as never,
    });
    container.register(JackpotRepository, {
      useValue: {
        getPrizes: async () => {
          calls.push("getPrizes");
          return [...prizes];
        },
      } as never,
    });
    container.register(MemberRepository, { useValue: { getMembers: async () => [] } as never });
    container.register(ScreenSettingsService, { useValue: { fetchScreenSetting: async () => null } as never });
    container.register(MemberPhotoCache, { useValue: { ensure: async () => undefined } as never });
    return created;
  }

  function open() {
    let state!: ReturnType<typeof useDrawOrchestrator>;
    const wrapper = mount(
      defineComponent({
        setup() {
          state = useDrawOrchestrator();
          return () => h("div");
        },
      })
    );
    return { wrapper, state: () => state };
  }

  beforeEach(() => {
    prizes = [];
    calls = [];
    pull = async () => undefined;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("景品を読む前に取り込む。取り込みが終わるまで待ち、終わったあとの新しい景品で始める", async () => {
    const { store } = setup();
    const ensurePlan = vi.spyOn(store, "ensurePlan");
    let release!: () => void;
    pull = () => new Promise<void>((r) => (release = r));
    const { wrapper } = open();
    await flushPromises();
    expect(calls).toEqual(["pull"]);
    prizes.push(prize("new"));
    release();
    await flushPromises();
    expect(calls).toEqual(["pull", "getPrizes"]);
    expect(ensurePlan).toHaveBeenCalledOnce();
    wrapper.unmount();
  });

  it("取り込みに失敗したら抽選を始めず、「再取得」で取り直せる。成功したら始まる", async () => {
    const { store } = setup();
    const ensurePlan = vi.spyOn(store, "ensurePlan");
    prizes.push(prize("p"));
    pull = async () => {
      throw new Error("offline");
    };
    const { wrapper, state } = open();
    await flushPromises();
    expect(state().pullFailed.value).toBe(true);
    expect(state().setupError.value).toContain("再取得");
    expect(calls).toEqual(["pull"]);
    expect(ensurePlan).not.toHaveBeenCalled();

    pull = async () => undefined;
    await state().reload();
    await flushPromises();
    expect(state().pullFailed.value).toBe(false);
    expect(state().setupError.value).toBeNull();
    expect(ensurePlan).toHaveBeenCalledOnce();
    wrapper.unmount();
  });

  it("抽選が進んでいる間は取り込まない(開くときの1回だけ)", async () => {
    setup();
    prizes.push(prize("p"));
    const { wrapper } = open();
    await flushPromises();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await flushPromises();
    expect(calls.filter((c) => c === "pull")).toHaveLength(1);
    wrapper.unmount();
  });

  it("ホストのデータ最新化で景品の一覧だけ読み直す。演出中の結果には触れず、画面を離れたら購読を外す", async () => {
    setup();
    prizes.push(prize("a"));
    const { wrapper, state } = open();
    await flushPromises();
    const onStage = state().latestResult.value;
    const before = calls.filter((c) => c === "getPrizes").length;

    prizes.push(prize("b"));
    hostDataBus.emit("dataUpdated", ["prizes"]);
    await flushPromises();
    expect(calls.filter((c) => c === "getPrizes").length).toBe(before + 1);
    expect(state().prizes.value.map((p) => p.id)).toContain(prize("b").id);
    expect(state().latestResult.value).toBe(onStage);

    wrapper.unmount();
    hostDataBus.emit("dataUpdated", ["prizes"]);
    await flushPromises();
    expect(calls.filter((c) => c === "getPrizes").length).toBe(before + 1);
  });
});
