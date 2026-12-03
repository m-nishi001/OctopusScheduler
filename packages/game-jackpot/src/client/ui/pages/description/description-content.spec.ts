import "reflect-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { container } from "tsyringe";
import { createMemoryHistory, createRouter } from "vue-router";
import { HostAgent, readPublishedNextStep } from "@octopus/session-hub";
import { makeDevice, makeHub, pressNext } from "@octopus/session-hub/testing";
import { sessionService as svc } from "@octopus/session-hub/engine";
import { ScreenSettingsService } from "@control/screen-config/screen-settings-service";
import { FakeSoundBackend } from "@octopus/client-common/audio/fake-sound-backend";
import { SoundSystem } from "@octopus/client-common/audio/sound-system";
import { SOUND_KEY } from "@octopus/composables/use-sound";
import DescriptionContent from "./description-content.vue";
import { hostDataBus } from "@octopus/composables";
import { buildJackpotDescriptionState } from "@model/jackpot-host-state";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
  container.clearInstances();
});
afterEach(() => vi.useRealTimers());

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const pages = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: "テキスト", text: `ページ${i + 1}` }));

async function scene(pageCount: number, demo: { enabled?: boolean } = {}) {
  /** 設定のページ数。最新化のテストで途中で変える。 */
  const count = { n: pageCount };
  container.register(ScreenSettingsService, {
    useValue: {
      fetchScreenSetting: async (screen: string) => (screen === "demo" ? { enabled: true, rounds: 1, bgm: "", ...demo } : { bgm: "", pages: pages(count.n) }),
    } as unknown as ScreenSettingsService,
  });

  const hub = makeHub();
  const meta = await svc.createSession(hub.deps, { name: "x" }, "a");
  const hostDevice = makeDevice(hub, { memberId: "a" });
  container.register(HostAgent, { useValue: new HostAgent(hostDevice.conn) });
  await hostDevice.conn.joinOperator({ sessionId: meta.id, role: "host", label: "PC" });
  const admin = makeDevice(hub, { memberId: "b" });
  await admin.conn.joinOperator({ sessionId: meta.id, role: "admin", label: "A" });

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/jackpot-description", component: DescriptionContent },
      { path: "/jackpot-demo-draw", component: { template: "<div>demo</div>" } },
      { path: "/jackpot-draw", component: { template: "<div>draw</div>" } },
    ],
  });
  await router.push("/jackpot-description");
  await router.isReady();
  const wrapper = mount(DescriptionContent, { global: { plugins: [router], provide: { [SOUND_KEY as symbol]: new SoundSystem(new FakeSoundBackend()) } } });
  await flushPromises();
  await tick(4000);
  const published = () => admin.conn.state.roomState?.data?.jackpot;
  const publishedStep = () => readPublishedNextStep(admin.conn.state.roomState?.data, "jackpot");
  const press = async (step: unknown) => {
    await admin.conn.issue("jackpot", "advance", { step });
    await tick(4000);
    await flushPromises();
  };
  const issue = async (type: "advance" | "back") => {
    await (type === "advance" ? pressNext(admin.conn, "jackpot") : admin.conn.issue("jackpot", type));
    await tick(4000);
    await flushPromises();
  };
  return { count, wrapper, router, published, publishedStep, press, issue };
}

describe("説明画面: ホストのデータ最新化", () => {
  it("最新化しても今のページは動かさず、ページ数が減って範囲外になったときだけ最後のページに収める", async () => {
    const { count, issue, wrapper } = await scene(4);
    await issue("advance");
    await issue("advance");
    expect(wrapper.text()).toContain("ページ3");

    count.n = 5;
    hostDataBus.emit("dataUpdated", ["screens"]);
    await flushPromises();
    await tick(4000);
    expect(wrapper.text()).toContain("ページ3");

    count.n = 2;
    hostDataBus.emit("dataUpdated", ["screens"]);
    await flushPromises();
    await tick(4000);
    expect(wrapper.text()).toContain("ページ2");
    wrapper.unmount();
  });
});

describe("説明画面: 1ページずつ。Enter と管理端末の「次へ/前へ」で進む", () => {
  it("読み込み後に、最初のページ(index 0)とページ数を公開する。固定の導入ページは無い", async () => {
    const { published, wrapper } = await scene(3);
    expect(published()).toEqual(buildJackpotDescriptionState(0, 3));
    expect(wrapper.text()).toContain("ページ1");
    expect(wrapper.text()).not.toContain("ここにゲームの説明を記載します");
    wrapper.unmount();
  });

  it("advance で1ページずつ進み、位置が公開される。back で戻り、最初のページより前には戻らない", async () => {
    const { published, issue, wrapper } = await scene(3);
    await issue("advance");
    expect(published()).toMatchObject({ index: 1 });
    expect(wrapper.text()).toContain("ページ2");
    await issue("advance");
    expect(published()).toMatchObject({ index: 2 });

    await issue("back");
    expect(published()).toMatchObject({ index: 1 });
    await issue("back");
    expect(published()).toMatchObject({ index: 0 });
    await issue("back");
    expect(published()).toMatchObject({ index: 0 });
    wrapper.unmount();
  });

  it("最後のページの次の advance で、デモ抽選 ON ならデモ抽選へ進む", async () => {
    const { published, issue, router, wrapper } = await scene(2);
    await issue("advance");
    expect(published()).toMatchObject({ index: 1, total: 2 });
    expect(router.currentRoute.value.path).toBe("/jackpot-description");
    await issue("advance");
    expect(router.currentRoute.value.path).toBe("/jackpot-demo-draw");
    wrapper.unmount();
  });

  it("デモ抽選が OFF なら、最後のページの次は本抽選へ直行する", async () => {
    const { issue, router, wrapper } = await scene(2, { enabled: false });
    await issue("advance");
    await issue("advance");
    expect(router.currentRoute.value.path).toBe("/jackpot-draw");
    wrapper.unmount();
  });

  it("ホストの Enter キーでも同じように進む", async () => {
    const { published, wrapper } = await scene(2);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await tick(4000);
    expect(published()).toMatchObject({ index: 1 });
    wrapper.unmount();
  });

  it("ページが0枚でも、最初の advance で次の画面へ進む", async () => {
    const { published, issue, router, wrapper } = await scene(0);
    expect(published()).toEqual(buildJackpotDescriptionState(0, 0));
    await issue("advance");
    expect(router.currentRoute.value.path).toBe("/jackpot-demo-draw");
    wrapper.unmount();
  });

  it("ページを受け付けると公開する段階が変わり、公開した段階を添えた「次へ」は受け付ける", async () => {
    const { publishedStep, press, published, wrapper } = await scene(3);
    const first = publishedStep();
    expect(first).toEqual({ screenInstanceId: expect.any(String), pageIndex: 0 });
    await press(first);
    expect(published()).toMatchObject({ index: 1 });
    expect(publishedStep()).toEqual({ ...(first as object), pageIndex: 1 });
    wrapper.unmount();
  });

  it("同じページを見て2回押した「次へ」は、1ページしか進まない", async () => {
    const { publishedStep, press, published, wrapper } = await scene(3);
    const seen = publishedStep();
    await press(seen);
    await press(seen);
    expect(published()).toMatchObject({ index: 1 });
    wrapper.unmount();
  });

  it("画面を離れると公開していた状態を片付ける", async () => {
    const { published, wrapper } = await scene(2);
    wrapper.unmount();
    await tick(4000);
    expect(published() ?? null).toBeNull();
  });
});
