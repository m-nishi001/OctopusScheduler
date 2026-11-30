import { afterEach, describe, expect, it, vi } from "vitest";

function fakeStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

/** メモリ上の保持を持ち越さないよう、毎回読み込み直す(再読み込みに相当する)。 */
async function load() {
  vi.resetModules();
  return import("./session-token-store");
}

afterEach(() => vi.unstubAllGlobals());

describe("session-token-store", () => {
  it("トークンは sessionStorage にだけ残り、再読み込みしても読める。null で消える", async () => {
    const session = fakeStorage();
    const local = fakeStorage();
    vi.stubGlobal("sessionStorage", session);
    vi.stubGlobal("localStorage", local);
    (await load()).setSessionToken("tok");
    expect([...session.map]).toEqual([["octopus-session-token", "tok"]]);
    expect(local.map.size).toBe(0);
    const reloaded = await load();
    expect(reloaded.getSessionToken()).toBe("tok");
    reloaded.setSessionToken(null);
    expect(session.map.size).toBe(0);
  });

  it("sessionStorage が使えなくても、メモリ上で保持する", async () => {
    const blocked = () => {
      throw new Error("SecurityError");
    };
    vi.stubGlobal("sessionStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
    const store = await load();
    expect(store.getSessionToken()).toBeNull();
    store.setSessionToken("tok");
    expect(store.getSessionToken()).toBe("tok");
  });
});
