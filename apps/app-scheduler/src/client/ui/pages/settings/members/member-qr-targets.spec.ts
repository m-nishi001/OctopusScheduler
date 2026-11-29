import { describe, expect, it, vi } from "vitest";
import { inQrBatches, memberQrTargets } from "./member-qr-targets";

const members = [
  { id: "admin", name: "管理者", isAdmin: true },
  { id: "a", name: "A", hasLoginKey: true },
  { id: "b", name: "B" },
];

describe("memberQrTargets", () => {
  it("管理者を除いて、選択中・全員・未発行を分ける", () => {
    const t = memberQrTargets(members, ["admin", "a", "ghost"]);
    expect(t.selected.map((m) => m.id)).toEqual(["a"]);
    expect(t.all.map((m) => m.id)).toEqual(["a", "b"]);
    expect(t.missing.map((m) => m.id)).toEqual(["b"]);
  });
});

describe("inQrBatches", () => {
  it("10件ずつ順に処理して、進捗を知らせる", async () => {
    const items = Array.from({ length: 23 }, (_, i) => i);
    const sizes: number[] = [];
    const progress = vi.fn();
    await inQrBatches(items, async (batch) => void sizes.push(batch.length), progress);
    expect(sizes).toEqual([10, 10, 3]);
    expect(progress.mock.calls.map((c) => c[0])).toEqual([10, 20, 23]);
  });

  it("失敗したら、そこで中断する", async () => {
    const run = vi.fn(async (_batch: number[]) => undefined).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("boom"));
    const progress = vi.fn();
    await expect(inQrBatches(Array.from({ length: 30 }, (_, i) => i), run, progress)).rejects.toThrow("boom");
    expect(run).toHaveBeenCalledTimes(2);
    expect(progress.mock.calls.map((c) => c[0])).toEqual([10]);
  });
});
