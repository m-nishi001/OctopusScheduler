import { describe, expect, it, vi } from "vitest";
import { createEligibilityLoader } from "./event-host";

describe("createEligibilityLoader", () => {
  it("サーバーの最新を読む(控えより優先)", async () => {
    const latest = new Map([["a", { eligible: false }]]);
    const readExtras = vi.fn(async () => new Map([["a", { eligible: true }]]));
    const loader = createEligibilityLoader({ readLatestExtras: async () => ({ version: "v2", data: latest }), readExtras } as never);
    expect(await loader()).toBe(latest);
    expect(readExtras).not.toHaveBeenCalled();
  });

  it("サーバーから読めないときは端末の控えを使う", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const cached = new Map([["a", { eligible: true }]]);
    const loader = createEligibilityLoader({
      readLatestExtras: async () => {
        throw new Error("offline");
      },
      readExtras: async () => cached,
    } as never);
    expect(await loader()).toBe(cached);
  });
});
