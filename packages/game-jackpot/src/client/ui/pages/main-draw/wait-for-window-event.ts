import { DrawCancelledError } from "./cancellation";

/**
 * window のイベントを待つ。来なくても fallbackMs で先へ進む(演出の完了通知が来ない場合に止まらないため)。
 * afterListening は、リスナーを登録した直後に呼ぶ(登録前に通知が飛ぶ競合を避けるため、表示の切り替えはここで行う)。
 * `signal` が打ち切られたら、リスナーとタイマーを外して `DrawCancelledError` にする(afterListening も呼ばない)。
 */
export function waitForWindowEvent(
  name: string,
  fallbackMs: number,
  afterListening?: () => void,
  signal?: AbortSignal
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new DrawCancelledError());
    const cleanup = () => {
      window.removeEventListener(name, finish);
      signal?.removeEventListener("abort", onAbort);
      clearTimeout(timer);
    };
    const finish = () => {
      cleanup();
      resolve();
    };
    const onAbort = () => {
      cleanup();
      reject(new DrawCancelledError());
    };
    const timer = setTimeout(finish, fallbackMs);
    window.addEventListener(name, finish);
    signal?.addEventListener("abort", onAbort, { once: true });
    afterListening?.();
  });
}
