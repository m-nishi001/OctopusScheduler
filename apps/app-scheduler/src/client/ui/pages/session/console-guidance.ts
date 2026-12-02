/**
 * コントロール画面の「いま何が起きているか」と「主ボタンを押すと何が起きるか」を、
 * ホストの公開状態から導く(画面の文言をここ1か所に集め、状態ごとにテストで固定する)。
 *
 * 主ボタンは常に1つ。進行中のゲームに合わせて中身が変わり、押した結果を1行で予告する。
 */
import type { DrawPool, JackpotPublished, JackpotStage } from "@octopus/session-hub";

/** ホストが公開しているジャックポットの状態(ホスト・ポータルと共有する定義)。 */
export type JackpotProgress = JackpotPublished;

export interface QuizProgress {
  page: string;
  phase: string;
  title?: string;
  quizId?: string;
  roundKey?: string | null;
}

export interface GuidanceInput {
  /** ホストが今映している画面のパス(ロビーなら /session/host/..)。 */
  hostPath: string;
  jackpot: JackpotProgress | null;
  quiz: QuizProgress | null;
  /** 回答受付中の回答数(クイズ)。 */
  answerCount: number | null;
  hostOnline: boolean;
  /** デモ(リハーサル)なら遷移先に ?demo=1 を付ける。 */
  demo: boolean;
  /** ジャックポットの抽選の対象。オープニングの次が、auto=説明、entrants=エントリー画面で変わる。 */
  pool: DrawPool;
}

/** 主ボタンの動作。advance=ホストの「次へ」、closeAnswers=受付の締切、navigate=ホストの画面を切り替える。 */
export type MainAction =
  | { kind: "advance" }
  | { kind: "closeAnswers" }
  | { kind: "navigate"; path: string };

export interface Guidance {
  game: "quiz" | "jackpot" | null;
  /** 「いま」の1行。 */
  now: string;
  /** 主ボタン。押せる操作が無い(ホスト不在・準備中)ときは null。 */
  main: { label: string; hint: string; action: MainAction; /** 演出中などで押せない(ボタンは出すが無効にする)。 */ disabled?: boolean } | null;
  /**
   * 副ボタン「この人を飛ばす(不在)」。当選者が画面に見えてから(メンバー発表後・結果の表示中)だけ出す。
   * 押すと、その人を以降の抽選から外し、同じ景品で当選者を引き直す。押せないとき(演出中・候補がいない)は disabled と理由を付ける。
   */
  skip?: { label: string; hint: string; memberId: string; memberName: string; disabled: boolean; reason: string | null } | null;
  /**
   * 副ボタン「やり直す」(クイズ)。受付が終わった問題の回答を破棄して、エントリー画面から出し直す。
   * 同じ問題を出題し直しても回答は残るので、破棄はこの操作だけ。
   */
  redo?: { label: string; hint: string; roundKey: string; path: string } | null;
  /** 副ボタン「前へ」(説明のスライドを戻す)。戻れるときだけ。 */
  back?: { label: string; hint: string } | null;
}

const withDemo = (path: string, demo: boolean): string => (demo ? `${path}?demo=1` : path);

/** デモ(リハーサル)と、抽選の対象が参加者全員(自動)のときは、エントリー画面を挟まない。オープニングの次は説明。 */
const OPENING_TO_DESCRIPTION = { label: "説明へ", hint: "ルールの説明画面を映します", to: "/jackpot-description" };

/**
 * ジャックポットの画面の並び(オープニング → [エントリーした人のみのときだけ エントリー] → 説明 → [デモ抽選] → 本抽選 → 結果 → エンディング)。
 * 主ボタンで順に進める。説明・デモ抽選・本抽選の中は「次へ」(advance)で進み、そのあとの行き先(デモ抽選の ON/OFF など)はホスト画面が決める。
 */
const JACKPOT_FLOW: Record<string, { now: string; label: string; hint: string; to: string }> = {
  "/jackpot-opening": { now: "ジャックポット: オープニング表示中", label: "エントリーへ", hint: "エントリーの画面を映し、受付を始めます", to: "/jackpot-entry" },
  "/jackpot-entry": { now: "ジャックポット: エントリー画面表示中", label: "説明へ", hint: "エントリーを締め切り、ルールの説明画面を映します", to: "/jackpot-description" },
  "/jackpot-result": { now: "ジャックポット: 結果表示中", label: "エンディングへ", hint: "エンディング画面を映します", to: "/jackpot-ending" },
};

function jackpotPage(path: string): string | null {
  const m = /^\/(?:execute\/)?(jackpot-[a-z-]+)$/.exec(path);
  return m ? `/${m[1]}` : null;
}

function quizPage(path: string): { quizId: string; page: string } | null {
  const m = /^\/(?:execute\/)?quiz\/([^/]+)\/(intro|entry|play|answer|result)$/.exec(path);
  return m ? { quizId: m[1], page: m[2] } : null;
}

/** 受付が終わった回を表示している画面(出題の締切後・正解・結果)だけ、「やり直す」を出す。 */
function describeRedo(input: GuidanceInput, quizId: string, page: string): Guidance["redo"] {
  const quiz = input.quiz;
  // 画面を移った直後は、前の画面の公開が残っていることがある
  if (!quiz?.roundKey || quiz.quizId !== quizId || quiz.page !== page || quiz.phase !== "closed") return null;
  return {
    label: "やり直す",
    hint: "この問題の回答を破棄して、エントリー画面に戻します。「次へ」で出題し直します",
    roundKey: quiz.roundKey,
    path: withDemo(`/quiz/${quizId}/entry`, input.demo),
  };
}

function describeQuiz(input: GuidanceInput, page: string): Guidance {
  const title = input.quiz?.title ? `「${input.quiz.title}」` : "";
  const phase = input.quiz?.phase ?? "idle";
  const advance = (label: string, hint: string): Guidance["main"] => ({ label, hint, action: { kind: "advance" } });
  switch (page) {
    case "intro":
      return { game: "quiz", now: `クイズ${title}: イントロ表示中`, main: advance("次へ", "エントリー受付を始め、エントリーした人数を映します") };
    case "entry":
      return {
        game: "quiz",
        now: `クイズ${title}: エントリー受付中`,
        main: advance("次へ", "エントリーを締め切り、問題を映して、参加者の回答受付を始めます"),
      };
    case "play":
      if (phase === "answering") {
        const n = input.answerCount === null ? "" : ` ・ 回答 ${input.answerCount} 人`;
        return {
          game: "quiz",
          now: `クイズ${title}: 回答受付中${n}`,
          main: { label: "受付を締め切る", hint: "回答を締め切ります(制限時間が来ても自動で締め切られます)", action: { kind: "closeAnswers" } },
        };
      }
      if (phase === "closed") return { game: "quiz", now: `クイズ${title}: 受付終了`, main: advance("次へ", "正解を発表します") };
      return { game: "quiz", now: `クイズ${title}: 出題を準備中`, main: null };
    case "answer":
      return { game: "quiz", now: `クイズ${title}: 正解発表中`, main: advance("次へ", "結果(ランキング)を発表します") };
    default:
      return {
        game: "quiz",
        now: `クイズ${title}: 結果発表中`,
        main: advance("次へ", "順位の発表が終わったあと押すと、当選者がいて景品が設定されていれば景品を、それ以外はロビーに戻ります"),
      };
  }
}

const STAGE_TEXT: Record<JackpotStage, string> = {
  waiting: "抽選の準備中",
  member: "メンバー抽選",
  "member-revealed": "メンバー抽選",
  prize: "景品抽選",
  "prize-revealed": "景品抽選",
  ended: "抽選は終了",
};

/** 当選者を飛ばせる場面か(当選者が画面に見えていて、抽選は終わっていない)。 */
const SKIPPABLE_STAGES: readonly JackpotStage[] = ["member-revealed", "prize", "prize-revealed"];

/** 「この人を飛ばす(不在)」の中身。飛ばせない場面では null。ほかに候補がいない(spare が 0)と、押せないようにして理由を出す。 */
function describeSkip(jackpot: JackpotProgress): Guidance["skip"] {
  if (!SKIPPABLE_STAGES.includes(jackpot.stage) || !jackpot.member || !jackpot.memberId) return null;
  const noCandidates = jackpot.spare === 0;
  return {
    label: "この人を飛ばす(不在)",
    hint: `${jackpot.member}さんを以降の抽選から外し、同じ景品で当選者を引き直します`,
    memberId: jackpot.memberId,
    memberName: jackpot.member,
    disabled: jackpot.busy || noCandidates,
    reason: noCandidates ? "ほかに抽選できる人がいないため、飛ばせません" : null,
  };
}

/**
 * 抽選画面。本抽選の画面の状態が届くまでは準備中にする。画面を移った直後は、ホストの画面のパスが先に変わり、前の画面(説明など)の状態が残っている。
 * ここでボタンを出すと、押した指示は前の画面の段階を指すので、ホストに捨てられる。
 */
function describeJackpotDraw(jackpot: JackpotProgress | null): Guidance {
  if (jackpot?.page !== "main-draw") return { game: "jackpot", now: "ジャックポット: 抽選画面を準備中", main: null };
  return { ...describeJackpotDrawMain(jackpot), skip: describeSkip(jackpot) };
}

function describeJackpotDrawMain(jackpot: JackpotProgress): Guidance {
  const result = jackpot.member || jackpot.prize ? ` ・ 当選者: ${jackpot.member ?? "—"} ・ 景品: ${jackpot.prize ?? "—"}` : "";
  const now = `ジャックポット: ${STAGE_TEXT[jackpot.stage]}${result}`;
  // ホストが停止の演出などを実行中。押しても無視されるので押せなくする(演出の直後に押した操作が、当選画面を飛ばさないため)
  if (jackpot.busy) {
    return { game: "jackpot", now, main: { label: "演出中…", hint: "演出が終わると、次の操作ができます", action: { kind: "advance" }, disabled: true } };
  }
  if (jackpot.stage === "ended") {
    return { game: "jackpot", now, main: { label: "結果へ", hint: "抽選は終わりました。結果の画面を映します", action: { kind: "advance" } } };
  }
  if (jackpot.canStop) {
    const target = jackpot.stage === "prize" || jackpot.stage === "prize-revealed" ? "景品" : "メンバー";
    return {
      game: "jackpot",
      now,
      main: { label: "止める", hint: `${target}のルーレットを止めて、結果を決めます`, action: { kind: "advance" } },
    };
  }
  const hint =
    jackpot.stage === "member" || jackpot.stage === "member-revealed"
      ? "メンバー抽選を進めます(回し始める/結果を発表する)"
      : jackpot.stage === "prize" || jackpot.stage === "prize-revealed"
        ? "景品抽選を進めます(回し始める/結果を発表する)"
        : "抽選を始めます";
  return { game: "jackpot", now, main: { label: "次へ", hint, action: { kind: "advance" } } };
}

/**
 * 説明画面のページ(0始まり)。コントロールから1ページずつ進め/戻せる。最後のページの次で、ホスト画面がデモ抽選(OFF なら本抽選)へ進める。
 * 位置がまだ届いていない(読み込み中・別画面の状態が残っている)ときは、「次へ」(advance)だけ出す。
 */
function describeJackpotDescription(input: GuidanceInput): Guidance {
  const step = { now: "ジャックポット: 説明表示中", label: "説明を終える", hint: "説明を終えて、デモ抽選(OFF のときは本抽選)の画面を映します" };
  const jp = input.jackpot;
  const base = { game: "jackpot" as const, now: step.now };
  const advance = (label: string, hint: string) => ({ label, hint, action: { kind: "advance" } as const });
  if (!jp || jp.page !== "description" || typeof jp.index !== "number" || typeof jp.total !== "number") {
    return { ...base, main: advance("次へ", "説明を進めます(最後のページの次で、デモ抽選か本抽選へ進みます)"), back: null };
  }
  const { index, total } = jp;
  const back = index > 0 ? { label: "前へ", hint: "ひとつ前のページに戻します" } : null;
  if (index >= total - 1) {
    return { ...base, now: total > 0 ? `${step.now}(${total}/${total})` : step.now, main: advance(step.label, step.hint), back };
  }
  return {
    game: "jackpot",
    now: `${step.now}(${index + 1}/${total})`,
    main: advance(`次のページへ (${index + 2}/${total})`, "次のページを映します"),
    back,
  };
}

/** デモ抽選(練習)。本抽選と同じ画面を練習として回す。結果は記録・公開されず、参加者にも出ない。進めるのは「次へ」だけ。 */
function describeJackpotDemoDraw(): Guidance {
  return {
    game: "jackpot",
    now: "ジャックポット: デモ抽選中(練習。結果は記録・公開されません)",
    main: { label: "次へ", hint: "練習の抽選を進めます(回し始める/止める/結果を見せる)。決めた回数を回し終えると、本抽選の画面へ進みます", action: { kind: "advance" } },
  };
}

/** 管理コンソールに出す「いま」の説明と、主ボタン(押すと起きることの予告つき)を、ホスト画面の状態から決める。ホストが開かれていなければ、ボタンは出さない。 */
export function describeProgress(input: GuidanceInput): Guidance {
  if (!input.hostOnline) return { game: null, now: "ホストの画面が開かれていません", main: null };

  const hostPath = input.hostPath.split("?")[0];
  const quiz = quizPage(hostPath);
  if (quiz) return { ...describeQuiz(input, quiz.page), redo: describeRedo(input, quiz.quizId, quiz.page) };

  const jp = jackpotPage(hostPath);
  if (jp === "/jackpot-draw") return describeJackpotDraw(input.jackpot);
  if (jp === "/jackpot-description") return describeJackpotDescription(input);
  if (jp === "/jackpot-demo-draw") return describeJackpotDemoDraw();
  if (jp && JACKPOT_FLOW[jp]) {
    const step = jp === "/jackpot-opening" && (input.demo || input.pool !== "entrants") ? { ...JACKPOT_FLOW[jp], ...OPENING_TO_DESCRIPTION } : JACKPOT_FLOW[jp];
    return {
      game: "jackpot",
      now: step.now,
      main: { label: step.label, hint: step.hint, action: { kind: "navigate", path: withDemo(step.to, input.demo) } },
    };
  }
  if (jp === "/jackpot-ending") return { game: "jackpot", now: "ジャックポット: エンディング表示中", main: null };
  if (/^\/event-entry$/.test(hostPath)) return { game: null, now: "会場の画面にエントリー受付を映しています", main: null };
  return { game: null, now: "待機中(ロビーを映しています)", main: null };
}
