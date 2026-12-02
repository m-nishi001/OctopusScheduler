import { describe, it, expect } from "vitest";
import { DEFAULT_SHOW_PRIZE_NAME, parseShowPrizeName } from "./show-prize-name";

describe("parseShowPrizeName（保存された画面設定から、当選発表で景品名を出すかを取り出す）", () => {
  it("設定が無い・形が違う・boolean 以外のときは既定(出す)", () => {
    expect(DEFAULT_SHOW_PRIZE_NAME).toBe(true);
    for (const settings of [null, undefined, "x", 3, {}, { showPrizeName: null }, { showPrizeName: "false" }, { showPrizeName: 0 }, { showPrizeName: {} }]) {
      expect(parseShowPrizeName(settings)).toBe(true);
    }
  });

  it("保存された true / false をそのまま取り出す", () => {
    expect(parseShowPrizeName({ showPrizeName: true })).toBe(true);
    expect(parseShowPrizeName({ showPrizeName: false })).toBe(false);
  });
});
