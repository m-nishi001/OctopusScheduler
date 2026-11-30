import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserDeviceStore } from "../device-store";

function fakeStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("createBrowserDeviceStore", () => {
  it("既定の保存先は sessionStorage で、localStorage には書かない", () => {
    const session = fakeStorage();
    const local = fakeStorage();
    vi.stubGlobal("sessionStorage", session);
    vi.stubGlobal("localStorage", local);
    createBrowserDeviceStore().set("octopus.session.client", "{}");
    expect(session.map.get("octopus.session.client")).toBe("{}");
    expect(local.map.size).toBe(0);
  });

  it("書き込めない保存先でも例外にしない", () => {
    const blocked = () => {
      throw new Error("QuotaExceededError");
    };
    vi.stubGlobal("sessionStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
    const store = createBrowserDeviceStore();
    expect(() => store.set("k", "v")).not.toThrow();
    expect(store.get("k")).toBe("v");
  });
});
