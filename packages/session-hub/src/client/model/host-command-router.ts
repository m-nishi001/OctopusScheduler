import { effectScope, watch, type Ref } from "vue";
import { ADVANCE_COMMAND, isSameStep, readAdvanceStep, type ScreenStep } from "../../shared/next-step";
import type { Command } from "../../shared/session-types";

export type CommandGuard = (command: Command) => boolean;

export type CommandHandler = (command: Command) => void | Promise<void>;

export interface SteppedAdvance<S extends ScreenStep = ScreenStep> {
  nextStep: Readonly<Ref<S>>;
  advance(step: S): void | Promise<void>;
}

interface Registration {
  handler: CommandHandler;
  stepped: SteppedAdvance | null;
}

/**
 * ホストが受け取ったコマンドを、ゲーム名前空間(`command.game`)ごとの処理へ振り分ける。
 * 各ゲーム/機能が自分の名前空間のハンドラを登録する(例: "session" / "jackpot" / "quiz")。
 * 未登録の名前空間のコマンドは無視する(新しい管理画面が古いホストにコマンドを送っても壊れない)。
 */
export class HostCommandRouter {
  private readonly registrations = new Map<string, Registration>();
  private guard: CommandGuard | null = null;

  constructor(
    private readonly onNextStepChange: () => void = () => undefined,
    /** この端末が処理するコマンドか。false のコマンドは、届いてもローカルで発行しても破棄する(副ホスト)。 */
    private readonly accepts: (command: Command) => boolean = () => true
  ) {}

  /** 振り分ける前の確認を差し込む。false を返したコマンドは破棄する(例: 古い画面を見て押された主ボタン)。 */
  setGuard(guard: CommandGuard | null): void {
    this.guard = guard;
  }

  /** 登録する。戻り値は登録解除関数(画面の破棄時に呼ぶ)。同じ名前空間は後勝ち。 */
  register<S extends ScreenStep>(game: string, handler: CommandHandler, stepped: SteppedAdvance<S> | null): () => void {
    const registration: Registration = { handler, stepped };
    this.registrations.set(game, registration);
    const scope = effectScope(true);
    if (stepped) {
      scope.run(() =>
        watch(
          () => stepped.nextStep.value,
          (step, previous) => {
            if (!isSameStep(step, previous)) this.onNextStepChange();
          },
          { immediate: true, flush: "post" }
        )
      );
    }
    return () => {
      scope.stop();
      if (this.registrations.get(game) === registration) this.registrations.delete(game);
    };
  }

  nextSteps(): Record<string, ScreenStep> {
    return Object.fromEntries([...this.registrations].flatMap(([game, { stepped }]) => (stepped ? [[game, stepped.nextStep.value]] : [])));
  }

  async dispatch(command: Command): Promise<void> {
    if (!this.accepts(command)) return;
    if (this.guard && !this.guard(command)) return;
    const registration = this.registrations.get(command.game);
    if (!registration) return;
    const { handler, stepped } = registration;
    if (command.type !== ADVANCE_COMMAND) {
      await handler(command);
      return;
    }
    if (!stepped) return;
    const current = stepped.nextStep.value;
    if (isSameStep(readAdvanceStep(command.payload), current)) await stepped.advance(current);
  }

  has(game: string): boolean {
    return this.registrations.has(game);
  }
}
