import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVolumeSender, VOLUME_SEND_INTERVAL_MS } from "./volume-sender";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("createVolumeSender", () => {
  it("最初の変更はすぐ送り、間隔の中の変更はまとめて最後の値だけを送る", async () => {
    const sent: unknown[] = [];
    const sender = createVolumeSender(async (p) => void sent.push(p), vi.fn());
    sender.change({ master: 90 });
    sender.change({ master: 80 });
    sender.change({ venue: 10, master: 70 });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([{ master: 90 }]);
    await vi.advanceTimersByTimeAsync(VOLUME_SEND_INTERVAL_MS);
    expect(sent).toEqual([{ master: 90 }, { master: 70, venue: 10 }]);
    await vi.advanceTimersByTimeAsync(VOLUME_SEND_INTERVAL_MS * 3);
    expect(sent).toHaveLength(2);
  });

  it("手を離したら、間隔を待たずに送る", async () => {
    const sent: unknown[] = [];
    const sender = createVolumeSender(async (p) => void sent.push(p), vi.fn());
    sender.change({ master: 90 });
    sender.change({ master: 50 });
    sender.commit({ master: 40 });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([{ master: 90 }, { master: 40 }]);
    await vi.advanceTimersByTimeAsync(VOLUME_SEND_INTERVAL_MS * 3);
    expect(sent).toHaveLength(2);
  });

  it("前の送信が終わるまで次を送らない(順が入れ替わらない)。失敗は知らせて、次を送る", async () => {
    let fail: (e: unknown) => void = () => undefined;
    const calls: unknown[] = [];
    const onError = vi.fn();
    const sender = createVolumeSender((p) => {
      calls.push(p);
      return calls.length === 1 ? new Promise((_, reject) => (fail = reject)) : Promise.resolve();
    }, onError);
    sender.commit({ master: 1 });
    sender.commit({ master: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual([{ master: 1 }]);
    fail(new Error("offline"));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual([{ master: 1 }, { master: 2 }]);
    expect(onError).toHaveBeenCalledOnce();
  });

  it("dispose のあとは、待っていた分を送らない", async () => {
    const send = vi.fn(async () => undefined);
    const sender = createVolumeSender(send, vi.fn());
    sender.change({ master: 90 });
    sender.change({ master: 80 });
    sender.dispose();
    await vi.advanceTimersByTimeAsync(VOLUME_SEND_INTERVAL_MS * 3);
    expect(send).toHaveBeenCalledOnce();
  });
});
