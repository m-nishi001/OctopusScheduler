import { singleton } from "tsyringe";
import { readonly, ref } from "vue";
import { executeAppEvent, type AppEvent } from "./app-event";

/** 開始してから終了するまでの待ち時間(ミリ秒)。 */
export function eventWaitMs(event: AppEvent): number {
  const baseMs = 5000;
  switch (event.type) {
    case "AudioEvent":
      return baseMs + (event.fadeOutSec || 0) * 1000;
    case "ScreenEvent":
      return baseMs;
    case "TransitionPageEvent":
      return baseMs + (event.fadeOutDuration || 0) * 1000;
  }
}

/** `ms` 待つ。打ち切られたら、タイマーを消してすぐ解決する。 */
function waitOrAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

/**
 * 予定イベントの手動実行(1件ずつ、開始 → 待ち → 終了)。
 * 実行中に画面が切り替わる(スクリーンイベントは実行画面へ移る)ので、状態は画面の外に持ち、どの画面からでも中断できる。
 * 中断(中断ボタンか Escape)したら、そこで打ち切る。以降は開始も終了も実行しない。
 */
@singleton()
export class ScheduledEventRun {
  private readonly active = ref(false);
  /** 実行中か。画面はこれを見て中断ボタンを出す。 */
  readonly running = readonly(this.active);
  private aborter: AbortController | null = null;

  interrupt(): void {
    this.aborter?.abort();
  }

  /** `events` を順に実行する。実行中に呼ばれた分は無視する。実行の失敗は例外のまま返す。 */
  async run(events: readonly AppEvent[], execute: typeof executeAppEvent = executeAppEvent): Promise<void> {
    if (this.active.value) return;
    this.active.value = true;
    const aborter = new AbortController();
    this.aborter = aborter;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      this.interrupt();
    };
    document.addEventListener("keydown", onKeyDown);
    try {
      for (const event of events) {
        if (aborter.signal.aborted) break;
        await execute(event, true);
        await waitOrAbort(eventWaitMs(event), aborter.signal);
        if (aborter.signal.aborted) break;
        await execute(event, false);
      }
    } finally {
      document.removeEventListener("keydown", onKeyDown);
      this.aborter = null;
      this.active.value = false;
    }
  }
}
