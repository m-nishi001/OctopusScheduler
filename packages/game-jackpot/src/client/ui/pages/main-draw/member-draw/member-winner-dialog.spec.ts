import "reflect-metadata";
import { describe, it, expect } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import MemberWinnerDialog from "./member-winner-dialog.vue";

const mountDialog = (props: Record<string, unknown>) =>
  mount(MemberWinnerDialog, {
    props: { visible: true, title: "山田 太郎", ...props } as any,
    global: { stubs: { teleport: true } },
  });

describe("member-winner-dialog", () => {
  it("visible が false のときは描画しない", () => {
    const w = mountDialog({ visible: false });
    expect(w.find("[data-testid=member-winner-dialog]").exists()).toBe(false);
  });

  it("タイトルと画像を表示する", () => {
    const w = mountDialog({ imageUrl: "blob:test-image" });
    expect(w.get("[data-testid=member-winner-name]").text()).toBe("山田 太郎");
    const img = w.get(".dialog-image-wrap img.modal-image");
    expect(img.attributes("src")).toBe("blob:test-image");
    expect(w.find(".dialog-image-frame > img.modal-image").exists()).toBe(true);
  });

  const loadImage = async (w: ReturnType<typeof mountDialog>, nw: number, nh: number) => {
    const el = w.get("img.modal-image").element as HTMLImageElement;
    Object.defineProperty(el, "naturalWidth", { value: nw, configurable: true });
    Object.defineProperty(el, "naturalHeight", { value: nh, configurable: true });
    await w.get("img.modal-image").trigger("load");
  };
  const ratioOf = (w: ReturnType<typeof mountDialog>) =>
    (w.get(".dialog-image-frame").element as HTMLElement).style.getPropertyValue("--img-ratio");

  it("画像の読み込みで --img-ratio が自然な縦横比になり、非表示でリセットされる", async () => {
    const w = mountDialog({ imageUrl: "blob:a" });
    expect(ratioOf(w)).toBe("1");
    await loadImage(w, 800, 400);
    expect(ratioOf(w)).toBe("2");
    await w.setProps({ visible: false });
    await w.setProps({ visible: true });
    expect(ratioOf(w)).toBe("1");
  });

  it("imageUrl が変わると --img-ratio は 1 に戻る", async () => {
    const w = mountDialog({ imageUrl: "blob:a" });
    await loadImage(w, 800, 400);
    expect(ratioOf(w)).toBe("2");
    await w.setProps({ imageUrl: "blob:b" });
    expect(ratioOf(w)).toBe("1");
  });

  it("imageUrl が空なら画像枠を出さず、タイトルと次へボタンは表示する", () => {
    const w = mountDialog({ imageUrl: "" });
    expect(w.find(".dialog-image-wrap").exists()).toBe(false);
    expect(w.get("[data-testid=member-winner-name]").text()).toBe("山田 太郎");
    expect(w.get("button.jp-button").text()).toBe("次へ");
  });

  it("表示で shown、非表示で closed を emit する", async () => {
    const w = mountDialog({ visible: false });
    await w.setProps({ visible: true });
    await nextTick();
    await nextTick();
    expect(w.emitted("shown")).toHaveLength(1);
    await w.setProps({ visible: false });
    expect(w.emitted("closed")).toHaveLength(1);
    w.unmount();
  });
});
