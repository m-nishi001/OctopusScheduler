import { afterEach, describe, expect, it, vi } from "vitest";
import { purgeLegacyLocalStorage } from "./client-storage-cleanup";

function fakeStorage(entries: Record<string, string>) {
  const map = new Map(Object.entries(entries));
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (key: string) => void map.delete(key),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("purgeLegacyLocalStorage", () => {
  it("旧キーをすべて消し、ほかのキーは残す", () => {
    const storage = fakeStorage({
      "octopus-session-token": "t",
      "media-panel.fadeSec": "3",
      "jackpot-game-members-json": "[]",
      "octopus.session.host": "{}",
      "octopus.session.client": "{}",
      "octopus.host.event:s1": "{}",
      "octopus.entry:m1:s1:k": "0",
      "octopus.quiz.answer:m1:s1:r": "1",
      "other-app": "keep",
      "octopus-other": "keep",
    });
    vi.stubGlobal("localStorage", storage);
    purgeLegacyLocalStorage();
    expect([...storage.map.keys()]).toEqual(["other-app", "octopus-other"]);
  });

  it("localStorage が無い・使えない環境でも例外にしない", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(() => purgeLegacyLocalStorage()).not.toThrow();
    vi.stubGlobal("localStorage", {
      get length(): number {
        throw new Error("SecurityError");
      },
    });
    expect(() => purgeLegacyLocalStorage()).not.toThrow();
  });
});
