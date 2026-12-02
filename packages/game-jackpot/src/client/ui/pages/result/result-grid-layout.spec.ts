import { describe, it, expect } from "vitest";
import { computeResultGridLayout, RESULT_LINE_HEIGHT } from "./result-grid-layout";

/** 画面の大きさと、見出し・注記・余白を除いた一覧の枠。 */
const AREAS = [
  { screen: "1920x1080", width: 1788, height: 820 },
  { screen: "1280x720", width: 1188, height: 500 },
];

describe("computeResultGridLayout", () => {
  for (const { screen, width, height } of AREAS) {
    for (const count of [1, 5, 10, 34, 77, 80]) {
      it(`${screen} で ${count}件の全カードが枠内に収まる`, () => {
        const l = computeResultGridLayout(count, width, height);
        expect(l.cols * l.rows).toBeGreaterThanOrEqual(count);
        expect(l.rows).toBe(Math.ceil(count / l.cols));
        expect(l.rows * l.cardHeight + (l.rows - 1) * l.gap).toBeLessThanOrEqual(height);
        // カードの中身（写真と2行の文字）も、カードの高さに収まる
        const frame = (l.cardPad + l.cardBorder) * 2;
        expect(l.photoSize + frame).toBeLessThanOrEqual(l.cardHeight);
        expect((l.nameSize + l.prizeSize) * RESULT_LINE_HEIGHT + frame).toBeLessThanOrEqual(l.cardHeight);
        // 読める大きさを保つ
        expect(l.nameSize).toBeGreaterThanOrEqual(9);
        expect(l.photoSize).toBeGreaterThanOrEqual(16);
      });
    }
  }

  it("件数が多いほど、列を増やしてカードを小さくする", () => {
    const few = computeResultGridLayout(10, 1788, 820);
    const many = computeResultGridLayout(77, 1788, 820);
    expect(many.cols).toBeGreaterThan(few.cols);
    expect(many.cardHeight).toBeLessThan(few.cardHeight);
    expect(many.nameSize).toBeLessThan(few.nameSize);
  });

  it("枠の大きさが0でも、負の値を返さない", () => {
    for (const value of Object.values(computeResultGridLayout(10, 0, 0))) {
      expect(value).toBeGreaterThanOrEqual(0);
    }
  });
});
