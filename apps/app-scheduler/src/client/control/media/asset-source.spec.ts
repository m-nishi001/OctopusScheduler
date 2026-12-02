import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import { AssetSource } from "./asset-source";

const blob = (text: string, type = "image/png") => new Blob([text], { type });

/** 外から解決できる Promise。 */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup(local: Record<string, Blob> = {}) {
  const store = { ...local };
  const repository = {
    getAssetById: vi.fn(async (id: string) => (store[id] ? { id, blob: store[id] } : null)),
    pullRemote: vi.fn(async (id: string) => {
      store[id] = blob(`remote-${id}`);
      return { id, blob: store[id] };
    }),
  };
  return { repository, source: new AssetSource(repository as never), store };
}

describe("AssetSource.ensure", () => {
  it("手元にあれば、サーバーへは行かずにそれを返す", async () => {
    const mine = blob("mine");
    const { source, repository } = setup({ a: mine });
    expect(await source.ensure("a")).toBe(mine);
    expect(repository.pullRemote).not.toHaveBeenCalled();
  });

  it("手元に無ければサーバーから取って返し、次からは手元のものを使う", async () => {
    const { source, repository } = setup();
    const first = await source.ensure("a");
    expect(first.size).toBe("remote-a".length);
    expect(await source.ensure("a")).toBe(first);
    expect(repository.pullRemote).toHaveBeenCalledOnce();
  });

  it("中身が空の素材は、取れていないものとして取り直す", async () => {
    const { source, repository } = setup({ a: new Blob([]) });
    expect((await source.ensure("a")).size).toBe("remote-a".length);
    expect(repository.pullRemote).toHaveBeenCalledOnce();
  });

  it("同時に呼んでも、取りに行くのは1回だけ", async () => {
    const { source, repository, store } = setup();
    const gate = deferred<void>();
    repository.pullRemote.mockImplementation(async (id: string) => {
      await gate.promise;
      store[id] = blob("x");
      return { id, blob: store[id] };
    });
    const first = source.ensure("a");
    const second = source.ensure("a");
    gate.resolve();
    expect(await first).toBe(await second);
    expect(repository.pullRemote).toHaveBeenCalledOnce();
  });

  it("失敗しても、次の呼び出しでもう一度取る", async () => {
    const { source, repository } = setup();
    repository.pullRemote.mockRejectedValueOnce(new Error("offline"));
    await expect(source.ensure("a")).rejects.toThrow("offline");
    expect((await source.ensure("a")).size).toBe("remote-a".length);
    expect(repository.pullRemote).toHaveBeenCalledTimes(2);
  });
});
