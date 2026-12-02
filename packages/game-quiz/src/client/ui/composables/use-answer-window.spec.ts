import { describe, it, expect, vi, afterEach } from 'vitest';
import { effectScope } from 'vue';
import { useAnswerWindow } from './use-answer-window';

function createDeps(remainingMs = 3000) {
  return {
    gateway: {
      open: vi.fn().mockResolvedValue({ key: 'q1:live', open: true, deadlineMs: 1_000_000 + remainingMs, remainingMs }),
      close: vi.fn().mockResolvedValue(undefined),
    },
  };
}

const OPTIONS = [
  { no: 1, text: 'A' },
  { no: 2, text: 'B' },
];

describe('useAnswerWindow', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens the answer round and counts down using the server-provided remaining time', async () => {
    vi.useFakeTimers();
    const deps = createDeps(3000);
    const onOpened = vi.fn();
    const { timeLeft, phase, start } = useAnswerWindow(deps);

    await start({ quizId: 'q1', timeLimit: 10, options: OPTIONS, scope: 'live', onOpened });

    expect(deps.gateway.open).toHaveBeenCalledWith('q1', 'live', OPTIONS, 10);
    // the visible timer follows the server deadline, not the nominal time limit
    expect(timeLeft.value).toBe(3);
    expect(onOpened).toHaveBeenCalledWith(expect.objectContaining({ key: 'q1:live', deadlineMs: 1_003_000 }));

    await vi.advanceTimersByTimeAsync(1000);
    expect(timeLeft.value).toBe(2);
    expect(phase.value).toBe('answering');
  });

  it('a round that the server reports as already closed is shown closed: no countdown, no reopen, no second close', async () => {
    vi.useFakeTimers();
    const deps = createDeps();
    deps.gateway.open.mockResolvedValue({ key: 'q1:live', open: false, deadlineMs: 1_000_000, remainingMs: 0 });
    const onOpened = vi.fn();
    const onFinish = vi.fn();
    const { timeLeft, phase, start, emergencyStop } = useAnswerWindow(deps);
    await start({ quizId: 'q1', timeLimit: 20, options: OPTIONS, scope: 'live', onOpened, onFinish });

    expect(phase.value).toBe('closed');
    expect(timeLeft.value).toBe(0);
    expect(onOpened).not.toHaveBeenCalled();
    expect(onFinish).toHaveBeenCalledOnce();

    emergencyStop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(timeLeft.value).toBe(0);
    expect(onFinish).toHaveBeenCalledOnce();
    expect(deps.gateway.close).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a host reload mid-question resumes with the remaining time, not the full time limit', async () => {
    vi.useFakeTimers();
    const deps = createDeps(4200);
    const { timeLeft, start } = useAnswerWindow(deps);
    await start({ quizId: 'q1', timeLimit: 20, options: OPTIONS, scope: 'live' });
    expect(timeLeft.value).toBe(5); // ceil(4.2s)
  });

  it('finishes automatically when the timer reaches zero and closes the round', async () => {
    vi.useFakeTimers();
    const deps = createDeps(1000);
    const onFinish = vi.fn();
    const { timeLeft, phase, start } = useAnswerWindow(deps);

    await start({ quizId: 'q1', timeLimit: 1, options: OPTIONS, scope: 'live', onFinish });
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(0);

    expect(timeLeft.value).toBe(0);
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(deps.gateway.close).toHaveBeenCalledWith('q1', 'live');
    expect(phase.value).toBe('closed');
  });

  it('opens and closes the round on the given session scope (demo runs the real flow)', async () => {
    vi.useFakeTimers();
    const deps = createDeps(1000);
    const { start } = useAnswerWindow(deps);

    await start({ quizId: 'q1', timeLimit: 1, options: OPTIONS, scope: 'demo' });
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(0);

    expect(deps.gateway.open).toHaveBeenCalledWith('q1', 'demo', OPTIONS, 1);
    expect(deps.gateway.close).toHaveBeenCalledWith('q1', 'demo');
  });

  it('works without a session (the host is not connected): plain countdown using the time limit', async () => {
    vi.useFakeTimers();
    const deps = { gateway: { open: vi.fn().mockResolvedValue(null), close: vi.fn().mockResolvedValue(undefined) } };
    const onOpened = vi.fn();
    const { timeLeft, start } = useAnswerWindow(deps);
    await start({ quizId: 'q1', timeLimit: 7, options: OPTIONS, scope: 'live', onOpened });
    expect(timeLeft.value).toBe(7);
    expect(onOpened).not.toHaveBeenCalled();
  });

  it('emergencyStop() finishes immediately and prevents the timer from also finishing', async () => {
    vi.useFakeTimers();
    const deps = createDeps(10_000);
    const onFinish = vi.fn();
    const { timeLeft, phase, emergencyStop, start } = useAnswerWindow(deps);

    await start({ quizId: 'q1', timeLimit: 10, options: OPTIONS, scope: 'live', onFinish });
    emergencyStop();
    await vi.advanceTimersByTimeAsync(0);

    expect(phase.value).toBe('closed');
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(deps.gateway.close).toHaveBeenCalledTimes(1);

    // The interval should have been cleared, so further time passing must not
    // trigger a second finish() or further countdown.
    await vi.advanceTimersByTimeAsync(15000);
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(timeLeft.value).toBe(10);
  });

  it('calling emergencyStop() twice, or racing the timer, closes the round only once', async () => {
    vi.useFakeTimers();
    const deps = createDeps(1000);
    const { emergencyStop, start } = useAnswerWindow(deps);
    await start({ quizId: 'q1', timeLimit: 1, options: OPTIONS, scope: 'live' });
    emergencyStop();
    emergencyStop();
    await vi.advanceTimersByTimeAsync(2000);
    expect(deps.gateway.close).toHaveBeenCalledTimes(1);
  });

  it('a failure to open the round does not stop the visible countdown, and shows a warning', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const deps = { gateway: { open: vi.fn().mockRejectedValue(new Error('network error')), close: vi.fn().mockResolvedValue(undefined) } };
    const { timeLeft, errorMessage, start } = useAnswerWindow(deps);
    await start({ quizId: 'q1', timeLimit: 3, options: OPTIONS, scope: 'live' });
    expect(errorMessage.value).toContain('開始できませんでした');
    await vi.advanceTimersByTimeAsync(1000);
    expect(timeLeft.value).toBe(2);
  });

  it('a failure to close the round still lets the operator proceed (the server closes at the deadline anyway)', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const deps = createDeps(1000);
    deps.gateway.close.mockRejectedValue(new Error('network error'));
    const { phase, errorMessage, start } = useAnswerWindow(deps);
    await start({ quizId: 'q1', timeLimit: 1, options: OPTIONS, scope: 'live' });
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(0);
    expect(phase.value).toBe('closed');
    expect(errorMessage.value).toContain('自動で終了');
  });

  it('締切の通知を待つ間は closing で、onFinish が呼ばれる時点ですでに受付中ではない(同じ公開で段階が進む)', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const deps = createDeps(10_000);
    deps.gateway.close.mockImplementation(() => new Promise<void>((resolve) => (release = resolve)));
    const { phase, emergencyStop, start } = useAnswerWindow(deps);
    const atFinish: string[] = [];
    await start({ quizId: 'q1', timeLimit: 10, options: OPTIONS, scope: 'live', onFinish: () => atFinish.push(phase.value) });

    emergencyStop();
    expect(atFinish).toEqual(['closing']);
    expect(phase.value).toBe('closing');
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(phase.value).toBe('closed');
  });

  describe('画面を離れたとき', () => {
    it('離れたあとは、カウントダウンが進まず、受付を締める処理も呼ばれない', async () => {
      vi.useFakeTimers();
      const deps = createDeps(3000);
      const scope = effectScope();
      const window = scope.run(() => useAnswerWindow(deps))!;
      await window.start({ quizId: 'q1', timeLimit: 10, options: OPTIONS, scope: 'live' });

      scope.stop();
      await vi.advanceTimersByTimeAsync(10_000);

      expect(window.timeLeft.value).toBe(3);
      expect(deps.gateway.close).not.toHaveBeenCalled();
    });

    it('受付を開く通信の間に離れた場合、通信が終わってもタイマーを作らず、締めない', async () => {
      vi.useFakeTimers();
      let release!: (round: { key: string; open: boolean; deadlineMs: number; remainingMs: number }) => void;
      const deps = {
        gateway: {
          open: vi.fn(() => new Promise<{ key: string; open: boolean; deadlineMs: number; remainingMs: number }>((resolve) => (release = resolve))),
          close: vi.fn().mockResolvedValue(undefined),
        },
      };
      const scope = effectScope();
      const window = scope.run(() => useAnswerWindow(deps))!;
      const onOpened = vi.fn();
      const starting = window.start({ quizId: 'q1', timeLimit: 2, options: OPTIONS, scope: 'live', onOpened });

      scope.stop(); // 通信の返事を待つ間に画面を離れる
      release({ key: 'q1:live', open: true, deadlineMs: 0, remainingMs: 2000 });
      await starting;
      await vi.advanceTimersByTimeAsync(10_000);

      expect(onOpened).not.toHaveBeenCalled(); // 離れた画面の状態を公開し直さない
      expect(deps.gateway.close).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0); // 離れたあとに動くタイマーが残らない
    });

    it('離れたあとに手動で止められても、何もしない', async () => {
      vi.useFakeTimers();
      const deps = createDeps(3000);
      const scope = effectScope();
      const window = scope.run(() => useAnswerWindow(deps))!;
      await window.start({ quizId: 'q1', timeLimit: 10, options: OPTIONS, scope: 'live' });
      scope.stop();

      window.emergencyStop();
      await vi.advanceTimersByTimeAsync(0);
      expect(deps.gateway.close).not.toHaveBeenCalled();
    });
  });
});
