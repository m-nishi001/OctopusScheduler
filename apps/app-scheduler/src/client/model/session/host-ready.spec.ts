import { describe, expect, it } from "vitest";
import { buildSessionSlice, readHostReady } from "./host-ready";

describe("host-ready", () => {
  it("画面と準備状態を1つの状態にまとめる", () => {
    expect(buildSessionSlice("/a", false)).toEqual({ path: "/a", ready: false });
  });
  it("ready が false と明示されたときだけ準備中", () => {
    expect(readHostReady({ session: { path: "/", ready: false } })).toBe(false);
    expect(readHostReady({ session: { path: "/", ready: true } })).toBe(true);
  });
  it("未公開・形が違う場合は準備完了として扱う", () => {
    expect(readHostReady(undefined)).toBe(true);
    expect(readHostReady({})).toBe(true);
    expect(readHostReady({ session: { path: "/" } })).toBe(true);
    expect(readHostReady({ session: "x" })).toBe(true);
  });
});
