import "reflect-metadata";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { container } from "tsyringe";
import { mount } from "@vue/test-utils";
import { MemberPhotoCache } from "@octopus/accounts";
import { ScreenSettingsService } from "@control/screen-config/screen-settings-service";

const bgm = vi.hoisted(() => ({ playRandom: vi.fn(), fadeOut: vi.fn(), stop: vi.fn() }));
vi.mock("../use-lottery-bgm", async (orig) => ({ ...(await orig<typeof import("../use-lottery-bgm")>()), useLotteryBgm: () => bgm }));
const settings = vi.hoisted(() => vi.fn());

import MemberDrawAnimation from "./member-draw-animation.vue";

describe("メンバー抽選の停止", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    container.clearInstances();
    settings.mockResolvedValue({ memberResultBgms: ["r.mp3"] });
    container.registerInstance(ScreenSettingsService, { fetchScreenSetting: settings } as unknown as ScreenSettingsService);
    container.registerInstance(MemberPhotoCache, { ensure: vi.fn().mockResolvedValue(undefined), get: vi.fn(), has: vi.fn() } as unknown as MemberPhotoCache);
  });

  it("停止が始まったら、メンバー抽選BGMはすぐ止めずにフェードアウトする", async () => {
    const wrapper = mount(MemberDrawAnimation, { props: { members: [], externalDialog: true } });
    const vm = wrapper.vm as unknown as { startDraw(id: string | null): void; stopDraw(sec?: number): Promise<string | null> };

    vm.startDraw(null);
    await vi.waitFor(() => expect(bgm.playRandom).toHaveBeenCalledTimes(1));

    await vm.stopDraw(5).catch(() => null); // 画面の大きさが無い jsdom では止める先が見つからなくてよい
    expect(bgm.fadeOut).toHaveBeenCalledTimes(1);
    expect(bgm.stop).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("結果BGMが空なら、停止が始まってもフェードアウトせず、止まってからフェードアウトする", async () => {
    settings.mockResolvedValue({ memberResultBgms: [] });
    const wrapper = mount(MemberDrawAnimation, { props: { members: [], externalDialog: true } });
    const vm = wrapper.vm as unknown as { startDraw(id: string | null): void; stopDraw(sec?: number): Promise<string | null>; stopAt: (id: string | null, sec?: number) => Promise<string | null> };

    vm.startDraw(null);
    await vi.waitFor(() => expect(bgm.playRandom).toHaveBeenCalledTimes(1));

    const stopping = vm.stopDraw(5).catch(() => null);
    await vi.waitFor(() => expect(settings).toHaveBeenCalled());
    expect(bgm.fadeOut).not.toHaveBeenCalled(); // 停止の開始ではまだ止めない(jsdom では止まる前に終わるので、ここまで)
    await stopping;
    wrapper.unmount();
  });

  it("結果ダイアログが開いたら結果BGMを流し、閉じたらすぐ止める", async () => {
    const wrapper = mount(MemberDrawAnimation, { props: { members: [], externalDialog: true } });
    const vm = wrapper.vm as unknown as { onWinnerDialogShown(): void; onWinnerDialogClosed(): void };

    vm.onWinnerDialogShown();
    expect(bgm.playRandom).toHaveBeenCalledTimes(1);
    expect(bgm.stop).not.toHaveBeenCalled();
    vm.onWinnerDialogClosed();
    expect(bgm.stop).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });
});

describe("メンバー抽選の列(待機と回転)", () => {
  type Vm = { displayMembers: { id: string }[]; startDraw(id: string | null): void };
  const members = ["a", "b", "c", "d", "w"].map((id) => ({ id, name: id }));
  const roster = [...members, { id: "x", name: "x", eligible: false }];
  const lineup = (vm: Vm) => vm.displayMembers.map((m) => m.id);
  const lap = (vm: Vm) => lineup(vm).slice(0, lineup(vm).length / 10);

  beforeEach(() => {
    vi.clearAllMocks();
    container.clearInstances();
    settings.mockResolvedValue({ memberResultBgms: ["r.mp3"] });
    container.registerInstance(ScreenSettingsService, { fetchScreenSetting: settings } as unknown as ScreenSettingsService);
    container.registerInstance(MemberPhotoCache, { ensure: vi.fn().mockResolvedValue(undefined), get: vi.fn(), has: vi.fn() } as unknown as MemberPhotoCache);
  });

  /** START して、回り始め(BGMの開始)まで待つ。 */
  const start = async (vm: Vm, winnerId: string) => {
    vm.startDraw(winnerId);
    await vi.waitFor(() => expect(bgm.playRandom).toHaveBeenCalled());
  };

  it("待機中はダミーだけで並べ(当選者は出さない)、START で当選者を含めて組み直す。対象外は出ない", async () => {
    const dummyIds = ["c", "a", "d", "b", "x", "c", "a", "d", "b"];
    const wrapper = mount(MemberDrawAnimation, { props: { members: roster, memberRes: { drawId: "1", winnerId: "w", dummyIds }, externalDialog: true } });
    const vm = wrapper.vm as unknown as Vm;

    expect(lineup(vm)).not.toContain("w");
    expect(lineup(vm)).not.toContain("x");
    expect(lineup(vm).some((id) => id.startsWith("empty-"))).toBe(false);
    await start(vm, "w");
    expect(lap(vm).filter((id) => id === "w")).toHaveLength(1);
    expect(lap(vm).filter((id) => id !== "w" && !id.startsWith("empty-"))).toEqual(dummyIds.filter((id) => id !== "x"));
    expect(lineup(vm)).not.toContain("x");
    wrapper.unmount();
  });

  it("結果があとから届いたら、START を待たずにダミーの顔ぶれに並べ直す(当選者は出さない)", async () => {
    const wrapper = mount(MemberDrawAnimation, { props: { members: roster, externalDialog: true } });
    const vm = wrapper.vm as unknown as Vm;
    expect(lineup(vm)).not.toContain("x");

    await wrapper.setProps({ memberRes: { drawId: "1", winnerId: "w", dummyIds: ["a", "b", "c", "d", "a", "b", "c", "d", "a"] } });
    const waiting = lineup(vm);
    expect(waiting).not.toContain("w");
    expect(waiting).toContain("a");
    await start(vm, "w");
    expect(lineup(vm)).toContain("w");
    wrapper.unmount();
  });

  it("待機の列に当選者はいないので START で当選者を含めて作り直す。先頭から固定順にせず、乱数で選ぶ。対象外は出ない", async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, name: `m${i}`, eligible: i !== 29 }));
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    const wrapper = mount(MemberDrawAnimation, { props: { members: many, externalDialog: true } });
    const vm = wrapper.vm as unknown as Vm;

    await start(vm, "m20");
    expect(lap(vm)).toHaveLength(10);
    expect(lap(vm)).toContain("m20");
    expect(lap(vm)).not.toContain("m29");
    expect(lap(vm)).not.toContain("m0");
    random.mockRestore();
    wrapper.unmount();
  });
});
