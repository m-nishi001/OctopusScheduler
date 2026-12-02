/**
 * 副ホスト(読み取り専用のミラー)が、主ホストと同じ抽選を同じ進み具合で演出するための合図。
 *
 * 主ホストは抽選画面で、いまの抽選の ID と「何回目の進行操作まで始めたか」を公開する(RoomState.data の `jackpotCue`)。
 * 進行操作は、管理端末・参加者の停止・ホストの Enter のどれでも、同じように数える。副ホストは自分の進み具合が追いつくまで
 * 同じ進行を行う。当選者と景品は、合図の抽選 ID で保存先(サーバーの結果)から読むので、必ず主ホストと同じになる
 * (合図には当選者を載せない。参加者の端末にも届く状態なので、発表前の当選者を載せてはいけない)。
 * 保存先がホストのメモリだけの抽選(リハーサル・デモ抽選)は読めないので、そのときだけ `preview` で渡す。
 */
import type { DrawEndReason } from "../control/draw/dto/draw-progress";
import type { PrizeCounts } from "./draw/half-remaining";

export const JACKPOT_CUE_NS = "jackpotCue";

export interface JackpotCue {
  /** 主ホストの抽選画面(開き直すと変わる)。 */
  screen: string;
  demoDraw: boolean;
  /** いま演出している抽選。まだ無ければ null。 */
  drawId: string | null;
  /** この抽選で、当選者を飛ばして引き直した回数。 */
  take: number;
  /** この抽選(引き直しの回)で、始めた進行操作の数。 */
  presses: number;
  /** この抽選を確定した時点の、当選対象の景品の数。 */
  counts: PrizeCounts | null;
  /** デモ抽選の何回目か。 */
  round: number;
  /** 保存先がホストのメモリだけ(リハーサル・デモ抽選)のときの当選。本番の抽選では載せない。 */
  preview?: { memberId: string; prizeId: string; isKakuhen: boolean };
  /** 抽選が終わった(終了の画面を出している)。 */
  end?: { reason: DrawEndReason; eligibleMembers: number | null };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 公開された状態から合図を読む。無い・形が合わないときは null。 */
export function readJackpotCue(data: Record<string, unknown> | null | undefined): JackpotCue | null {
  const raw = data?.[JACKPOT_CUE_NS];
  if (!isRecord(raw) || typeof raw.screen !== "string" || typeof raw.take !== "number" || typeof raw.presses !== "number") return null;
  return raw as unknown as JackpotCue;
}

/** 抽選の画面の進み具合(どの抽選の、何回目の進行操作まで始めたか)。主ホストと副ホストが同じ数え方をする。 */
export class CycleProgress {
  drawId: string | null = null;
  take = 0;
  presses = 0;
  private pressed = false;

  /** 進行操作を受け付けて、実行し始めた。 */
  pressStarted(): void {
    this.pressed = true;
  }

  /** 抽選 `drawId`(引き直し `take` 回目)のステップを実行する直前に呼ぶ。進み具合が変わったら true。 */
  stepStarted(drawId: string | null, take: number): boolean {
    if (drawId === null) return false;
    if (drawId !== this.drawId || take !== this.take) {
      // 1回の進行操作が前の抽選の残りから次の抽選へ続くときは、次の抽選の1回目と数える
      this.drawId = drawId;
      this.take = take;
      this.presses = 1;
      this.pressed = false;
      return true;
    }
    if (!this.pressed) return false;
    this.pressed = false;
    this.presses++;
    return true;
  }
}

/** 副ホストの進み具合。 */
export interface MirrorPosition {
  screen: string | null;
  drawId: string | null;
  take: number;
  presses: number;
}

/**
 * 副ホストがいま行うこと。
 *   wait    : 主ホストの次の操作を待つ
 *   advance : 進行操作を1回行う(次の抽選への切り替わりと、終了もこれで進む)
 *   restart : 同じ抽選を最初から組み直す(主ホストが当選者を飛ばして引き直した・画面を開き直した)
 */
export type MirrorAction = "wait" | "advance" | "restart";

/** 主ホストの合図と副ホストの進み具合から、副ホストがいま行うことを決める。 */
export function decideMirrorAction(cue: JackpotCue, mine: MirrorPosition): MirrorAction {
  if (cue.end) return "advance";
  if (cue.drawId === null) return "wait";
  if (cue.drawId !== mine.drawId) return "advance";
  if (cue.screen !== mine.screen || cue.take !== mine.take) return "restart";
  return mine.presses < cue.presses ? "advance" : "wait";
}

/** 合図の指す抽選が、いま演出しているものと違うか(次の材料を渡せる)。 */
export function isNewCycle(cue: JackpotCue, mine: MirrorPosition): boolean {
  return cue.drawId !== null && (cue.drawId !== mine.drawId || cue.screen !== mine.screen || cue.take !== mine.take);
}
