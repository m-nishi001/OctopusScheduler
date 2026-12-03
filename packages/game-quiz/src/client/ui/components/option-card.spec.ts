import { afterEach, describe, expect, it } from "vitest";
import { createApp, nextTick } from "vue";
import type { App } from "vue";
import OptionCard from "./option-card.vue";

let app: App | undefined;
let host: HTMLElement | undefined;

async function mountCard(props: Record<string, unknown>) {
  host = document.createElement("div");
  document.body.appendChild(host);
  app = createApp(OptionCard, { index: 0, ...props });
  app.mount(host);
  await nextTick();
  return host;
}

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
});

const opt = (text: string) => ({ no: 1, text });

describe("OptionCard", () => {
  it("large + 画像あり: 2つのクラスが付き、文言は1つだけ描画される", async () => {
    const el = await mountCard({ option: { ...opt("正解"), imageUrl: "data:image/png;base64,AAAA" }, variant: "large" });
    const card = el.querySelector(".option-card");
    expect(card?.classList.contains("option-card--large")).toBe(true);
    expect(card?.classList.contains("option-card--with-image")).toBe(true);
    expect(el.querySelectorAll(".option-text")).toHaveLength(1);
  });

  it("large + 画像なし: with-image が付かず、文言は1つだけ", async () => {
    const el = await mountCard({ option: opt("正解"), variant: "large" });
    const card = el.querySelector(".option-card");
    expect(card?.classList.contains("option-card--large")).toBe(true);
    expect(card?.classList.contains("option-card--with-image")).toBe(false);
    expect(el.querySelectorAll(".option-text")).toHaveLength(1);
  });

  it("variant 未指定では option-card--large が付かない", async () => {
    const el = await mountCard({ option: opt("正解") });
    expect(el.querySelector(".option-card")?.classList.contains("option-card--large")).toBe(false);
  });

  it.each([
    ["あ".repeat(10), "size-short"],
    ["あ".repeat(11), "size-medium"],
    ["あ".repeat(20), "size-medium"],
    ["あ".repeat(21), "size-long"],
  ])("文字数に応じた段階クラス(%#)", async (text, cls) => {
    const el = await mountCard({ option: opt(text) });
    expect(el.querySelector(".option-text")?.classList.contains(cls)).toBe(true);
  });

  it("レイアウト確定前(clientHeight/Width が 0)は --option-fit を縮めない", async () => {
    const proto = HTMLElement.prototype;
    const sh = Object.getOwnPropertyDescriptor(proto, "scrollHeight");
    Object.defineProperty(proto, "scrollHeight", { configurable: true, get: () => 500 });
    try {
      const el = await mountCard({ option: opt("正解") });
      const fit = (el.querySelector(".option-text") as HTMLElement).style.getPropertyValue("--option-fit");
      expect(fit).toBe("");
    } finally {
      if (sh) Object.defineProperty(proto, "scrollHeight", sh);
      else delete (proto as unknown as Record<string, unknown>).scrollHeight;
    }
  });
});
