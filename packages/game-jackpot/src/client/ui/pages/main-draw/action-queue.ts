import { shallowRef } from "vue";
import { DrawCancelledError } from "./cancellation";

/**
 * 抽選の進行ステップ。Enterキー(または遠隔の「次へ」)で、pause のステップまで連続して実行される。
 *
 * - label: 遠隔操作が「いま次に実行されるのがルーレットを止める操作か」を知るための目印
 *   (参加者のスマホに停止ボタンを出す)。
 * - pause: 実行し終えたら次のEnterを待つ。
 */
export interface Step {
  label?: string;
  pause?: boolean;
  run: () => Promise<void>;
}

/** 指定した秒数だけ待つ。`signal` が打ち切られたら、タイマーを消して `DrawCancelledError` にする。 */
export const delay = (seconds: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DrawCancelledError());
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DrawCancelledError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, seconds * 1000);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/** 進行のステップを作る。`label` は、いま次に実行されるのがどの操作かを遠隔操作が知るための目印。 */
export const step = (run: () => Promise<void> | void, label?: string): Step => ({
  run: async () => {
    await run();
  },
  label,
});

/**
 * 指定秒数待ってから、次のEnterを待つ。この待ちは進行中の扱いなので、その間の進行操作は受け付けない(連打の二重実行を防ぐ)。
 * 秒数は「演出が落ち着くまでに要る時間」。必要な分だけにする(長いほど、操作を受け付けるのが遅れる)。
 * `wait` を渡すと待ち方を差し替えられる(テストで時間を進めずに確かめる)。
 */
export const pause = (seconds = 1, wait: (seconds: number) => Promise<void> = delay): Step => ({
  run: () => wait(seconds),
  pause: true,
});

/** 抽選の進行ステップの待ち行列。Enter(または遠隔の「次へ」)のたびに、`pause` のステップまで連続して実行する。 */
export class ActionQueue {
  private readonly entries = shallowRef<ReadonlyArray<{ id: number; step: Step }>>([]);
  private issuedIds = 0;
  /** ステップを取り出して実行する直前に呼ばれる(ラベルが無ければ undefined)。 */
  onDequeue: ((label: string | undefined) => void) | null = null;

  get nextStepId(): number | null {
    return this.entries.value[0]?.id ?? null;
  }

  addCycle(steps: Step[]) {
    this.entries.value = [...this.entries.value, ...steps.map((step) => ({ id: ++this.issuedIds, step }))];
  }

  /** 積んであるステップをすべて捨てる(当選者を飛ばして、いまのサイクルを組み直すとき)。 */
  clear(): void {
    this.entries.value = [];
  }

  dequeue(): Step | undefined {
    const [head, ...rest] = this.entries.value;
    if (!head) return undefined;
    this.entries.value = rest;
    this.onDequeue?.(head.step.label);
    return head.step;
  }

  /** 次に実行されるステップのラベル(取り出さない)。 */
  peekLabel(): string | undefined {
    return this.entries.value[0]?.step.label;
  }

  isEmpty(): boolean {
    return this.entries.value.length === 0;
  }
}
