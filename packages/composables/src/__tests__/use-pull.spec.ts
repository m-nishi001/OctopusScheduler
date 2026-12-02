// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePull } from '../use-pull';

describe('usePull', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('開いたとき・一定間隔・タブに戻ったときに取り込み、失敗している間だけ failed', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const pull = vi.fn(async () => undefined);
    pull.mockRejectedValueOnce(new Error('offline'));
    const { failed, retry, cleanup } = usePull(pull, 1000);
    await vi.advanceTimersByTimeAsync(0);
    expect(failed.value).toBe(true);
    await retry();
    expect(failed.value).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(pull).toHaveBeenCalledTimes(3);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(pull).toHaveBeenCalledTimes(4);
    cleanup();
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(pull).toHaveBeenCalledTimes(4);
  });
});
