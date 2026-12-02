import { container } from "tsyringe";
import { HostAgent } from "@octopus/session-hub";
import { readJackpotCue, type JackpotCue } from "@model/mirror-cue";
import type { DrawStore } from "@control/draw/draw-store";
import type { DrawMemberResponse } from "@control/draw/dto/draw-member-response";
import type { MemberDto } from "@control/member/dto/member-dto";
import type { PrizeDto } from "@control/prize/dto/prize-dto";
import type { Step } from "./action-queue";
import type { DrawFlowController, DrawFlowDeps } from "./draw-flow-controller";
import { createCuePublisher, type CuePublisherDeps } from "./mirror-cue-publisher";
import { createMirrorDraw } from "./mirror-draw";
import { readMirrorResult } from "./mirror-material";
import { performResume, type DrawOutcome, type PerformDrawDeps } from "./perform-draw";

export interface DrawMirrorLinkDeps extends Omit<CuePublisherDeps, "localStore"> {
  flow: () => DrawFlowController;
  store: () => DrawStore;
  members: () => MemberDto[];
  prizes: () => PrizeDto[];
  setRound(round: number): void;
  performDeps: PerformDrawDeps;
  preload(memberRes: DrawMemberResponse): Promise<void>;
  /** 抽選の材料を画面の状態に反映し、そのサイクルのステップを返す。 */
  apply(outcome: DrawOutcome): Step[];
  /** 当選者を引き直した回のステップを返す(`apply` のあとに呼ぶ)。 */
  skipSteps(outcome: DrawOutcome): Step[];
  resetStage(): void;
  /** メンバー抽選の待機画面を出す・そのまま次の抽選を始める・出す前の画面に戻す。 */
  showWaiting(): void;
  acceptWaiting(): void;
  leaveWaiting(): void;
}

/**
 * 抽選画面と副ホストのつなぎ。主ホストでは、副ホスト向けの合図を公開する。副ホストでは、進行役の部品を
 * 「抽選する」から「主ホストの合図に合わせる」ものに差し替え、キー操作ではなく合図で進める。
 */
export function createDrawMirrorLink(deps: DrawMirrorLinkDeps) {
  const agent = container.isRegistered(HostAgent) ? container.resolve(HostAgent) : null;
  const cue = createCuePublisher({ ...deps, localStore: () => deps.store().kind === "rehearsal" });

  const build = async (from: JackpotCue): Promise<Step[]> => {
    const pending = await readMirrorResult(deps.store(), from, deps.members(), deps.prizes());
    const outcome = await performResume(deps.performDeps, pending);
    await deps.preload(outcome.memberRes);
    deps.acceptWaiting();
    deps.setRound(from.round);
    const steps = deps.apply({ ...outcome, prizeCounts: from.counts ?? outcome.prizeCounts });
    return from.take > 0 ? deps.skipSteps(outcome) : steps;
  };

  const mirror = agent?.mirroring
    ? createMirrorDraw({ flow: deps.flow, build, resetStage: deps.resetStage, drawId: () => deps.result()?.drawId ?? null })
    : null;
  let unsubscribe: (() => void) | null = null;

  return {
    mirror: mirror !== null,
    cue,
    stepStarted(): void {
      if (mirror) mirror.stepStarted();
      else cue.stepStarted();
    },
    /** 進行役の部品。主ホスト(と、セッションの外の実行)はそのまま。 */
    flowDeps(base: DrawFlowDeps): DrawFlowDeps {
      if (!mirror) return base;
      return {
        ...base,
        nextCycle: async () => {
          const next = await mirror.nextCycle();
          if (next.kind === "finished") deps.leaveWaiting();
          return next;
        },
        nextReady: mirror.nextReady,
        onWaiting: deps.showWaiting,
        // 副ホストの画面には、エラーのダイアログを出さない(主ホストの次の操作で、合図から作り直す)
        onDrawError: (e) => {
          deps.leaveWaiting();
          console.error("[DrawMirror] failed to follow the primary host", e);
        },
        onStarted: () => {
          mirror.pressStarted();
          base.onStarted?.();
        },
        // 次の画面へは、主ホストの画面の切り替えで進む
        onLeave: () => undefined,
        onSettled: mirror.settled,
      };
    },
    /** 副ホスト: 画面の準備ができたあとに呼ぶ。主ホストの合図を受け始める。 */
    start(): void {
      if (!mirror || !agent) return;
      const read = () => {
        const next = readJackpotCue(agent.connection.state.roomState?.data);
        mirror.update(next && next.demoDraw === deps.demoDraw ? next : null);
      };
      unsubscribe = agent.connection.subscribe(read);
      read();
    },
    dispose(): void {
      unsubscribe?.();
      mirror?.dispose();
      cue.dispose();
    },
  };
}
