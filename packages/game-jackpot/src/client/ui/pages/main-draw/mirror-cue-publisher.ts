import { container } from "tsyringe";
import { HostAgent } from "@octopus/session-hub";
import { CryptoIdGenerator } from "@model/common/crypto-id-generator";
import { CycleProgress, JACKPOT_CUE_NS, type JackpotCue } from "@model/mirror-cue";
import type { DrawResultDto } from "@control/draw/dto/draw-result-dto";
import type { PrizeCounts } from "@model/draw/half-remaining";
import type { DrawEndReason } from "@control/draw/dto/draw-progress";

export interface CuePublisherDeps {
  demoDraw: boolean;
  /** いま演出している抽選。 */
  result(): DrawResultDto | null;
  counts(): PrizeCounts | null;
  round(): number;
  /** 抽選の結果の置き場が、このホストのメモリだけか(副ホストは読めない)。 */
  localStore(): boolean;
}

/** 最後に合図を公開した画面。画面の切り替えで、古い画面の後片付けが新しい画面の合図を消さないようにする。 */
let owner: symbol | null = null;

/**
 * 主ホストの抽選画面で、副ホスト向けの合図({@link JackpotCue})を公開する。主ホストとして接続していなければ何もしない。
 */
export function createCuePublisher(deps: CuePublisherDeps) {
  const agent = container.isRegistered(HostAgent) ? container.resolve(HostAgent) : null;
  const screen = agent ? container.resolve(CryptoIdGenerator).nextId() : "";
  const self = Symbol("jackpot-cue");
  const progress = new CycleProgress();
  const takes = new Map<string, number>();
  let preview: JackpotCue["preview"];
  let counts: PrizeCounts | null = null;
  let disposed = false;

  const publish = (end?: JackpotCue["end"]): void => {
    if (!agent?.isPrimary || disposed) return;
    owner = self;
    const cue: JackpotCue = {
      screen,
      demoDraw: deps.demoDraw,
      drawId: progress.drawId,
      take: progress.take,
      presses: progress.presses,
      counts,
      round: deps.round(),
      ...(preview ? { preview } : {}),
      ...(end ? { end } : {}),
    };
    void agent.publishSlice(JACKPOT_CUE_NS, cue);
  };

  return {
    pressStarted: () => progress.pressStarted(),
    /** ステップを実行する直前に呼ぶ。 */
    stepStarted(): void {
      const result = deps.result();
      if (!result) return;
      const before = `${progress.drawId}:${progress.take}`;
      if (!progress.stepStarted(result.drawId, takes.get(result.drawId) ?? 0)) return;
      if (before !== `${progress.drawId}:${progress.take}`) {
        // 当選と景品の数は、抽選の最初に控える(確変の演出は、途中で表示用の景品に差し替える)
        counts = deps.counts();
        const { wonMember, wonPrize } = result;
        preview = deps.localStore() && wonMember && wonPrize ? { memberId: wonMember.id, prizeId: wonPrize.id, isKakuhen: result.isKakuhen } : undefined;
      }
      publish();
    },
    /** 当選者を飛ばして引き直した(次のステップから、同じ抽選の次の回)。 */
    retake(drawId: string): void {
      takes.set(drawId, (takes.get(drawId) ?? 0) + 1);
    },
    ended: (reason: DrawEndReason, eligibleMembers: number | null) => publish({ reason, eligibleMembers }),
    dispose(): void {
      disposed = true;
      if (!agent || owner !== self) return;
      owner = null;
      void agent.clearSlice(JACKPOT_CUE_NS);
    },
  };
}
