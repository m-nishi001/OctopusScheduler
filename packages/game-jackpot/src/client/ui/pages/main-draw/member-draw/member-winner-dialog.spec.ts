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
    const img = w.get(".dialog-image-wrap > img.modal-image");
    expect(img.attributes("src")).toBe("blob:test-image");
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
