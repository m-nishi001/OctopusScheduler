import { describe, expect, it, vi } from 'vitest';
import { describeSaveFailure, SAVE_FAILED_MESSAGE, useSave } from '../use-save';

const named = (name: string, message: string) => Object.assign(new Error(message), { name });

describe('useSave', () => {
  it('実行中は次を受け付けず、成功なら true', async () => {
    const { saving, failure, run } = useSave();
    let finish!: () => void;
    const first = run(() => new Promise<void>((resolve) => (finish = resolve)));
    expect(saving.value).toBe(true);
    expect(await run(async () => undefined)).toBe(false);
    finish();
    expect(await first).toBe(true);
    expect(saving.value).toBe(false);
    expect(failure.value).toBeNull();
  });

  it('失敗は理由を持ち、次の実行か clear で消える', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { failure, run, clear } = useSave();
    expect(await run(async () => Promise.reject(new Error('offline')))).toBe(false);
    expect(failure.value).toEqual({ message: SAVE_FAILED_MESSAGE, stale: false });
    clear();
    expect(failure.value).toBeNull();
  });

  it('他の人の更新は stale、直せる入力の誤りは理由を出す', () => {
    expect(describeSaveFailure(named('StaleEditError', '他の人が更新しました。上書きはしていません'))).toEqual({
      message: '他の人が更新しました。上書きはしていません',
      stale: true,
    });
    expect(describeSaveFailure(named('SaveInputError', '同じ名前'))).toMatchObject({ message: expect.stringContaining('同じ名前'), stale: false });
  });
});
