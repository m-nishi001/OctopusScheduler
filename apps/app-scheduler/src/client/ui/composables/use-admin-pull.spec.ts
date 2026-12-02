import "reflect-metadata";
import { afterEach, describe, expect, it, vi } from "vitest";
import { container } from "tsyringe";
import { AssetRepository } from "@model/asset/asset-repository";
import { AppEventRepository } from "@model/app-event/app-event-repository";
import { startAdminPull, stopAdminPull, useAdminPull } from "./use-admin-pull";

afterEach(() => {
  stopAdminPull();
  vi.restoreAllMocks();
});

describe("useAdminPull", () => {
  it("始めると素材と予定イベントを取り込み、失敗は failed に出て、再試行で消える", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const pull = vi.fn(async () => undefined);
    const refresh = vi.fn(async () => undefined);
    pull.mockRejectedValueOnce(new Error("offline"));
    container.registerInstance(AssetRepository, { pull } as never);
    container.registerInstance(AppEventRepository, { refresh } as never);
    const state = useAdminPull();
    expect(state.failed.value).toBe(false);
    startAdminPull();
    startAdminPull(); // 二重には始めない
    await vi.waitFor(() => expect(state.failed.value).toBe(true));
    expect(pull).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    await state.retry();
    expect(state.failed.value).toBe(false);
  });
});
