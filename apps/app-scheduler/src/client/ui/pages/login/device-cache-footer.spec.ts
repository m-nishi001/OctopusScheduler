import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

const usage = vi.hoisted(() => ({ get: vi.fn() }));
const cache = vi.hoisted(() => ({ clear: vi.fn() }));
const confirm = vi.hoisted(() => vi.fn());

vi.mock("@octopus/client-common/storage/app-indexeddb-manager", () => ({ getStorageUsage: usage.get }));
vi.mock("../../../control/auth/auth-session", () => ({ clearDeviceCache: cache.clear }));
vi.mock("@octopus/ui-kit", () => ({
  UiButton: { props: ["disabled", "loading"], template: '<button :disabled="disabled"><slot /></button>' },
  useConfirm: () => ({ confirm }),
}));

import DeviceCacheFooter from "./device-cache-footer.vue";

beforeEach(() => {
  usage.get.mockReset().mockResolvedValue(3 * 1024 * 1024);
  cache.clear.mockReset().mockResolvedValue(undefined);
  confirm.mockReset();
});

const render = async () => {
  const wrapper = mount(DeviceCacheFooter);
  await flushPromises();
  return wrapper;
};

describe("device-cache-footer", () => {
  it("使用容量を表示し、取れなければ表示しない", async () => {
    expect((await render()).get('[data-testid="storage-usage"]').text()).toContain("3.0 MB");
    usage.get.mockResolvedValue(null);
    expect((await render()).find('[data-testid="storage-usage"]').exists()).toBe(false);
  });

  it("確認で「続ける」を選んだときだけ消し、使用容量を取り直す", async () => {
    const wrapper = await render();
    confirm.mockResolvedValueOnce(false);
    await wrapper.get("button").trigger("click");
    await flushPromises();
    expect(cache.clear).not.toHaveBeenCalled();
    expect(confirm.mock.calls[0][0].message).toBe("この端末に保存した控えを消します。サーバーのデータは消えません。続けますか?");

    confirm.mockResolvedValueOnce(true);
    usage.get.mockResolvedValue(0);
    await wrapper.get("button").trigger("click");
    await flushPromises();
    expect(cache.clear).toHaveBeenCalledOnce();
    expect(wrapper.text()).toContain("0.0 MB");
    expect(wrapper.text()).toContain("キャッシュを削除しました。");
  });

  it("消せなければ、理由を表示する", async () => {
    const wrapper = await render();
    confirm.mockResolvedValue(true);
    cache.clear.mockRejectedValue(new Error("消せませんでした"));
    await wrapper.get("button").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("消せませんでした");
  });
});
