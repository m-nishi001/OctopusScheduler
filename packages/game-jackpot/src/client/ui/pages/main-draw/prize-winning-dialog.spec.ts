import "reflect-metadata";
import { describe, it, expect, beforeAll } from "vitest";
import { container } from "tsyringe";
import { JackpotRepository } from "@model/jackpot-repository";
import { mount } from "@vue/test-utils";
import PrizeWinningDialog from "./prize-winning-dialog.vue";

const mountDialog = (prize: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  mount(PrizeWinningDialog, {
    props: { title: "景品当選", prize, ...extra },
    global: { stubs: { teleport: true } },
  });

describe("prize-winning-dialog", () => {
  beforeAll(() => {
    container.registerInstance(JackpotRepository, { blobOf: async () => null } as any);
  });

  /** 画像が未設定の賞品でも、当たった賞品名が必ず表示されること(黒い画面+見出しだけにならない)。 */
  it("画像なしの賞品でも賞品名を表示する", () => {
    const w = mountDialog({ id: "p1", name: "特賞 ハワイ旅行", order: 1 });
    expect(w.get("[data-testid=prize-winning-name]").text()).toBe("特賞 ハワイ旅行");
  });

  it("景品名表示を OFF にすると、賞品名の要素を出さない", () => {
    const w = mountDialog({ id: "p1", name: "特賞 ハワイ旅行", order: 1 }, { showPrizeName: false });
    expect(w.find("[data-testid=prize-winning-name]").exists()).toBe(false);
    expect(w.text()).not.toContain("特賞 ハワイ旅行");
  });

  it("極端に長い賞品名でも折り返せるクラスを持つ", () => {
    const w = mountDialog({ id: "p1", name: "あ".repeat(200), order: 1 });
    expect(w.get(".prize-name").text()).toHaveLength(200);
  });
});
