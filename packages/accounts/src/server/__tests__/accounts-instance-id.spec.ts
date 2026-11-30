import { describe, it, expect, vi } from "vitest";
import { InMemoryKeyValueStorage } from "@octopus/infrastructures/testing";
import type { ILock } from "@octopus/infrastructures/interfaces";
import {
  addMember,
  ensureInstanceId,
  getSession,
  getSessionInfo,
  issueLoginKeys,
  login,
  loginWithKey,
  setPassword,
} from "../accounts-use-cases";
import type { AccountsAuthDeps } from "../accounts-use-cases";

/** 同じキーの処理を、呼ばれた順に1つずつ実行するロック。 */
function createSerialLock(): ILock {
  const tails = new Map<string, Promise<unknown>>();
  return {
    withLock<T>(key: string, _timeoutMs: number, fn: () => T | Promise<T>): Promise<T> {
      const run = (tails.get(key) ?? Promise.resolve()).then(() => fn());
      tails.set(key, run.catch(() => undefined));
      return run;
    },
  };
}

function createDeps(): AccountsAuthDeps {
  let counter = 0;
  return {
    storage: new InMemoryKeyValueStorage(),
    generateId: () => `generated-${++counter}`,
    hasher: { hash: async (password: string, salt: string) => `${salt}:${password}` },
    now: () => 1_000_000,
    lock: createSerialLock(),
  };
}

describe("環境の識別ID", () => {
  it("一度作ったら変わらず、保存は初回の1回だけ", async () => {
    const deps = createDeps();
    const set = vi.spyOn(deps.storage, "set");
    const first = await ensureInstanceId(deps);
    expect(first).toBeTruthy();
    expect(await ensureInstanceId(deps)).toBe(first);
    expect(set).toHaveBeenCalledTimes(1);
  });

  it("保存先が空になれば(環境を作り直せば)、新しい値になる", async () => {
    const deps = createDeps();
    const first = await ensureInstanceId(deps);
    const rebuilt = await ensureInstanceId({ ...deps, storage: new InMemoryKeyValueStorage() });
    expect(rebuilt).not.toBe(first);
  });

  it("同時に呼んでも1つに定まる", async () => {
    const deps = createDeps();
    const set = vi.spyOn(deps.storage, "set");
    const ids = await Promise.all(Array.from({ length: 20 }, () => ensureInstanceId(deps)));
    expect(new Set(ids).size).toBe(1);
    expect(set).toHaveBeenCalledTimes(1);
  });

  it("ログイン(パスワード・受付QRのキー)とセッションの確認は、同じ値を返す", async () => {
    const deps = createDeps();
    await addMember(deps, { id: "admin", name: "管理者", isAdmin: true });
    await setPassword(deps, { id: "admin", password: "test-password-1234" });
    await addMember(deps, { id: "alice", name: "参加者A" });
    const { keys } = await issueLoginKeys(deps, { ids: ["alice"] });

    const admin = await login(deps, { id: "admin", password: "test-password-1234" });
    const alice = await loginWithKey(deps, { id: "alice", key: keys.alice });

    expect(admin.instanceId).toBeTruthy();
    expect(alice.instanceId).toBe(admin.instanceId);
    expect(await getSessionInfo(deps, alice.token)).toEqual({ member: alice.member, instanceId: admin.instanceId });
  });

  it("無効なトークンの確認は null で、識別IDを作らない", async () => {
    const deps = createDeps();
    const set = vi.spyOn(deps.storage, "set");
    expect(await getSessionInfo(deps, "unknown")).toBeNull();
    expect(set).not.toHaveBeenCalled();
  });

  it("保護されたAPIが使う getSession は、識別IDを読まない", async () => {
    const deps = createDeps();
    await addMember(deps, { id: "admin", name: "管理者", isAdmin: true });
    await setPassword(deps, { id: "admin", password: "test-password-1234" });
    const { token } = await login(deps, { id: "admin", password: "test-password-1234" });
    const get = vi.spyOn(deps.storage, "get");
    await getSession(deps, token);
    expect(get.mock.calls.map(([key]) => key)).not.toContain("octopus-instance-id");
  });
});
