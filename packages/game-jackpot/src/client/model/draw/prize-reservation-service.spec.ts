import { describe, it, expect } from "vitest";
import { PrizeReservationService } from "./prize-reservation-service";
import { MockRandom } from "./test-utils";

describe("PrizeReservationService", () => {
  /** calculateKakuhenTimings（おまかせ）は、1〜景品の数から、確変の回数ぶんを重複なく小さい順で返す。 */
  it("calculateKakuhenTimings in auto mode returns distinct sorted turns within 1..totalPrizes", () => {
    for (const values of [[0], [0.999999], [0.5], [0.13, 0.87, 0.41, 0.66, 0.02]]) {
      const s = new PrizeReservationService(new MockRandom(values) as any);
      for (const total of [0, 1, 2, 5, 10, 34]) {
        for (const count of [0, 1, 2, 3, total, total + 5]) {
          const turns = s.calculateKakuhenTimings(total, undefined, count);
          expect(turns).toHaveLength(Math.min(count, total));
          expect(new Set(turns).size).toBe(turns.length);
          expect(turns).toEqual([...turns].sort((a, b) => a - b));
          for (const t of turns) expect(Number.isInteger(t) && t >= 1 && t <= total, `${total}件の${t}回目`).toBe(true);
        }
      }
    }
  });

  it("calculateKakuhenTimings in auto mode places one turn per section according to the random values", () => {
    const run = (values: number[], total = 10, count = 2) => new PrizeReservationService(new MockRandom(values) as any).calculateKakuhenTimings(total, undefined, count);
    expect(run([0])).toEqual([2, 6]);
    expect(run([0.999999])).toEqual([5, 10]);
    expect(run([0.5])).toEqual([4, 8]);
    expect(run([0], 2, 1)).toEqual([2]);
    expect(run([0], 4, 2)).toEqual([2, 4]);
  });

  it("calculateKakuhenTimings in auto mode excludes the first turn unless every turn is kakuhen", () => {
    for (const values of [[0], [0.999999], [0.5], [0.13, 0.87, 0.41, 0.66, 0.02]]) {
      const s = new PrizeReservationService(new MockRandom(values) as any);
      for (let total = 1; total <= 20; total++) {
        for (let count = 1; count <= total; count++) {
          const turns = s.calculateKakuhenTimings(total, undefined, count);
          if (count === total) expect(turns).toEqual(Array.from({ length: total }, (_, i) => i + 1));
          else expect(turns, `${total}件の${count}回`).not.toContain(1);
        }
      }
    }
  });

  it("calculateKakuhenTimings in auto mode avoids consecutive turns when possible", () => {
    let seed = 12345;
    const pseudo = Array.from({ length: 100 }, () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648));
    for (const values of [[0], [0.999999], [0.5], pseudo]) {
      const s = new PrizeReservationService(new MockRandom(values) as any);
      for (let total = 2; total <= 30; total++) {
        for (let count = 1; count <= Math.ceil((total - 1) / 2) && count < total; count++) {
          const turns = s.calculateKakuhenTimings(total, undefined, count);
          for (let i = 1; i < turns.length; i++) expect(turns[i] - turns[i - 1], `${total}件の${count}回 ${turns}`).toBeGreaterThanOrEqual(2);
        }
      }
    }
  });

  it("calculateKakuhenTimings in auto mode spreads turns over sections", () => {
    for (const values of [[0], [0.999999], [0.5], [0.3, 0.9, 0.1]]) {
      const turns = new PrizeReservationService(new MockRandom(values) as any).calculateKakuhenTimings(10, undefined, 3);
      expect(turns[0]).toBeGreaterThanOrEqual(2);
      expect(turns[0]).toBeLessThanOrEqual(4);
      expect(turns[1]).toBeGreaterThanOrEqual(5);
      expect(turns[1]).toBeLessThanOrEqual(7);
      expect(turns[2]).toBeGreaterThanOrEqual(8);
      expect(turns[2]).toBeLessThanOrEqual(10);
    }
  });

  it("calculateKakuhenTimings in auto mode still returns distinct sorted turns when consecutive turns are unavoidable", () => {
    for (const values of [[0], [0.999999], [0.5]]) {
      const s = new PrizeReservationService(new MockRandom(values) as any);
      expect(s.calculateKakuhenTimings(3, undefined, 2)).toEqual([2, 3]);
      expect(s.calculateKakuhenTimings(5, undefined, 4)).toEqual([2, 3, 4, 5]);
    }
  });

  it("calculateKakuhenTimings in fixed mode uses the given turns (in range) and ignores the count", () => {
    const s = new PrizeReservationService(new MockRandom([0]) as any);
    expect(s.calculateKakuhenTimings(5, { mode: "fixed", fixedTimings: [4, 2, 9] }, 1)).toEqual([2, 4]);
  });

  /**
   * reservePrizesメソッドが正しい数を選択し、reservedCount >= prizes.lengthのときにエラーを投げることをテストする。
   * 期待値: 長さが2で、IDが重複しない。4でエラーが投げられる。
   */
  it("reservePrizes picks the correct number and throws when reservedCount >= prizes.length", () => {
    const rand = new MockRandom([0.0, 0.4, 0.6, 0.2]);
    const svc = new PrizeReservationService(rand as any);
    const prizes = [
      { id: "p1", rank: 5 },
      { id: "p2", rank: 3 },
      { id: "p3", rank: 1 },
      { id: "p4", rank: 2 },
    ];
    const res = svc.reservePrizes(2, prizes as any);
    expect(res.length).toBe(2);
    // should not duplicate ids
    expect(new Set(res.map((r) => r.id)).size).toBe(2);

    expect(() => svc.reservePrizes(4, prizes as any)).toThrow();
  });

  /**
   * 2件取り置くときは、景品ランクが最も高い景品と最も低い景品の両端から1件ずつ選ぶ。
   */
  it("reservePrizes takes the top-rank and the lowest-rank prize when reserving two", () => {
    for (const seq of [[0.0], [0.9]]) {
      const svc = new PrizeReservationService(new MockRandom(seq) as any);
      const prizes = [
        { id: "p1", rank: 5 },
        { id: "p2", rank: 3 },
        { id: "p3", rank: 1 },
        { id: "p4", rank: 2 },
      ];
      const res = svc.reservePrizes(2, prizes as any);
      expect(res.map((r) => r.id).sort()).toEqual(["p1", "p3"]);
    }
  });

  /**
   * rank未設定(legacy相当)の景品が混在していてもデフォルト値扱いで
   * 例外なく予約できることをテストする。
   */
  it("reservePrizes tolerates prizes with an unset rank", () => {
    const rand = new MockRandom([0.1, 0.3]);
    const svc = new PrizeReservationService(rand as any);
    const prizes = [
      { id: "p1", rank: 5 },
      { id: "p2" },
      { id: "p3", rank: 2 },
    ];
    const res = svc.reservePrizes(1, prizes as any);
    expect(res.length).toBe(1);
  });
});
