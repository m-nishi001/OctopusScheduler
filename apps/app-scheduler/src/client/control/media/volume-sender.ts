import type { AudioVolumes } from "@octopus/session-hub";

/** スライダーを動かしている間に、音量の指示を送る最短の間隔(ミリ秒)。サーバーへの書き込みを抑える。 */
export const VOLUME_SEND_INTERVAL_MS = 200;

export interface VolumeSender {
  /** 変えた項目を積む。間隔をあけて、まとめて送る(最初の1回はすぐ送る)。 */
  change(patch: Partial<AudioVolumes>): void;
  /** 手を離した: 間隔を待たずに、いまの値を送る。 */
  commit(patch: Partial<AudioVolumes>): void;
  /** 待っている送信を取りやめる。 */
  dispose(): void;
}

/** 音量の指示を間引いて送る。送る順が入れ替わらないよう、前の送信が終わってから次を送る。 */
export function createVolumeSender(send: (patch: Partial<AudioVolumes>) => Promise<unknown>, onError: (error: unknown) => void): VolumeSender {
  let pending: Partial<AudioVolumes> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let chain: Promise<unknown> = Promise.resolve();

  const flush = () => {
    const patch = pending;
    if (!patch) return;
    pending = null;
    chain = chain.then(() => send(patch)).catch(onError);
  };
  const stopTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const startWindow = () => {
    timer = setTimeout(() => {
      timer = null;
      if (!pending) return;
      flush();
      startWindow();
    }, VOLUME_SEND_INTERVAL_MS);
  };

  return {
    change(patch) {
      pending = { ...pending, ...patch };
      if (timer !== null) return;
      flush();
      startWindow();
    },
    commit(patch) {
      pending = { ...pending, ...patch };
      stopTimer();
      flush();
    },
    dispose() {
      stopTimer();
      pending = null;
    },
  };
}
