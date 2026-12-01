import { ref } from 'vue';

/** 保存の失敗。`stale` は、他の人が先に更新していた(最新を読み込んで入れ直す)。 */
export interface SaveFailure {
  message: string;
  stale: boolean;
}

export const SAVE_FAILED_MESSAGE = '保存できませんでした。通信を確認して、もう一度保存してください';

/** 例外の名前で、利用者に出す文言を決める(他の人の更新・直せる入力の誤り・受け付けられないファイルは、その理由を出す)。 */
export function describeSaveFailure(error: unknown): SaveFailure {
  const { name, message } = (error ?? {}) as { name?: string; message?: string };
  if (name === 'StaleEditError') return { message: message!, stale: true };
  if (name === 'SaveInputError' || name === 'BlobRejectedError') return { message: `保存できませんでした。${message}`, stale: false };
  return { message: SAVE_FAILED_MESSAGE, stale: false };
}

/**
 * サーバーの応答まで待つ保存。同時に1つだけで、失敗の理由は、画面を閉じずにその場に出すために持っておく。
 *
 * @returns `saving` は実行中か。`run` は成功したら true、失敗か実行中なら false
 */
export function useSave() {
  const saving = ref(false);
  const failure = ref<SaveFailure | null>(null);
  const progress = ref('');

  async function run(task: () => Promise<void>): Promise<boolean> {
    if (saving.value) return false;
    saving.value = true;
    failure.value = null;
    progress.value = '';
    try {
      await task();
      return true;
    } catch (error) {
      console.error('保存エラー:', error);
      failure.value = describeSaveFailure(error);
      return false;
    } finally {
      saving.value = false;
    }
  }

  const clear = () => {
    failure.value = null;
  };

  return { saving, failure, progress, run, clear };
}
