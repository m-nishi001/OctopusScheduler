import { injectable, inject } from "tsyringe";
import type { Prize } from "../prize/prize";
import { MathRandomProvider } from "../common/math-random-provider";
import { resolvePrizeRank } from "../prize/prize-rank";
import { AUTO_KAKUHEN_PLAN, usableKakuhenTimings } from "./kakuhen-plan";
import type { KakuhenPlan } from "./kakuhen-plan";

/** 確変の準備。確変にする回を決める。確変対応ONの景品を取り置き、確変の回に当てる。 */
@injectable()
export class PrizeReservationService {
  private rand: MathRandomProvider;

  constructor(@inject(MathRandomProvider) rand: MathRandomProvider) {
    this.rand = rand;
  }

  /**
   * 確変にする回（何回目の抽選か。1始まり、小さい順）を決める。
   * おまかせ（既定）は、2回目〜最後の回を `kakuhenCount`（確変対応ONの景品の数）個の区間に均等に分け、各区間から1回ずつ選ぶ（序盤から終盤へ分散する）。
   * 1回目は、全回が確変のときだけ使う。連続した回は、避けられる数なら避ける。
   * 回数が景品の数以上なら全部の回（景品の数まで）。指定（fixed）は指定した回（範囲外は除く）で、`kakuhenCount` は使わない。
   * `kakuhenCount` を省くと2回。
   */
  calculateKakuhenTimings(totalPrizes: number, plan: KakuhenPlan = AUTO_KAKUHEN_PLAN, kakuhenCount = 2): number[] {
    if (plan.mode === "none") return [];
    if (plan.mode === "fixed") return usableKakuhenTimings(plan.fixedTimings, totalPrizes);
    const total = Math.max(0, Math.floor(totalPrizes));
    const count = Math.min(Math.max(0, Math.floor(kakuhenCount)), total);
    if (count === 0) return [];
    if (count === total) return Array.from({ length: total }, (_, i) => i + 1);
    return this.pickTurns(total, count);
  }

  /**
   * 2〜`total` を `count` 個の区間に均等に分け、各区間から1回ずつ選ぶ（`1 <= count < total`）。
   * 連続を避けられる数（`count <= ceil(poolLen / 2)`）なら、連続しないよう上限を後ろから決めてから前に選ぶ。避けられないときは区間ごとに独立に選ぶ。
   */
  private pickTurns(total: number, count: number): number[] {
    const poolLen = total - 1;
    const lo = (i: number) => 2 + Math.floor((i * poolLen) / count);
    const hi = (i: number) => 2 + Math.floor(((i + 1) * poolLen) / count) - 1;
    const result: number[] = [];
    if (count > Math.ceil(poolLen / 2)) {
      for (let i = 0; i < count; i++) result.push(lo(i) + this.rand.nextInt(hi(i) - lo(i) + 1));
      return result;
    }
    const maxAllowed = new Array<number>(count);
    maxAllowed[count - 1] = hi(count - 1);
    for (let i = count - 2; i >= 0; i--) maxAllowed[i] = Math.min(hi(i), maxAllowed[i + 1] - 2);
    for (let i = 0; i < count; i++) {
      const minChoice = i === 0 ? lo(i) : Math.max(lo(i), result[i - 1] + 2);
      result.push(minChoice + this.rand.nextInt(maxAllowed[i] - minChoice + 1));
    }
    return result;
  }

  private createPool(reservedCount: number, prizes: Prize[]) {
    // sort by prize rank descending (top rank = rarest first)
    const sortedHigh = [...prizes].sort(
      (a, b) => resolvePrizeRank(b.rank) - resolvePrizeRank(a.rank)
    );

    // number to take from each side
    const sideCount = Math.min(
      prizes.length,
      Math.max(1, Math.ceil(reservedCount / 2))
    );
    const topHigh = sortedHigh.slice(0, sideCount);
    const topLow = sortedHigh.slice(-sideCount).reverse();

    // pool: unique union of both sides (preserve order)
    const pool = Array.from(
      new Map([...topHigh, ...topLow].map((p) => [p.id, p])).values()
    );

    return { topHigh, topLow, pool };
  }

  /**
   * Reserve `reservedCount` prizes from `prizes` using a heuristic that prefers
   * higher-ranked items but mixes from different ends. Uses RandomProvider for
   * all randomness so behavior can be deterministic in tests.
   */
  reservePrizes(reservedCount: number, prizes: Prize[]): Prize[] {
    if (reservedCount <= 0) return [];
    if (reservedCount >= prizes.length) {
      throw new Error(
        `reservedCount (${reservedCount}) must be less than number of prizes (${prizes.length})`
      );
    }

    const { topHigh, topLow, pool } = this.createPool(reservedCount, prizes);

    const pickPrize = (
      arr: Prize[],
      exclude = new Set<string>(),
      pref = 0
    ): Prize | null => {
      const candidates = arr.filter((p) => !exclude.has(p.id));
      if (candidates.length === 0) return null;
      if (pref === 0) return candidates[this.rand.nextInt(candidates.length)];
      const ranks = candidates.map((p) => resolvePrizeRank(p.rank));
      const target = pref > 0 ? Math.max(...ranks) : Math.min(...ranks);
      const filtered = candidates.filter(
        (p) => resolvePrizeRank(p.rank) === target
      );
      return filtered[this.rand.nextInt(filtered.length)];
    };

    const pickHighFirst = this.rand.next() < 0.5;
    const sequence: { arr: Prize[]; pref: number }[] = [
      { arr: pickHighFirst ? topHigh : topLow, pref: pickHighFirst ? 1 : -1 },
      { arr: pickHighFirst ? topLow : topHigh, pref: pickHighFirst ? -1 : 1 },
      { arr: pool, pref: 0 },
      { arr: prizes, pref: 0 },
    ];

    const chosenIds = new Set<string>();
    const result: Prize[] = [];

    while (result.length < reservedCount) {
      let picked: Prize | null = null;
      for (const s of sequence) {
        picked = pickPrize(s.arr, chosenIds, s.pref);
        if (picked) break;
      }
      if (!picked) break;
      result.push(picked);
      chosenIds.add(picked.id);
    }

    return result.map((p) => ({ ...p }));
  }
}
