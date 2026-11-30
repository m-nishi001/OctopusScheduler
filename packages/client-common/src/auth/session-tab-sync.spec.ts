import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("session-tab-sync", () => {
  it("LOGOUT とトークンを送り、受け取った LOGOUT だけを渡す", async () => {
    const sent: unknown[] = [];
    let listener: (e: { data: unknown }) => void = () => undefined;
    vi.stubGlobal(
      "BroadcastChannel",
      class {
        postMessage(message: unknown) {
          sent.push(message);
        }
        addEventListener(_type: string, fn: typeof listener) {
          listener = fn;
        }
      }
    );
    const { announceLogout, onLogoutAnnounced } = await import("./session-tab-sync");
    const received: string[] = [];
    onLogoutAnnounced((token) => received.push(token));
    announceLogout("t1");
    expect(sent).toEqual([{ type: "LOGOUT", token: "t1" }]);
    listener({ data: { type: "LOGOUT", token: "t2" } });
    listener({ data: { type: "OTHER", token: "t3" } });
    listener({ data: null });
    expect(received).toEqual(["t2"]);
  });

  it("BroadcastChannel が無い環境では何もしない", async () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    const { announceLogout, onLogoutAnnounced } = await import("./session-tab-sync");
    expect(() => {
      onLogoutAnnounced(() => undefined);
      announceLogout("t");
    }).not.toThrow();
  });
});
