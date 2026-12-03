import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DataCategory } from "@octopus/session-hub";
import type { PrepareResult } from "./prepare-host-data";

const prepare = vi.fn<() => Promise<PrepareResult>>();
vi.mock("./prepare-host-data", () => ({ prepareHostData: () => prepare(), pullHostAssets: async () => undefined }));

import { hostDataBus } from "@octopus/composables";
import { mergePendingCategories, refreshHostData } from "./refresh-host-data";

/** 手動で完了させられる prepareHostData の1回分。 */
function deferred(): { promise: Promise<PrepareResult>; finish: (r: PrepareResult) => void } {
  let finish!: (r: PrepareResult) => void;
  const promise = new Promise<PrepareResult>((r) => (finish = r));
  return { promise, finish };
}
const OK: PrepareResult = { ok: true, errors: [] };
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

const emitted: DataCategory[][] = [];
let off: () => void;
beforeEach(() => {
  prepare.mockReset();
  emitted.length = 0;
  off?.();
  off = hostDataBus.on("dataUpdated", (c) => emitted.push(c));
});

describe("mergePendingCategories", () => {
  it("重複を除き、定義順に並べる。元の配列は変えない", () => {
    const a: DataCategory[] = ["prizes", "assets"];
    expect(mergePendingCategories(a, ["assets", "events"])).toEqual(["assets", "events", "prizes"]);
    expect(a).toEqual(["prizes", "assets"]);
  });
});

describe("refreshHostData", () => {
  it("実行中の呼び出しは進行中の1回にまとめ、成功で通知する", async () => {
    const d = deferred();
    prepare.mockReturnValueOnce(d.promise);
    const p1 = refreshHostData(["quizzes"]);
    expect(prepare).toHaveBeenCalledTimes(1);
    d.finish(OK);
    await expect(p1).resolves.toEqual(OK);
    expect(emitted).toEqual([["quizzes"]]);
  });

  it("実行中に来た分は併合し、終了後に1回だけ再実行する", async () => {
    const d1 = deferred();
    const d2 = deferred();
    prepare.mockReturnValueOnce(d1.promise).mockReturnValueOnce(d2.promise);
    const p1 = refreshHostData(["quizzes"]);
    const p2 = refreshHostData(["prizes"]);
    const p3 = refreshHostData(["quizzes", "members"]);
    expect(p3).toBe(p2);
    expect(prepare).toHaveBeenCalledTimes(1);
    d1.finish(OK);
    await p1;
    await flush();
    expect(prepare).toHaveBeenCalledTimes(2);
    d2.finish(OK);
    await p2;
    expect(emitted).toEqual([["quizzes"], ["members", "prizes", "quizzes"]]);
  });

  it("失敗したら通知せず、次の呼び出しは通常どおり成功できる", async () => {
    prepare.mockResolvedValueOnce({ ok: false, errors: ["クイズ: offline"] }).mockResolvedValueOnce(OK);
    await expect(refreshHostData(["quizzes"])).resolves.toEqual({ ok: false, errors: ["クイズ: offline"] });
    expect(emitted).toEqual([]);
    await expect(refreshHostData(["assets"])).resolves.toEqual(OK);
    expect(emitted).toEqual([["assets"]]);
  });

  it("購読解除後は通知されない", async () => {
    off();
    prepare.mockResolvedValueOnce(OK);
    await refreshHostData(["events"]);
    expect(emitted).toEqual([]);
  });
});
