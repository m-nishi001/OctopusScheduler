import { getCurrentInstance, onUnmounted, ref } from 'vue';
import { usePolling } from './use-polling';

const PULL_INTERVAL_MS = 60000;

/**
 * 画面を出している間、サーバーの内容を端末の控えに取り込む。開いたとき・一定間隔・タブに戻ったときに行う。
 * 失敗している間は `failed` が true(画面は「端末の控えを表示中」と出して、`retry` を勧める)。
 */
export function usePull(pull: () => Promise<void>, intervalMs: number = PULL_INTERVAL_MS) {
  const failed = ref(false);

  const retry = async () => {
    try {
      await pull();
      failed.value = false;
    } catch (error) {
      console.warn('最新の取得に失敗しました', error);
      failed.value = true;
    }
  };

  const { start, stop } = usePolling(retry, intervalMs, { immediate: true });
  const onVisible = () => {
    if (document.visibilityState === 'visible') void retry();
  };
  document.addEventListener('visibilitychange', onVisible);

  const cleanup = () => {
    document.removeEventListener('visibilitychange', onVisible);
    stop();
  };
  if (getCurrentInstance()) onUnmounted(cleanup);
  start();

  return { failed, retry, cleanup };
}
