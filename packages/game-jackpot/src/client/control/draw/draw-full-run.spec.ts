import "reflect-metadata";
import { describe, it, expect, vi } from "vitest";
import { createInMemoryDrawApp } from "./in-memory-draw-app";
import type { DrawApplicationService } from "./draw-application-service";
import { AllMembersDrawPool } from "../../model/draw/draw-pool";
import type { DrawPoolProvider } from "../../model/draw/draw-pool";
import { NoEligibleMembersError } from "../../model/errors";
import type { KakuhenPlan } from "../../model/draw/kakuhen-plan";
import { DrawConflictError, NoAvailablePrizesError } from "../../model/errors";
import { CycleSource } from "../../ui/pages/main-draw/cycle-source";

/** 全員・全景品を最後まで引き切る通しの検証（本番と同じ抽選ロジック + メモリ上の保存先）。 */
function build(memberCount: number, prizeCount: number, ranks?: (i: number) => number | undefined, pool: DrawPoolProvider = new AllMembersDrawPool(), kakuhenOn: (i: number) => boolean = () => false) {
  const members = Array.from({ length: memberCount }, (_, i) => ({ id: `m${i}`, name: `M${i}` }));
  const prizes = Array.from({ length: prizeCount }, (_, i) => ({
    id: `p${i}`,
    name: `P${i}`,
    order: i + 1,
    rank: ranks ? ranks(i) : 3,
    kakuhen: kakuhenOn(i),
  }));
  const { app, store } = createInMemoryDrawApp({ members, prizes, pool });
  return {
    service: app,
    store,
    prizes,
    members,
    initializer: { initialize: (target: typeof prizes, plan?: KakuhenPlan) => app.initializeStateIfNeeded(target, plan) },
  };
}

const MEMBER_COUNTS = [1, 2, 3, 5, 10, 50, 300];
const PRIZE_COUNTS = [1, 2, 3, 4, 5, 10, 30, 100];

describe("通し抽選: 人数 × 景品数マトリクス", () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);

  for (const m of MEMBER_COUNTS) {
    for (const p of PRIZE_COUNTS) {
      it(`メンバー${m}人 × 景品${p}件: 例外なく引き切り、重複当選がない`, async () => {
        const { service, store, prizes, initializer } = build(m, p, (i) => (i % 3 === 0 ? 5 : i % 3 === 1 ? 1 : undefined));
        await initializer.initialize(prizes as any);
        const draws = Math.min(m, p);
        const wonMembers = new Set<string>();
        const wonPrizes = new Set<string>();
        for (let i = 0; i < draws; i++) {
          const { result, prizeRes, memberRes } = await service.executeDraw({ memberRequestCount: 10, prizeRequestCount: 8 });
          expect(result.wonMember, `draw ${i}`).toBeTruthy();
          expect(result.wonPrize, `draw ${i}`).toBeTruthy();
          expect(wonMembers.has(result.wonMember!.id), `member dup draw ${i}`).toBe(false);
          expect(wonPrizes.has(result.wonPrize!.id), `prize dup draw ${i}`).toBe(false);
          // アニメーション用の素材: ダミーは本物と重ならず、ダミー同士も重複しない
          expect(prizeRes.dummyPrizeIds).not.toContain(prizeRes.winnerPrizeId);
          // 景品がダミー枠より少ないときだけ、枠を埋めるために重複を許す
          expect(new Set(prizeRes.dummyPrizeIds).size).toBe(
            prizeRes.isKakuhen ? prizeRes.dummyPrizeIds.length : Math.min(prizeRes.dummyPrizeIds.length, p - 1)
          );
          if (prizeRes.isKakuhen && prizeRes.dummyWinnerPrizeId) {
            expect(prizeRes.dummyWinnerPrizeId).not.toBe(prizeRes.winnerPrizeId);
          }
          expect(memberRes.dummyIds).not.toContain(memberRes.winnerId);
          wonMembers.add(result.wonMember!.id);
          wonPrizes.add(result.wonPrize!.id);
        }
        // 確定した件数が引いた回数と一致する(景品 <= メンバーなら全景品が当選済み)
        expect((await store.results()).length).toBe(draws);
      });
    }
  }
});

describe("通し抽選: 異常な入力", () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);

  it("景品0件では確変の予定を作らず(あとから作り直せないため)、明示的なエラーにする。抽選もエラーになる", async () => {
    const { service, store, initializer } = build(0, 0);
    await expect(initializer.initialize([])).rejects.toThrow(NoAvailablePrizesError);
    expect(await store.plan()).toBeNull();
    await expect(service.executeDraw({ memberRequestCount: 10, prizeRequestCount: 8 })).rejects.toThrow();
  });

  it("全員当選後の追加抽選は明示的なエラーになり、結果を壊さない", async () => {
    const { service, store, prizes, initializer } = build(2, 5);
    await initializer.initialize(prizes as any);
    await service.executeDraw({ memberRequestCount: 10, prizeRequestCount: 8 });
    await service.executeDraw({ memberRequestCount: 10, prizeRequestCount: 8 });
    const before = (await store.results()).length;
    await expect(service.executeDraw({ memberRequestCount: 10, prizeRequestCount: 8 })).rejects.toThrow();
    expect((await store.results()).length).toBe(before);
  });
});

describe("通し抽選: 抽選の対象（エントリーした人だけ）", () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);

  const run = async (memberCount: number, prizeCount: number, eligible: string[], draws: number) => {
    const { service, prizes, initializer } = build(memberCount, prizeCount, undefined, { getEligibleMemberIds: async () => eligible });
    await initializer.initialize(prizes as any);
    const out: Array<{ member: string; dummies: string[] }> = [];
    for (let i = 0; i < draws; i++) {
      const { result, memberRes } = await service.executeDraw({ memberRequestCount: 10, prizeRequestCount: 8 });
      out.push({ member: result.wonMember!.id, dummies: memberRes.dummyIds });
    }
    return { out, service };
  };

  it("全員当選するまで、当選者は必ずエントリーした人で、重複せず、リールのダミーも対象の中だけ", async () => {
    const eligible = ["m3", "m7", "m11", "m20", "m42"];
    const { out } = await run(50, 10, eligible, eligible.length);
    expect(out.map((o) => o.member).sort()).toEqual([...eligible].sort());
    for (const o of out) for (const d of o.dummies) expect(eligible).toContain(d);
  });

  it("対象の人数より景品が多くても、対象の全員が当選したら明示的なエラーになり、結果を壊さない", async () => {
    const eligible = ["m1", "m2"];
    const { service } = await run(10, 6, eligible, 2);
    await expect(service.executeDraw({ memberRequestCount: 10, prizeRequestCount: 8 })).rejects.toThrow(NoEligibleMembersError);
  });

  it("エントリーした人が1人でも、その人が当選する（リールのダミーは重複して埋める）", async () => {
    const { out } = await run(30, 5, ["m9"], 1);
    expect(out[0].member).toBe("m9");
    expect(out[0].dummies.every((d) => d === "m9" || d === undefined)).toBe(true);
  });

  it("エントリー者が大勢でも（300人中200人）、当選者は常に対象の中", async () => {
    const eligible = Array.from({ length: 200 }, (_, i) => `m${i * 1}`);
    const { out } = await run(300, 40, eligible, 40);
    for (const o of out) expect(eligible).toContain(o.member);
    expect(new Set(out.map((o) => o.member)).size).toBe(40);
  });
});

describe("通し抽選: 終了の判定(景品 > メンバー でも終わる)", () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);

  /** 進行役と同じ手順: 終了でない限り抽選する。終了までの抽選回数と終了の理由を返す。 */
  const runUntilEnd = async (service: DrawApplicationService, limit = 1000) => {
    let draws = 0;
    for (;;) {
      const progress = await service.getDrawProgress();
      if (progress.endReason) return { draws, progress };
      if (draws >= limit) throw new Error("終了しない");
      await service.executeDraw({ memberRequestCount: 10, prizeRequestCount: 8 });
      draws++;
    }
  };

  for (const m of [1, 2, 4, 5, 10]) {
    for (const p of [1, 3, 4, 5, 10, 30]) {
      it(`メンバー${m}人 × 景品${p}件: ${Math.min(m, p)}回で、例外なく終了する(理由: ${p <= m ? "景品" : "メンバー"})`, async () => {
        const { service, prizes, initializer } = build(m, p);
        await initializer.initialize(prizes as any);
        const { draws, progress } = await runUntilEnd(service);
        expect(draws).toBe(Math.min(m, p));
        expect(progress.endReason).toBe(p <= m ? "prizes" : "members");
        expect(progress.remainingMembers).toBe(Math.max(0, m - draws));
      });
    }
  }

  it("メンバー4人 × 景品10件(今回の不具合): 4人目の後は、景品が残っていても終了(メンバー)になり、続けて抽選しない", async () => {
    const { service, prizes, initializer } = build(4, 10);
    await initializer.initialize(prizes as any);
    const { draws, progress } = await runUntilEnd(service);
    expect(draws).toBe(4);
    expect(progress).toMatchObject({ endReason: "members", remainingMembers: 0 });
    expect(progress.remainingPrizes).toBeGreaterThan(0);
  });

  it("抽選の対象を絞っていれば、対象の人数で終わる(エントリー3人 × 景品10件 → 3回)", async () => {
    const { service, prizes, initializer } = build(50, 10, undefined, { getEligibleMemberIds: async () => ["m1", "m2", "m3"] });
    await initializer.initialize(prizes as any);
    const { draws, progress } = await runUntilEnd(service);
    expect(draws).toBe(3);
    expect(progress.endReason).toBe("members");
  });

  it("対象の一覧を取得できないときは、終了と見なさず例外のまま(誤って抽選を終わらせない)", async () => {
    const { service, prizes, initializer } = build(4, 10, undefined, {
      getEligibleMemberIds: async () => Promise.reject(new Error("一覧を取得できません")),
    });
    await initializer.initialize(prizes as any);
    await expect(service.getDrawProgress()).rejects.toThrow("一覧を取得できません");
  });

  it("開始前(誰も当選していない)は続けられる", async () => {
    const { service, prizes, initializer } = build(4, 10);
    await initializer.initialize(prizes as any);
    expect(await service.getDrawProgress()).toMatchObject({ endReason: null, remainingMembers: 4, drawn: 0 });
  });

  it("抽選の対象が0人・景品が0件でも、1回も抽選していないうちは終了にしない(設定の問題として、抽選の失敗で理由を知らせる)", async () => {
    const noEntrants = build(10, 5, undefined, { getEligibleMemberIds: async () => [] });
    await noEntrants.initializer.initialize(noEntrants.prizes as any);
    expect(await noEntrants.service.getDrawProgress()).toMatchObject({ endReason: null, remainingMembers: 0, drawn: 0 });
    await expect(noEntrants.service.executeDraw({ memberRequestCount: 10, prizeRequestCount: 8 })).rejects.toThrow(NoEligibleMembersError);

    const noPrizes = build(4, 0);
    expect(await noPrizes.service.getDrawProgress()).toMatchObject({ endReason: null, remainingPrizes: 0, drawn: 0 });
  });

  it("抽選したあとにリロードしても(結果が残っている)、尽きていれば終了と判定する", async () => {
    const { service, prizes, initializer } = build(2, 5);
    await initializer.initialize(prizes as any);
    await service.executeDraw({ memberRequestCount: 10, prizeRequestCount: 8 });
    await service.executeDraw({ memberRequestCount: 10, prizeRequestCount: 8 });
    expect(await service.getDrawProgress()).toMatchObject({ endReason: "members", drawn: 2 });
  });
});

describe("通し抽選: 確変にする回の計画", () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);

  /** 景品 `prizeCount` 件を引き切り、何回目が確変だったか（1始まり）を返す。 */
  const kakuhenDraws = async (prizeCount: number, plan?: KakuhenPlan, kakuhenPrizes = 2) => {
    const { service, prizes, initializer, store } = build(prizeCount + 3, prizeCount, undefined, undefined, (i) => i < kakuhenPrizes);
    await initializer.initialize(prizes as never, plan);
    const flags: boolean[] = [];
    for (let i = 0; i < prizeCount; i++) {
      const { prizeRes } = await service.executeDraw({ memberRequestCount: 10, prizeRequestCount: 8 });
      flags.push(prizeRes.isKakuhen === true);
    }
    return { draws: flags.flatMap((f, i) => (f ? [i + 1] : [])), reserved: (await store.plan())!.reservedPrizeIds.length - (await store.results()).filter((r) => r.isKakuhen).length };
  };

  it("計画を渡さなければ、確変対応ありの景品の数だけ、ランダムな回が確変になる(保存した予定どおり)", async () => {
    for (const on of [1, 2, 3]) {
      const { service, prizes, initializer } = build(13, 10, undefined, undefined, (i) => i < on);
      const plan = await initializer.initialize(prizes as never);
      expect(plan.kakuhenTimings).toHaveLength(on);
      const draws: number[] = [];
      for (let i = 0; i < 10; i++) {
        if ((await service.executeDraw({ memberRequestCount: 10, prizeRequestCount: 8 })).prizeRes.isKakuhen) draws.push(i + 1);
      }
      expect(draws).toEqual(plan.kakuhenTimings);
    }
    expect((await kakuhenDraws(5, undefined, 5)).draws).toEqual([1, 2, 3, 4, 5]);
  });

  it("おまかせは、当選対象でない景品の数を回に数えない(引かれない回を確変に選ばない)", async () => {
    // 乱数を最大に寄せ、選べる回のうち最後の回が選ばれるようにする
    const random = vi.spyOn(Math, "random").mockReturnValue(0.999999);
    try {
      const { prizes, initializer } = build(13, 10, undefined, undefined, (i) => i < 2);
      const withDecoys = prizes.map((p, i) => (i >= 6 ? { ...p, drawable: false } : p));
      const plan = await initializer.initialize(withDecoys as never);
      expect(plan.kakuhenTimings).toHaveLength(2);
      expect(Math.max(...(plan.kakuhenTimings ?? []))).toBe(6);
    } finally {
      random.mockRestore();
    }
  });

  it("確変対応ありの景品が0件なら、確変なし", async () => {
    expect((await kakuhenDraws(10, undefined, 0)).draws).toEqual([]);
  });

  it("回を指定すると、指定した回だけが確変になる", async () => {
    const { draws, reserved } = await kakuhenDraws(10, { mode: "fixed", fixedTimings: [3, 8] });
    expect(draws).toEqual([3, 8]);
    expect(reserved).toBe(0); // 予約した景品はすべて使われる
  });

  it("最初の回・最後から2番目の回も指定できる", async () => {
    expect((await kakuhenDraws(6, { mode: "fixed", fixedTimings: [1, 5] })).draws).toEqual([1, 5]);
  });

  it("指定が空なら確変なし(確変対応ありの景品が無い場合)。ある場合は、OFFの景品が尽きた最後に余ったONの景品が当たる", async () => {
    expect((await kakuhenDraws(10, { mode: "fixed", fixedTimings: [] }, 0)).draws).toEqual([]);
    expect((await kakuhenDraws(10, { mode: "fixed", fixedTimings: [] })).draws).toEqual([9, 10]);
  });

  it("景品の数を超える回は無視する", async () => {
    expect((await kakuhenDraws(4, { mode: "fixed", fixedTimings: [2, 4, 9] })).draws).toEqual([2, 4]);
  });

  it("回数が確変対応ありの景品より多いと、足りない回は通常の演出になる(止まらず最後まで引ける)", async () => {
    expect((await kakuhenDraws(4, { mode: "fixed", fixedTimings: [1, 2, 3, 4] })).draws).toEqual([1, 2]);
    expect((await kakuhenDraws(4, { mode: "fixed", fixedTimings: [1, 2, 3, 4] }, 4)).draws).toEqual([1, 2, 3, 4]);
  });

  it("回数が確変対応ありの景品より少なくても止まらない。余った景品は最後に当たり(サーバーの検査に合わせ確変の演出)、全景品が1回ずつ当たる", async () => {
    const { service, prizes, initializer } = build(13, 10, undefined, undefined, (i) => i < 3);
    await initializer.initialize(prizes as never, { mode: "fixed", fixedTimings: [2] });
    const won: Array<{ id: string; kakuhen: boolean }> = [];
    for (let i = 0; i < 10; i++) {
      const { prizeRes, result } = await service.executeDraw({ memberRequestCount: 10, prizeRequestCount: 8 });
      won.push({ id: result.wonPrize!.id, kakuhen: prizeRes.isKakuhen === true });
    }
    expect(new Set(won.map((w) => w.id)).size).toBe(10);
    // 指定した2回目と、OFFの景品(7件)が尽きたあとの最後の2回(余ったON)
    expect(won.flatMap((w, i) => (w.kakuhen ? [i + 1] : []))).toEqual([2, 9, 10]);
    const on = new Set(["p0", "p1", "p2"]);
    won.forEach((w, i) => expect(on.has(w.id), `${i + 1}回目`).toBe(w.kakuhen));
  });

  it("おまかせで確変対応ありの景品が混ざっていても、確変の回はONの景品だけ・通常の回はOFFの景品だけが当たる(景品数ごと)", async () => {
    for (const prizeCount of [2, 3, 5, 10, 30]) {
      const on = Math.max(1, Math.floor(prizeCount / 3));
      const { service, prizes, initializer } = build(prizeCount + 2, prizeCount, undefined, undefined, (i) => i % 3 === 0 && i / 3 < on);
      const isOn = new Set(prizes.filter((p) => p.kakuhen).map((p) => p.id));
      const plan = await initializer.initialize(prizes as never);
      const kakuhenTurns: number[] = [];
      for (let i = 0; i < prizeCount; i++) {
        const { prizeRes, result } = await service.executeDraw({ memberRequestCount: 10, prizeRequestCount: 8 });
        expect(isOn.has(result.wonPrize!.id), `${prizeCount}件 ${i + 1}回目`).toBe(prizeRes.isKakuhen === true);
        if (prizeRes.isKakuhen) kakuhenTurns.push(i + 1);
      }
      expect(kakuhenTurns).toHaveLength(Math.min(isOn.size, prizeCount));
      expect(kakuhenTurns).toEqual(plan.kakuhenTimings);
    }
  });

  it("計画は最初の1回で確定し、あとから別の計画で初期化しても変わらない", async () => {
    const { service, prizes, initializer } = build(13, 10, undefined, undefined, (i) => i < 2);
    await initializer.initialize(prizes as never, { mode: "fixed", fixedTimings: [2] });
    await initializer.initialize(prizes as never, { mode: "fixed", fixedTimings: [9] }); // 無視される
    const flags: boolean[] = [];
    for (let i = 0; i < 10; i++) flags.push((await service.executeDraw({ memberRequestCount: 10, prizeRequestCount: 8 })).prizeRes.isKakuhen === true);
    // 指定した2回目。ほかのONの景品(1件)は、OFFの景品が尽きた最後の回に当たる
    expect(flags.flatMap((f, i) => (f ? [i + 1] : []))).toEqual([2, 10]);
  });
});

describe("通し抽選: 次のサイクルの先読み(CycleSource)つきで、最後まで", () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);

  type Prepared = Awaited<ReturnType<DrawApplicationService["drawNext"]>>;
  const flush = async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  };

  /**
   * 画面の進行と同じ手順: 押下 = 演出中の抽選を公開 → source.next()、抽選を受け取ったら直ちに先読み(prefetch。演出の間に次を確定)。
   * 先読みは1段まで(未公開は、演出中の1件と先読みの1件のみ)。
   */
  async function runWithPrefetch(options: { members: number; prizes: number; fixedTimings?: number[]; pool?: DrawPoolProvider; failCommit?: (n: number) => boolean; prefetch?: boolean }) {
    const { service, store, prizes } = build(options.members, options.prizes, undefined, options.pool, (i) => i < (options.fixedTimings?.length ?? 0));
    await service.initializeStateIfNeeded(prizes as never, { mode: "fixed", fixedTimings: options.fixedTimings ?? [] });
    let commitCalls = 0;
    const realCommit = store.commit.bind(store);
    store.commit = async (r) => {
      commitCalls++;
      if (options.failCommit?.(commitCalls)) throw new DrawConflictError("injected conflict");
      return realCommit(r);
    };
    const request = { memberRequestCount: 10, prizeRequestCount: 8 };
    const source = new CycleSource<Prepared>({
      refresh: () => store.load(),
      prepare: async () => {
        // 未公開は、演出中の1件と、先読み済みの次の1件まで
        const unrevealed = await store.unrevealed();
        if (unrevealed.length > 1) throw new Error("先読みが2段以上になった");
        return service.drawNext(request);
      },
      discard: () => undefined,
    });
    const awarded: Array<{ member: string; prize: string; kakuhen: boolean }> = [];
    let ended: Prepared | null = null;
    let onStage: string | null = null;
    for (let i = 0; i < 1000 && !ended; i++) {
      if (onStage) await store.reveal(onStage); // 当選ダイアログが出て、参加者に公開された(次を受け取る前に公開する)
      const next = await source.next();
      if (next.kind === "finished") {
        ended = next;
        break;
      }
      const { result } = next.outcome;
      awarded.push({ member: result.wonMember!.id, prize: result.wonPrize!.id, kakuhen: !!result.isKakuhen });
      onStage = result.drawId;
      if (options.prefetch !== false) source.prefetch(result.drawId);
      await flush(); // 演出の間に、裏で次の用意が済む
    }
    return { awarded, ended, store, source, commitCalls: () => commitCalls };
  }

  it("全員・全景品がちょうど1回ずつ当たり、最後のところで終了になる(メンバー6人 × 景品6件)", async () => {
    const { awarded, ended, store } = await runWithPrefetch({ members: 6, prizes: 6 });
    expect(awarded).toHaveLength(6);
    expect(new Set(awarded.map((a) => a.member)).size).toBe(6);
    expect(new Set(awarded.map((a) => a.prize)).size).toBe(6);
    expect(ended).toMatchObject({ kind: "finished", progress: { endReason: "prizes", remainingPrizes: 0 } });
    expect(await store.results()).toHaveLength(6);
    expect(await store.unrevealed()).toEqual([]); // 終了を受け取る前に、最後の抽選も公開済み
  });

  it("先読みのおかげで確定は引いた回数ぶんだけ(余分な確定・二重の確定がない)", async () => {
    const { awarded, commitCalls } = await runWithPrefetch({ members: 8, prizes: 5 });
    expect(commitCalls()).toBe(awarded.length);
  });

  it("確変の回を含んでも、取り置いた景品は確変の回にだけ当たり、重複や取りこぼしがない", async () => {
    const { awarded, store, ended } = await runWithPrefetch({ members: 12, prizes: 10, fixedTimings: [3, 7] });
    const plan = (await store.plan())!;
    expect(awarded).toHaveLength(10);
    expect(awarded.filter((a) => a.kakuhen)).toHaveLength(2);
    for (const a of awarded) expect(plan.reservedPrizeIds.includes(a.prize)).toBe(a.kakuhen);
    expect(new Set(awarded.map((a) => a.prize)).size).toBe(10);
    expect(ended).toMatchObject({ kind: "finished", progress: { endReason: "prizes" } });
  });

  it("景品が残っていても対象のメンバーが尽きたら、メンバーの終了になる(エントリー3人 × 景品10件)", async () => {
    const { awarded, ended } = await runWithPrefetch({ members: 20, prizes: 10, pool: { getEligibleMemberIds: async () => ["m1", "m2", "m3"] } });
    expect(awarded.map((a) => a.member).sort()).toEqual(["m1", "m2", "m3"]);
    expect(ended).toMatchObject({ kind: "finished", progress: { endReason: "members" } });
  });

  it("途中で確定が矛盾で断られても(先読み・その場のどちらでも)、その場の用意に切り替わって最後まで進み、重複しない", async () => {
    // 2回目と4回目の確定を失敗させる(サービスは1回だけ引き直す。それでも失敗する分は、次の用意に任せる)
    const { awarded, ended } = await runWithPrefetch({ members: 6, prizes: 6, failCommit: (n) => n === 2 || n === 3 });
    expect(new Set(awarded.map((a) => a.member)).size).toBe(awarded.length);
    expect(new Set(awarded.map((a) => a.prize)).size).toBe(awarded.length);
    expect(awarded).toHaveLength(6);
    expect(ended).toMatchObject({ kind: "finished" });
  });

  it("先読みをしない従来の進行と、同じ結果の件数・終了になる(退行がない)", async () => {
    const withPrefetch = await runWithPrefetch({ members: 7, prizes: 4, prefetch: true });
    const without = await runWithPrefetch({ members: 7, prizes: 4, prefetch: false });
    expect(withPrefetch.awarded).toHaveLength(without.awarded.length);
    expect(withPrefetch.ended).toMatchObject({ kind: "finished", progress: { endReason: "prizes" } });
    expect(without.ended).toMatchObject({ kind: "finished", progress: { endReason: "prizes" } });
  });

  it("先読みで確定したあと、公開する前に引き継げなくなっても(再読み込み相当)、確定済みで未公開の抽選として残り、同じ当選者で演出し直せる", async () => {
    const { service, store, prizes } = build(5, 5);
    await service.initializeStateIfNeeded(prizes as never, { mode: "fixed", fixedTimings: [] });
    const first = await service.drawNext({ memberRequestCount: 10, prizeRequestCount: 8 });
    if (first.kind !== "drawn") throw new Error("unexpected");
    await store.reveal(first.outcome.result.drawId);
    const prefetched = await service.drawNext({ memberRequestCount: 10, prizeRequestCount: 8 }); // 先読みが確定した
    if (prefetched.kind !== "drawn") throw new Error("unexpected");
    // 画面を再読み込み: 先読みは失われるが、保存先には未公開の抽選が残る
    const pending = (await store.unrevealed())[0];
    expect(pending?.drawId).toBe(prefetched.outcome.result.drawId);
    const resumed = await service.resumeDraw(pending);
    expect(resumed.result.wonMember?.id).toBe(prefetched.outcome.result.wonMember?.id);
    expect(resumed.result.wonPrize?.id).toBe(prefetched.outcome.result.wonPrize?.id);
    expect(await store.results()).toHaveLength(2); // 引き直していない
  });

  it("演出中に先読みで確定した状態で再読み込みしても(未公開が2件)、古い分は公開済みになり、最後の1件だけ演出し直す(引き直さない)", async () => {
    const { service, store, prizes } = build(6, 6);
    await service.initializeStateIfNeeded(prizes as never, { mode: "fixed", fixedTimings: [] });
    const request = { memberRequestCount: 10, prizeRequestCount: 8 };
    const first = await service.drawNext(request); // 演出中
    const second = await service.drawNext(request); // 先読み
    if (first.kind !== "drawn" || second.kind !== "drawn") throw new Error("unexpected");
    expect(await store.unrevealed()).toHaveLength(2);
    const resume = await service.restoreUnrevealed();
    expect(resume?.drawId).toBe(second.outcome.result.drawId);
    expect((await store.unrevealed()).map((r) => r.drawId)).toEqual([second.outcome.result.drawId]);
    expect(await store.results()).toHaveLength(2); // 引き直していない
  });
});
