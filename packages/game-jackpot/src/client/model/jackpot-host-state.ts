/**
 * セッション(ホスト/管理/参加者)へ公開するジャックポットの状態。
 *
 * ホスト端末が権威で、管理端末のコンソールと参加者のポータルがこれを表示する。
 * 当選者は「停止演出が終わって画面に見える」まで公開しない(参加者のスマホに
 * 先にネタバレさせない)。サイズは小さく保つ(RoomState の上限は約6KB)。
 */
import type { JackpotPublished, JackpotStage } from "@octopus/session-hub";

export const JACKPOT_STOP_COMMAND = "jackpot.stopRoulette";

export type JackpotStepPosition = { queuedStepId: number | null } | { pageIndex: number };

/**
 * 利用者の操作なしで景品の結果が画面に見えるステップのラベル(確変の本抽選の自動の停止と、当選者を飛ばして引き直したあとの結果だけの表示)。
 * 止める操作ではない(STOP_LABELS に含めない)ので、参加者のスマホに停止ボタンは出ない。
 */
export const SHOW_PRIZE_RESULT = "showPrizeResult";

/** 当選者が確定して画面に見えるステップのラベル。 */
const REVEAL_MEMBER = ["stopMemberDraw"];
const REVEAL_PRIZE: readonly string[] = ["stopPrizeDraw", SHOW_PRIZE_RESULT];
/** 利用者が回転を止めるステップのラベル(参加者のスマホからも止めてよい)。景品抽選BGMが鳴るのは、この操作で止める回転だけ。 */
const STOP_LABELS = ["stopMemberDraw", "stopPrizeDraw", "stopKakuhenDummyDraw"] as const;
export type StopLabel = (typeof STOP_LABELS)[number];

/** 次の操作のラベルが「止める」(回転を止める操作)か。 */
export function canStopAt(label: string | undefined): boolean {
  return (STOP_LABELS as readonly (string | undefined)[]).includes(label);
}

/** 抽選1回ぶんの「どこまで見えたか」を追跡する。 */
export class RevealTracker {
  memberRevealed = false;
  prizeRevealed = false;

  /** 次の抽選を始める(前回の当選者を隠す)。 */
  reset(): void {
    this.memberRevealed = false;
    this.prizeRevealed = false;
  }

  /** ステップを実行する直前に呼ぶ。 */
  onAction(label: string | undefined): void {
    if (!label) return;
    if (REVEAL_MEMBER.includes(label)) this.memberRevealed = true;
    if (REVEAL_PRIZE.includes(label)) this.prizeRevealed = true;
  }
}

/**
 * 場面(stage)を、画面の段階・どこまで見えたか・終了済みかから1か所で決める。
 * 各画面(管理コンソール・参加者のポータル)は、この stage だけを見て表示を切り替える。
 */
export function deriveStage(input: { phase: string; tracker: RevealTracker; ended: boolean }): JackpotStage {
  const { phase, tracker } = input;
  if (input.ended) return "ended";
  if (tracker.prizeRevealed) return "prize-revealed";
  if (tracker.memberRevealed) return phase === "prize" ? "prize" : "member-revealed";
  return phase === "member" ? "member" : "waiting";
}

/** ホストが公開する抽選画面の状態を作る。場面(stage)・止められるか・見えているメンバーと景品(まだ明かしていないものは null)。 */
export function buildJackpotHostState(input: {
  phase: string;
  /** 抽選が終わった(景品かメンバーが尽きた)。 */
  ended?: boolean;
  nextLabel: string | undefined;
  tracker: RevealTracker;
  memberName: string | null | undefined;
  memberId?: string | null;
  prizeName: string | null | undefined;
  /** 当選者を飛ばしたとき、引き直せるほかの候補の人数(分かるときだけ)。 */
  spare?: number;
}): JackpotPublished {
  const { tracker } = input;
  return {
    page: "main-draw",
    stage: deriveStage({ phase: input.phase, tracker, ended: input.ended ?? false }),
    canStop: canStopAt(input.nextLabel),
    busy: false,
    member: tracker.memberRevealed ? input.memberName ?? null : null,
    memberId: tracker.memberRevealed ? input.memberId || null : null,
    prize: tracker.prizeRevealed ? input.prizeName ?? null : null,
    ...(input.spare === undefined ? {} : { spare: input.spare }),
  };
}

/** 説明画面(ページ)の公開状態。管理端末が「次のページへ/前へ」を出し分けるために index(0始まり)/total を載せる。 */
export function buildJackpotDescriptionState(index: number, total: number): JackpotPublished {
  return { page: "description", stage: "waiting", canStop: false, busy: false, member: null, memberId: null, prize: null, index, total };
}

/**
 * デモ抽選(練習抽選)の公開状態。ページ名だけで、当選者・景品・停止の操作(参加者への clientInput)は載せない。
 * 練習の結果が参加者のスマホに出たり、参加者が練習の「止める」を押せたりしないことを、この関数が保証する。
 */
export function buildJackpotDemoDrawState(): JackpotPublished {
  return { page: "demo-draw", stage: "waiting", canStop: false, busy: false, member: null, memberId: null, prize: null };
}

/** 結果・エンディングの画面の公開状態。抽選は終わっているので、止める操作も当選者・賞品も出さない(ポータルは終了の画面を出す)。 */
export function buildJackpotFinaleState(): JackpotPublished {
  return { page: "finale", stage: "ended", canStop: false, busy: false, member: null, memberId: null, prize: null };
}

/**
 * 参加者のポータルの「当選履歴」に出してよい(公開する)抽選の drawId。当選者と賞品の**両方が画面に見えた後**でなければ null
 * (抽選の途中で参加者のスマホに結果が出てしまうのを防ぐ。公開用の状態と同じ基準)。
 */
export function revealableDrawId(
  result: { drawId: string; wonMember: { id: string } | null; wonPrize: { id: string } | null } | null,
  tracker: RevealTracker
): string | null {
  if (!result || !result.wonMember || !result.wonPrize || !result.wonMember.id) return null;
  if (!tracker.memberRevealed || !tracker.prizeRevealed) return null;
  return result.drawId;
}
