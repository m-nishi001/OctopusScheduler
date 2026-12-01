import { computed, onScopeDispose, shallowRef, type Ref } from "vue";
import { container } from "tsyringe";
import { HostAgent } from "@octopus/session-hub";
import { QuizRoundGateway } from "../../model/quiz-round-gateway";
import { QUIZ_NAMESPACE } from "../../model/quiz-host-state";
import type { QuizHostState } from "../../model/quiz-host-state";

export interface QuizAdvance<P extends object> {
  position: Readonly<Ref<P>>;
  run(position: P): void;
}

export const WHOLE_SCREEN: Readonly<Ref<object>> = shallowRef({});

export interface QuizHostHandlers<P extends object> {
  /** 管理端末の「次へ」。画面の Enter キーと同じ進行を、その画面が明示的に渡す。 */
  advance: QuizAdvance<P>;
  /** 回答受付を今すぐ締め切る(出題画面のみ)。 */
  closeAnswers?(): void;
}

export interface QuizHost {
  /** いまの画面の状態を公開する。画面を離れたあとは何もしない。 */
  publish(state: QuizHostState): void;
  /** イベントの中断で画面を離れるところか。中断で離れるときは、画面の後片付けで結果の保存を始めない。 */
  isAborting(): boolean;
  /** ホストとして接続中なら、終了後に戻るロビーのパス。ホストでなければ null(プレビューなど)。 */
  lobbyPath(): string | null;
  /** ホストとして接続中なら、終了後に戻る画面のパス(開始前の画面。無ければロビー)。ホストでなければ null。 */
  returnPath(): string | null;
}

const NAMESPACE = QUIZ_NAMESPACE;

/**
 * クイズの表示画面(ホスト端末)で使う。セッションのホストとして接続している場合だけ、
 * 管理端末からの quiz.* コマンドを受け付け、画面の状態を公開する。
 * 必ずコンポーネントの setup() の同期実行中に呼ぶ(破棄時の後片付けを登録するため)。
 */
export function useQuizHost<P extends object>(handlers: QuizHostHandlers<P>): QuizHost {
  if (!container.isRegistered(HostAgent)) return { publish: () => undefined, isAborting: () => false, lobbyPath: () => null, returnPath: () => null };
  const agent = container.resolve(HostAgent);
  const gateway = container.resolve(QuizRoundGateway);

  const screenInstanceId = crypto.randomUUID();
  const { advance } = handlers;

  const off = agent.router.register(
    NAMESPACE,
    (command) => {
      if (command.type === "closeAnswers") handlers.closeAnswers?.();
    },
    {
      nextStep: computed(() => ({ ...advance.position.value, screenInstanceId })),
      advance: (step) => advance.run(step),
    }
  );
  /** 画面を離れた。遅れて届いた公開で、取り下げた状態を出し直さない。 */
  let disposed = false;
  onScopeDispose(() => {
    disposed = true;
    off();
    gateway.clear();
  });
  return {
    publish: (state) => {
      if (!disposed) gateway.publish(state);
    },
    isAborting: () => agent.aborting,
    lobbyPath: () => agent.lobbyPath,
    returnPath: () => agent.returnPath,
  };
}
