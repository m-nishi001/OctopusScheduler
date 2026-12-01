/** 抽選の進行が打ち切られた(画面を離れた・イベントを中断した)。失敗ではないので、利用者には知らせない。 */
export class DrawCancelledError extends Error {
  constructor() {
    super("抽選の進行は打ち切られました");
    this.name = "DrawCancelledError";
  }
}

/** 打ち切られていたら `DrawCancelledError`。通信や読み込みのあと、画面・音・保存先に触れる前に呼ぶ。 */
export function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DrawCancelledError();
}

/**
 * `signal` が打ち切られたら、`work` の完了を待たずに `DrawCancelledError` にする(演出の完了が来なくても止まれるように)。
 * `work` のあとからの失敗は、握りつぶす(打ち切ったあとのもの)。
 */
export function untilCancelled<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DrawCancelledError());
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}
