import { getCurrentScope, onScopeDispose, ref } from 'vue';
import { container } from 'tsyringe';
import type { QuizSessionScope } from '../../../server/quiz-api-contract';
import { QuizRoundGateway } from '../../model/quiz-round-gateway';
import type { OpenedRound } from '../../model/quiz-round-gateway';

export type AnswerWindowPhase = 'answering' | 'closing' | 'closed';

export interface UseAnswerWindowDeps {
  gateway?: Pick<QuizRoundGateway, 'open' | 'close'>;
}

export interface AnswerWindowOption {
  no: number;
  text: string;
}

export interface StartAnswerWindowArgs {
  quizId: string;
  timeLimit: number;
  options: AnswerWindowOption[];
  scope: QuizSessionScope;
  /** 受付が開始できたとき(セッションのホストとして接続している場合)。締切(サーバ時刻)を受け取る。 */
  onOpened?: (round: OpenedRound) => void;
  /** タイマー終了・手動停止のどちらでも、締切処理が始まる直前に一度だけ呼ばれる。開いた回が締切済みだったときも一度呼ぶ。 */
  onFinish?: () => void;
}

/**
 * クイズの回答受付ウィンドウ(カウントダウン + 受付開始/終了)を管理するcomposable。
 *
 * 受付の締切はセッション基盤(サーバ時刻)が持つので、このタイマーは表示用。開始時にサーバから
 * 返る残り時間でカウントダウンを揃え、ホストのリロードや端末の時計ずれがあっても参加者の
 * 画面と同じ時刻に終わる。タイマー終了時の自動締切と、管理者の「今すぐ受付停止」からの
 * 手動締切は同じ finish() に集約し、二重に締切処理が走らないようにする。
 */
export function useAnswerWindow(deps?: UseAnswerWindowDeps) {
  const gateway = deps?.gateway ?? container.resolve(QuizRoundGateway);

  const timeLeft = ref(0);
  const phase = ref<AnswerWindowPhase>('answering');
  const errorMessage = ref<string | null>(null);

  let timer: ReturnType<typeof setInterval> | undefined;
  let currentQuizId = '';
  let currentScope: QuizSessionScope = 'live';
  let onFinishCallback: (() => void) | undefined;
  /** 画面を離れた。以降は、タイマーを作らず、締切処理も始めない。 */
  let disposed = false;

  async function finish(): Promise<void> {
    if (phase.value !== 'answering' || disposed) return;
    phase.value = 'closing';
    if (timer) {
      clearInterval(timer);
      timer = undefined;
    }
    onFinishCallback?.();

    errorMessage.value = null;

    try {
      await gateway.close(currentQuizId, currentScope);
    } catch (err) {
      // 締切はサーバ側の時刻でも自動的に来るので、失敗しても進行は止めない。
      console.error('Failed to close the answer round', err);
      errorMessage.value = '受付終了の通知に失敗しました(締切時刻には自動で終了します)。';
    }
    phase.value = 'closed';
  }

  /** サーバーの回がすでに締め切られている。締切の通知は送らず、締切後の表示にする。 */
  function showClosed(): void {
    if (phase.value !== 'answering' || disposed) return;
    timeLeft.value = 0;
    onFinishCallback?.();
    phase.value = 'closed';
  }

  async function start(args: StartAnswerWindowArgs): Promise<void> {
    currentQuizId = args.quizId;
    currentScope = args.scope;
    onFinishCallback = args.onFinish;
    phase.value = 'answering';
    timeLeft.value = args.timeLimit;

    // 受付は出題の瞬間に開く(エントリー画面などに回答されないように)。
    try {
      const round = await gateway.open(args.quizId, args.scope, args.options, args.timeLimit);
      // 受付を開く通信の間に画面を離れていたら、状態を公開し直さない(onOpened を呼ばない)
      if (disposed) return;
      // 締め切った回を開き直した(ホストの再読み込み・同じ問題の出し直し): 締切済みとして表示し、時間は数えない
      if (round && !round.open) {
        showClosed();
        return;
      }
      if (round) {
        timeLeft.value = Math.max(0, Math.ceil(round.remainingMs / 1000));
        args.onOpened?.(round);
      }
    } catch (e) {
      if (disposed) return;
      console.error('Failed to open the answer round', e);
      errorMessage.value = '回答の受付を開始できませんでした。';
    }

    // 受付を開く通信の間に画面を離れていたら、離れたあとに動くタイマー(締切処理の呼び出し)を作らない
    if (disposed) return;
    timer = setInterval(() => {
      timeLeft.value--;
      if (timeLeft.value <= 0) {
        void finish();
      }
    }, 1000);
  }

  function emergencyStop(): void {
    void finish();
  }

  // 画面を離れたら、タイマーを止める。コンポーネントの中でも、effectScope の中でも働く。
  if (getCurrentScope()) {
    onScopeDispose(() => {
      disposed = true;
      if (timer) clearInterval(timer);
      timer = undefined;
    });
  }

  return { timeLeft, phase, errorMessage, start, emergencyStop };
}
