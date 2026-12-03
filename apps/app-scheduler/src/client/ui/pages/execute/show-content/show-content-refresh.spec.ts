import "reflect-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { container } from "tsyringe";
import { createMemoryHistory, createRouter } from "vue-router";
import { hostDataBus } from "@octopus/composables";
import { AssetSource } from "../../../../control/media/asset-source";
import { VideoOutput } from "../../../../control/media/video-output";
import ShowImage from "./show-image.vue";
import ShowVideo from "./show-video.vue";

/** ホストのデータ最新化(assets)で、単発の画像・動画が最新の素材に追従する。 */
let blob: Blob;
let ensure: ReturnType<typeof vi.fn>;
let created: number;
const revoked: string[] = [];

beforeEach(() => {
  blob = new Blob(["aaa"], { type: "image/png" });
  ensure = vi.fn(async () => blob);
  created = 0;
  revoked.length = 0;
  container.clearInstances();
  container.register(AssetSource, { useValue: { ensure } as never });
  container.register(VideoOutput, { useValue: { attach: vi.fn(), detach: vi.fn() } as never });
  vi.stubGlobal("URL", { ...URL, createObjectURL: () => `blob:${++created}`, revokeObjectURL: (u: string) => void revoked.push(u) });
});
afterEach(() => vi.unstubAllGlobals());

async function open(component: unknown, path: string) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path, component: component as never }] });
  await router.push(path.replace(":id", "x"));
  await router.isReady();
  const wrapper = mount(component as never, { global: { plugins: [router] } });
  await flushPromises();
  return wrapper;
}

describe("show-image: assets の更新", () => {
  it("読み直して画像を差し替え、置き換えた URL を解放する。離れたら購読を外す", async () => {
    const wrapper = await open(ShowImage, "/image/:id");
    expect(wrapper.find("img").attributes("src")).toBe("blob:1");

    hostDataBus.emit("dataUpdated", ["assets"]);
    await flushPromises();
    expect(wrapper.find("img").attributes("src")).toBe("blob:2");
    expect(revoked).toEqual(["blob:1"]);

    hostDataBus.emit("dataUpdated", ["members"]);
    await flushPromises();
    expect(ensure).toHaveBeenCalledTimes(2);

    wrapper.unmount();
    expect(revoked).toEqual(["blob:1", "blob:2"]);
    hostDataBus.emit("dataUpdated", ["assets"]);
    await flushPromises();
    expect(ensure).toHaveBeenCalledTimes(2);
  });
});

describe("show-video: assets の更新", () => {
  it("素材が同じなら再生を作り直さず、変わったときだけ差し替えて古い URL を解放する", async () => {
    const wrapper = await open(ShowVideo, "/video/:id");
    expect(wrapper.find("video").attributes("src")).toBe("blob:1");

    blob = new Blob(["aaa"], { type: "image/png" }); // 別の Blob でも中身(大きさ・種類)が同じ
    hostDataBus.emit("dataUpdated", ["assets"]);
    await flushPromises();
    expect(wrapper.find("video").attributes("src")).toBe("blob:1");
    expect(created).toBe(1);

    blob = new Blob(["aaaa"], { type: "image/png" });
    hostDataBus.emit("dataUpdated", ["assets"]);
    await flushPromises();
    expect(wrapper.find("video").attributes("src")).toBe("blob:2");
    expect(revoked).toEqual(["blob:1"]);
    wrapper.unmount();
  });
});
