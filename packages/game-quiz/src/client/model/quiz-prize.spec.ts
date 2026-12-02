import { describe, expect, it } from "vitest";
import { hasPrize } from "./quiz";

const none = { prizeName: null, prizeImage: null, prizeBgm: null };

describe("hasPrize: 景品が設定されているか", () => {
  it("景品名・景品画像・景品BGMがすべて空なら、景品なし(設定そのものが無い場合も)", () => {
    expect(hasPrize(null)).toBe(false);
    expect(hasPrize({})).toBe(false);
    expect(hasPrize({ settings: none })).toBe(false);
    expect(hasPrize({ settings: { ...none, prizeName: "  " } })).toBe(false);
  });

  it("どれか1つでもあれば、景品あり", () => {
    expect(hasPrize({ settings: { ...none, prizeName: "お菓子" } })).toBe(true);
    expect(hasPrize({ settings: { ...none, prizeImage: new Blob(["x"]) } })).toBe(true);
    expect(hasPrize({ settings: { ...none, prizeBgm: new Blob(["x"]) } })).toBe(true);
  });

  it("端末にまだ届いていない画像・BGMも、設定されていると数える。景品以外のファイルは数えない", () => {
    expect(hasPrize({ settings: none, unloaded: { prizeImage: "a.png" } })).toBe(true);
    expect(hasPrize({ settings: none, unloaded: { prizeBgm: "a.mp3" } })).toBe(true);
    expect(hasPrize({ settings: none, unloaded: { rankingBgm: "a.mp3" } })).toBe(false);
  });
});
