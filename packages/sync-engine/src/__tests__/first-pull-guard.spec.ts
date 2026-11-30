import "reflect-metadata";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FixedConcurrencyPolicy } from "@octopus/infrastructures/testing";
import { LocalStorageService } from "@octopus/client-common/storage/local-storage-service";
import { APP_META_DB } from "@octopus/client-common/storage/app-indexeddb-manager";
import { resolveSyncAction } from "../conflict-resolution";
import { SyncRunner } from "../sync-runner";
import type { SyncSnapshot, SyncTarget } from "../sync-target";

const meta = new LocalStorageService(APP_META_DB, "meta");
const wipedState = (wiping = false) => ({ epoch: "e1", instanceId: wiping ? null : "a", wiping });

type Snap = SyncSnapshot<string> | null;

/** 呼ばれた向きを控える同期対象。 */
function makeTarget(local: Snap, remote: Snap, overrides: Partial<SyncTarget<string, string>> = {}) {
  const calls: string[] = [];
  const target: SyncTarget<string, string> = {
    id: "list",
    kind: "list",
    getLocal: async () => local,
    getRemote: async () => remote,
    push: async () => void calls.push("push"),
    pull: async () => void calls.push("pull"),
    ...overrides,
  };
  return { calls, target };
}

const run = async (target: SyncTarget<string, string>) => (await new SyncRunner(new FixedConcurrencyPolicy(1)).run([target as SyncTarget])).results[0];

/** 消した直後に端末で作った、新しいレコードと、サーバーの古いレコード。 */
const newerLocal = { data: "ほぼ空", updatedAt: 200 };
const olderRemote = { data: "サーバーの全部", updatedAt: 100 };

describe("resolveSyncAction(preferRemote)", () => {
  it("両方にあれば pull。片方だけなら、いつもどおり", () => {
    const options = { preferRemote: true };
    expect(resolveSyncAction(newerLocal, olderRemote, options)).toBe("pull");
    expect(resolveSyncAction(olderRemote, olderRemote, options)).toBe("pull");
    expect(resolveSyncAction(newerLocal, null, options)).toBe("push");
    expect(resolveSyncAction(null, olderRemote, options)).toBe("pull");
    expect(resolveSyncAction(null, null, options)).toBe("skip");
  });
});

describe("SyncRunner の最初の取り込みのガード", () => {
  beforeEach(async () => {
    await meta.clear();
    await meta.save("state", wipedState());
  });
  afterEach(() => meta.clear());

  it("最初の同期はサーバー側を採り、成功したあとは更新日時で決める(再読み込みしても同じ)", async () => {
    const first = makeTarget(newerLocal, olderRemote);
    expect((await run(first.target)).result).toBe("pulled");
    expect(first.calls).toEqual(["pull"]);

    const second = makeTarget(newerLocal, olderRemote);
    expect((await run(second.target)).result).toBe("pushed");
  });

  it("通信の失敗・取り込み後のファイル取得の失敗では、印は外れない", async () => {
    const offline = makeTarget(newerLocal, olderRemote, {
      getRemote: async () => {
        throw new Error("network");
      },
    });
    expect((await run(offline.target)).result).toBe("failed");
    const noFiles = makeTarget(newerLocal, olderRemote, {
      afterSync: async () => {
        throw new Error("blob");
      },
    });
    expect((await run(noFiles.target)).result).toBe("failed");
    expect((await run(makeTarget(newerLocal, olderRemote).target)).result).toBe("pulled");
  });

  it("取り込みを書かなかった(途中で編集された)ときは、次もサーバー側を採る", async () => {
    const edited = makeTarget(newerLocal, olderRemote, { pull: async () => false });
    expect((await run(edited.target)).result).toBe("skipped");
    expect((await run(makeTarget(newerLocal, olderRemote).target)).result).toBe("pulled");
  });

  it("サーバーにレコードが無ければ、端末で作ったものを送って、印を外す", async () => {
    expect((await run(makeTarget(newerLocal, null).target)).result).toBe("pushed");
    expect((await run(makeTarget(newerLocal, olderRemote).target)).result).toBe("pushed");
  });

  it("端末のデータを消し終えていなければ、読みも送りもしない", async () => {
    await meta.save("state", wipedState(true));
    let reads = 0;
    const blocked = makeTarget(newerLocal, null, {
      getLocal: async () => {
        reads++;
        return newerLocal;
      },
    });
    const result = await run(blocked.target);
    expect(result.result).toBe("failed");
    expect(result.error).toContain("同期を止めています");
    expect(blocked.calls).toEqual([]);
    expect(reads).toBe(0);
  });
});
