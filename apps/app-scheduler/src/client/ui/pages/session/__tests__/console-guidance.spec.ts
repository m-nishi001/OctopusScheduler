import { describe, expect, it } from "vitest";
import { describeProgress } from "../console-guidance";
import { JACKPOT_STAGES } from "@octopus/session-hub";
import type { JackpotPublished } from "@octopus/session-hub";
import type { GuidanceInput } from "../console-guidance";

const base: GuidanceInput = { hostPath: "/session/host/s1", jackpot: null, quiz: null, answerCount: null, hostOnline: true, demo: false, pool: "auto" };
const at = (over: Partial<GuidanceInput>) => describeProgress({ ...base, ...over });

describe("describeProgress: 全ての状態で「いま」と「押すと起きること」が言える", () => {
  it("ホスト不在なら主ボタンは出さない", () => {
    const g = at({ hostOnline: false });
    expect(g.now).toContain("ホストの画面が開かれていません");
    expect(g.main).toBeNull();
  });

  it("ロビー/エントリー画面は待機中で、主ボタンは無い(始めるのは「始める」カード)", () => {
    expect(at({}).main).toBeNull();
    expect(at({}).game).toBeNull();
    expect(at({ hostPath: "/event-entry" }).now).toContain("エントリー");
  });

  describe("クイズ", () => {
    const quiz = (page: string, phase = "idle") => at({ hostPath: `/execute/quiz/q1/${page}`, quiz: { page, phase, title: "果物" } });

    it.each([
      ["intro", "イントロ", "エントリー"],
      ["entry", "エントリー受付中", "回答受付"],
      ["answer", "正解発表", "結果"],
      ["result", "結果発表", "景品"],
    ])("%s: 主ボタンは「次へ」で、予告が出る", (page, now, hint) => {
      const g = quiz(page);
      expect(g.game).toBe("quiz");
      expect(g.now).toContain(now);
      expect(g.main).toMatchObject({ label: "次へ", action: { kind: "advance" } });
      expect(g.main!.hint).toContain(hint);
    });

    it("結果発表の予告: 景品を出すのは、当選者がいて景品が設定されているときだけ", () => {
      expect(quiz("result").main!.hint).toContain("当選者がいて景品が設定されていれば景品を、それ以外はロビーに戻ります");
    });

    it("出題: 回答受付中は主ボタンが「受付を締め切る」になり、回答数が出る", () => {
      const g = at({ hostPath: "/execute/quiz/q1/play", quiz: { page: "play", phase: "answering", title: "果物" }, answerCount: 3 });
      expect(g.now).toContain("回答受付中");
      expect(g.now).toContain("回答 3 人");
      expect(g.main).toMatchObject({ label: "受付を締め切る", action: { kind: "closeAnswers" } });
    });

    it("出題: 受付終了後は「次へ」で正解を発表する", () => {
      const g = quiz("play", "closed");
      expect(g.now).toContain("受付終了");
      expect(g.main).toMatchObject({ label: "次へ", action: { kind: "advance" } });
      expect(g.main!.hint).toContain("正解");
    });

    it("出題の準備中(まだ受付が始まっていない)は押せる操作を出さない", () => {
      expect(quiz("play", "idle").main).toBeNull();
    });

    it("デモの ?demo=1 付きパスでも同じに判定する", () => {
      expect(at({ hostPath: "/execute/quiz/q1/entry?demo=1", quiz: { page: "entry", phase: "idle" } }).now).toContain("エントリー受付中");
    });
  });

  describe("ジャックポット", () => {
    it("参加者全員(自動)なら、オープニングの次は説明(エントリー画面を挟まない)", () => {
      expect(at({ hostPath: "/jackpot-opening", pool: "auto" }).main).toMatchObject({ label: "説明へ", action: { kind: "navigate", path: "/jackpot-description" } });
      expect(at({ hostPath: "/jackpot-opening", pool: "auto", demo: true }).main).toMatchObject({ action: { kind: "navigate", path: "/jackpot-description?demo=1" } });
    });

    it("オープニング → エントリー → 説明 の順に、主ボタンで画面を切り替える(エントリーした人のみ)。説明の先はホスト画面が決める", () => {
      expect(at({ hostPath: "/jackpot-opening", pool: "entrants" }).main).toMatchObject({ label: "エントリーへ", action: { kind: "navigate", path: "/jackpot-entry" } });
      expect(at({ hostPath: "/execute/jackpot-entry" })).toMatchObject({
        now: expect.stringContaining("エントリー"),
        main: { label: "説明へ", action: { kind: "navigate", path: "/jackpot-description" } },
      });
      // 説明の先(デモ抽選か本抽選か)は設定で変わるので、コンソールは行き先を決めず「次へ」(advance)を送る
      expect(at({ hostPath: "/execute/jackpot-description" }).main).toMatchObject({ label: "次へ", action: { kind: "advance" } });
      expect(at({ hostPath: "/jackpot-result" }).main).toMatchObject({ label: "エンディングへ", action: { kind: "navigate", path: "/jackpot-ending" } });
    });

    it("デモ抽選(練習): 主ボタンは「次へ」(advance)だけ。止める操作は出さない", () => {
      const g = at({ hostPath: "/execute/jackpot-demo-draw" });
      expect(g.now).toContain("デモ抽選");
      expect(g.main).toMatchObject({ label: "次へ", action: { kind: "advance" } });
      expect(g.back ?? null).toBeNull();
    });

    describe("説明のページ", () => {
      const desc = (index: number, total: number, over: Partial<GuidanceInput> = {}) =>
        at({ hostPath: "/execute/jackpot-description", jackpot: { page: "description", index, total, stage: "waiting", canStop: false, busy: false, member: null, memberId: null, prize: null }, ...over });

      it("最初のページ: 主ボタンは次のページへ(advance)。前へは無い", () => {
        const g = desc(0, 3);
        expect(g.now).toContain("(1/3)");
        expect(g.main).toMatchObject({ label: "次のページへ (2/3)", action: { kind: "advance" } });
        expect(g.back).toBeNull();
      });

      it("途中のページ: 次のページ位置が出て、前へが使える", () => {
        const g = desc(1, 3);
        expect(g.now).toContain("(2/3)");
        expect(g.main).toMatchObject({ label: "次のページへ (3/3)", action: { kind: "advance" } });
        expect(g.back).toMatchObject({ label: "前へ" });
        expect(g.back!.hint).toContain("ひとつ前");
      });

      it("最後のページ: 主ボタンは「説明を終える」(advance。行き先はホストが決める)。前へは使える", () => {
        const g = desc(2, 3);
        expect(g.main).toMatchObject({ label: "説明を終える", action: { kind: "advance" } });
        expect(g.back).not.toBeNull();
        expect(desc(2, 3, { demo: true }).main).toMatchObject({ action: { kind: "advance" } });
      });

      it("ページが0枚・1枚だけ: そのまま「説明を終える」。前へは無い", () => {
        expect(desc(0, 0).main).toMatchObject({ label: "説明を終える", action: { kind: "advance" } });
        expect(desc(0, 0).back).toBeNull();
        expect(desc(0, 1).main).toMatchObject({ label: "説明を終える" });
        expect(desc(0, 1).back).toBeNull();
      });

      it("ページの位置がまだ届いていない/別画面の状態が残っているときは、「次へ」(advance)だけで戻れない", () => {
        const stale: Array<JackpotPublished | null> = [null, { page: "main-draw", stage: "member", canStop: false, busy: false, member: null, memberId: null, prize: null }, { page: "main-draw", stage: "prize", canStop: true, busy: false, member: null, memberId: null, prize: null }];
        for (const jackpot of stale) {
          const g = at({ hostPath: "/execute/jackpot-description", jackpot });
          expect(g.main).toMatchObject({ label: "次へ", action: { kind: "advance" } });
          expect(g.back ?? null).toBeNull();
        }
      });

      it("ホスト不在なら何も出さない", () => {
        const g = desc(0, 3, { hostOnline: false });
        expect(g.main).toBeNull();
        expect(g.back ?? null).toBeNull();
      });
    });

    it("デモのセッションでは遷移先に ?demo=1 が付き、エントリーした人のみでもエントリー画面は挟まない", () => {
      expect(at({ hostPath: "/jackpot-opening", demo: true, pool: "entrants" }).main).toMatchObject({ label: "説明へ", action: { kind: "navigate", path: "/jackpot-description?demo=1" } });
    });

    it("エンディングは押せる操作が無い", () => {
      expect(at({ hostPath: "/jackpot-ending" }).main).toBeNull();
    });

    const draw = (jackpot: Partial<NonNullable<Parameters<typeof at>[0]["jackpot"]>> | null) =>
      at({
        hostPath: "/execute/jackpot-draw",
        jackpot: jackpot && { page: "main-draw", stage: "waiting", canStop: false, busy: false, member: null, memberId: null, prize: null, ...jackpot },
      });

    it("抽選画面を開いた直後(状態が届く前)は準備中", () => {
      expect(draw(null).main).toBeNull();
    });

    it.each(["description", "demo-draw", "finale"] as const)("抽選画面に移っても、状態が %s の画面のままなら準備中で、ボタンも「飛ばす」も出さない", (page) => {
      for (const stage of JACKPOT_STAGES) {
        const g = draw({ page, stage, member: "太郎", memberId: "m1" });
        expect(g.now, stage).toContain("準備中");
        expect(g.main, stage).toBeNull();
        expect(g.skip ?? null, stage).toBeNull();
      }
    });

    it("デモ抽選の画面は、公開状態がどれでも(届く前でも)「次へ」を出す", () => {
      for (const jackpot of [null, { page: "description", stage: "waiting", canStop: false, busy: false, member: null, memberId: null, prize: null } as const]) {
        expect(at({ hostPath: "/execute/jackpot-demo-draw", jackpot }).main).toMatchObject({ label: "次へ", action: { kind: "advance" } });
      }
    });

    it("止められる場面では主ボタンが「止める」になる(メンバー/景品で予告が変わる)", () => {
      const member = draw({ stage: "member", canStop: true });
      expect(member.main).toMatchObject({ label: "止める", action: { kind: "advance" } });
      expect(member.main!.hint).toContain("メンバー");
      const prize = draw({ stage: "prize", canStop: true, member: "太郎" });
      expect(prize.main!.hint).toContain("景品");
    });

    it("ホストが演出中(busy)のときは、主ボタンは「演出中…」で押せない(止める/次へのどちらの場面でも)", () => {
      for (const over of [{ stage: "prize" as const, canStop: false }, { stage: "member" as const, canStop: true }, { stage: "ended" as const }]) {
        const g = draw({ ...over, busy: true });
        expect(g.main).toMatchObject({ label: "演出中…", disabled: true });
        expect(g.main!.hint).not.toBe("");
      }
      expect(draw({ stage: "prize", canStop: true }).main!.disabled).toBeUndefined();
    });

    it("止められない場面では「次へ」。当選者・景品が決まっていれば「いま」に出る", () => {
      const g = draw({ stage: "prize-revealed", canStop: false, member: "太郎", prize: "特賞" });
      expect(g.main).toMatchObject({ label: "次へ", action: { kind: "advance" } });
      expect(g.now).toContain("景品抽選");
      expect(g.now).toContain("当選者: 太郎");
      expect(g.now).toContain("景品: 特賞");
    });

    it("全ての場面で「いま」と主ボタンが言える。終了(ended)では、主ボタンが「結果へ」になる(今回の不具合: 進行不能)", () => {
      for (const stage of JACKPOT_STAGES) {
        const g = draw({ stage });
        expect(g.now, stage).toContain("ジャックポット");
        expect(g.main, stage).not.toBeNull();
      }
      const ended = draw({ stage: "ended", member: "太郎", prize: "特賞" });
      expect(ended.now).toContain("抽選は終了");
      expect(ended.main).toMatchObject({ label: "結果へ", action: { kind: "advance" } });
      expect(ended.main!.hint).toContain("結果");
    });

    it("当選者が見えている場面(member-revealed)は、メンバー抽選として「次へ」(景品抽選へ進める)", () => {
      const g = draw({ stage: "member-revealed", member: "太郎" });
      expect(g.now).toContain("メンバー抽選");
      expect(g.main).toMatchObject({ label: "次へ", action: { kind: "advance" } });
    });
  });

  describe("当選者を飛ばす(不在)ボタン", () => {
    const draw = (over: Partial<JackpotPublished>) =>
      at({ hostPath: "/execute/jackpot-draw", jackpot: { page: "main-draw", stage: "member", canStop: false, busy: false, member: null, memberId: null, prize: null, ...over } });
    const revealed = { member: "太郎", memberId: "m1", prize: null };

    it.each(["member-revealed", "prize", "prize-revealed"] as const)("%s: 当選者が画面に見えているので出る。押すと何が起きるかを予告する", (stage) => {
      const g = draw({ ...revealed, stage });
      expect(g.skip).toMatchObject({ label: "この人を飛ばす(不在)", memberId: "m1", memberName: "太郎", disabled: false, reason: null });
      expect(g.skip!.hint).toContain("太郎さん");
      expect(g.skip!.hint).toContain("同じ景品");
    });

    it.each(["waiting", "member", "ended"] as const)("%s: 当選者が見えていない・抽選が終わっているときは出さない", (stage) => {
      expect(draw({ stage, member: "太郎", memberId: "m1" }).skip ?? null).toBeNull();
    });

    it("メンバー名・IDが無ければ出さない", () => {
      expect(draw({ stage: "prize-revealed", member: null, memberId: null }).skip ?? null).toBeNull();
    });

    it("ホストが演出中(busy)なら押せない。ほかに候補がいない(spare が 0)ときも押せず、理由が出る。人数不明(undefined)・1人以上なら押せる", () => {
      expect(draw({ ...revealed, stage: "prize-revealed", busy: true }).skip).toMatchObject({ disabled: true, reason: null });
      expect(draw({ ...revealed, stage: "prize-revealed", spare: 0 }).skip).toMatchObject({ disabled: true });
      expect(draw({ ...revealed, stage: "prize-revealed", spare: 0 }).skip!.reason).toContain("ほかに抽選できる人がいない");
      expect(draw({ ...revealed, stage: "prize-revealed", spare: 1 }).skip).toMatchObject({ disabled: false });
      expect(draw({ ...revealed, stage: "prize-revealed" }).skip).toMatchObject({ disabled: false });
    });

    it("抽選画面以外・ホスト不在では出さない", () => {
      expect(at({ hostPath: "/execute/jackpot-result" }).skip ?? null).toBeNull();
      expect(at({ hostPath: "/execute/jackpot-draw", hostOnline: false }).skip ?? null).toBeNull();
    });
  });

});

describe("describeProgress: 「やり直す」(回答を破棄して出題し直す)", () => {
  const quiz = (page: string, phase: string, over: Partial<GuidanceInput> = {}, roundKey: string | null = "q1:live") =>
    at({ hostPath: `/execute/quiz/q1/${page}`, quiz: { page, phase, title: "果物", quizId: "q1", roundKey }, ...over });

  it.each([
    ["play", "closed"],
    ["answer", "closed"],
    ["result", "closed"],
  ])("受付が終わったあと(%s)に出せる。破棄する回と、戻る先(エントリー画面)を持つ", (page, phase) => {
    expect(quiz(page, phase).redo).toMatchObject({ label: "やり直す", roundKey: "q1:live", path: "/quiz/q1/entry" });
  });

  it("デモ(リハーサル)なら、戻る先もデモのまま", () => {
    expect(quiz("play", "closed", { demo: true }).redo!.path).toBe("/quiz/q1/entry?demo=1");
  });

  it.each([
    ["受付中", "play", "answering", "q1:live"],
    ["準備中", "play", "idle", null],
    ["イントロ", "intro", "idle", null],
    ["エントリー", "entry", "idle", null],
    ["回のキーが無い", "answer", "closed", null],
  ] as const)("%s では出さない", (_name, page, phase, roundKey) => {
    expect(quiz(page, phase, {}, roundKey).redo ?? null).toBeNull();
  });

  it("ホストの画面を移った直後で、公開されている状態が前の画面のものなら出さない", () => {
    expect(at({ hostPath: "/execute/quiz/q2/play", quiz: { page: "play", phase: "closed", quizId: "q1", roundKey: "q1:live" } }).redo ?? null).toBeNull();
  });

  it("ホスト不在なら出さない", () => {
    expect(quiz("play", "closed", { hostOnline: false }).redo ?? null).toBeNull();
  });
});
