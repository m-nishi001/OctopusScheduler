import { describe, it, expect, vi } from "vitest";
import { InMemoryKeyValueStorage } from "@octopus/infrastructures/testing";
import type { ILock } from "@octopus/infrastructures/interfaces";
import {
  addMember,
  applyRoster,
  deleteMember,
  getSession,
  InvalidCredentialsError,
  issueLoginKeys,
  listAccounts,
  LoginLockedError,
  login,
  loginWithKey,
  MAX_LOGIN_FAILURES,
  revokeLoginKeys,
  setPassword,
  updateMember,
} from "../accounts-use-cases";
import type { AccountsAuthDeps } from "../accounts-use-cases";

function createDeps(): AccountsAuthDeps {
  let counter = 0;
  return {
    storage: new InMemoryKeyValueStorage(),
    generateId: () => `generated-${++counter}`,
    // 平文がそのまま残らないよう、文字コードを並べただけの決定的なダミーハッシュにする。
    hasher: {
      hash: async (password: string, salt: string) =>
        Array.from(`${salt}:${password}`, (c) => c.charCodeAt(0).toString(16)).join(""),
    },
    now: () => 1_000_000,
  };
}

async function setup() {
  const deps = createDeps();
  await addMember(deps, { id: "admin", name: "管理者", isAdmin: true });
  await addMember(deps, { id: "alice", name: "Alice" });
  await addMember(deps, { id: "bob", name: "Bob" });
  return deps;
}

/** 1人分を発行して、キーを返す。 */
async function issueKey(deps: AccountsAuthDeps, id: string): Promise<{ key: string }> {
  return { key: (await issueLoginKeys(deps, { ids: [id] })).keys[id] };
}

const stored = (deps: AccountsAuthDeps, id: string) => deps.storage.get(`accounts-login-key/${id}`);

/** 実物と同じく、同じキーは順番に実行し、再入できないロック。 */
function createLock(): ILock {
  const tails = new Map<string, Promise<unknown>>();
  return {
    withLock: <T>(key: string, _timeoutMs: number, fn: () => Promise<T> | T) => {
      const run = (tails.get(key) ?? Promise.resolve()).then(() => fn());
      tails.set(key, run.catch(() => undefined));
      return run;
    },
  };
}

/** 積まれている非同期の処理を、進めるところまで進める(ストレージはメモリ上なので、待つのは保留した書き込みとロックだけ)。 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * 発行がキーを書く直前で止まるようにして発行を始め、その間に `competing` を始めてから書き込みを進める。
 * 競合する操作が発行の途中に割り込めると、消したはずのキーがあとから書かれて残る。
 */
async function raceWithIssue(deps: AccountsAuthDeps, id: string, competing: () => Promise<unknown>) {
  const set = deps.storage.set.bind(deps.storage);
  let reached!: () => void;
  let release!: () => void;
  const atWrite = new Promise<void>((resolve) => (reached = resolve));
  const gate = new Promise<void>((resolve) => (release = resolve));
  vi.spyOn(deps.storage, "set").mockImplementation(async (key, value) => {
    if (key === `accounts-login-key/${id}`) {
      reached();
      await gate;
    }
    return set(key, value);
  });
  const issuing = issueKey(deps, id);
  await atWrite;
  const other = competing();
  await settle();
  release();
  await Promise.all([issuing, other]);
}

const message = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);

describe("login key", () => {
  it("logs a participant in with the issued key and resolves the session", async () => {
    const deps = await setup();
    const { key } = await issueKey(deps, "alice");
    const { token, member } = await loginWithKey(deps, { id: "alice", key });
    expect(member).toEqual({ id: "alice", name: "Alice" });
    expect(await getSession(deps, token)).toEqual(member);
  });

  it("issues long, distinct, URL-safe keys per member when ids are real UUIDs", async () => {
    const deps = { ...(await setup()), generateId: () => crypto.randomUUID() };
    const a = await issueKey(deps, "alice");
    const b = await issueKey(deps, "bob");
    expect(a.key).not.toBe(b.key);
    // UUID 2つ分(ハイフン除去で hex 64 文字 = 約244ビットのランダム値)
    expect(a.key).toMatch(/^[0-9a-f]{64}$/);
  });

  it("stores the key itself, so the same QR can be output again, without using the password hasher", async () => {
    const deps = await setup();
    const hash = vi.spyOn(deps.hasher, "hash");
    const { key } = await issueKey(deps, "alice");
    expect(JSON.parse((await stored(deps, "alice"))!)).toEqual({ key });
    await loginWithKey(deps, { id: "alice", key });
    expect(hash).not.toHaveBeenCalled();
  });

  it("rejects wrong keys, unknown ids and members without a key identically", async () => {
    const deps = await setup();
    const { key } = await issueKey(deps, "alice");
    const messages = await Promise.all([
      message(loginWithKey(deps, { id: "alice", key: "wrong" })),
      message(loginWithKey(deps, { id: "ghost", key })),
      message(loginWithKey(deps, { id: "bob", key })),
    ]);
    expect(new Set(messages).size).toBe(1);
    expect(messages[0]).toBe(new InvalidCredentialsError().message);
  });

  it("does not accept another member's key", async () => {
    const deps = await setup();
    await issueKey(deps, "alice");
    const bob = await issueKey(deps, "bob");
    await expect(loginWithKey(deps, { id: "alice", key: bob.key })).rejects.toBeInstanceOf(InvalidCredentialsError);
  });

  it("bulk issue is idempotent: the same keys come back and old ones keep working", async () => {
    const deps = await setup();
    const first = await issueLoginKeys(deps, { ids: ["alice", "bob", "alice"] });
    expect(Object.keys(first.keys).sort()).toEqual(["alice", "bob"]);
    expect(first.keys.alice).not.toBe(first.keys.bob);
    const second = await issueLoginKeys(deps, { ids: ["alice", "bob"] });
    expect(second.keys).toEqual(first.keys);
    await expect(loginWithKey(deps, { id: "alice", key: first.keys.alice })).resolves.toMatchObject({ member: { id: "alice" } });
  });

  it("keeps existing keys and creates only the missing ones", async () => {
    const deps = await setup();
    const { key } = await issueKey(deps, "alice");
    const { keys } = await issueLoginKeys(deps, { ids: ["alice", "bob"] });
    expect(keys.alice).toBe(key);
    await expect(loginWithKey(deps, { id: "bob", key: keys.bob })).resolves.toBeTruthy();
  });

  it("handles more members than the concurrency limit", async () => {
    const deps = { ...(await setup()), generateId: () => crypto.randomUUID() };
    const ids = Array.from({ length: 25 }, (_, i) => `m${i}`);
    for (const id of ids) await addMember(deps, { id, name: id });
    const { keys } = await issueLoginKeys(deps, { ids });
    expect(Object.keys(keys).sort()).toEqual([...ids].sort());
    expect(new Set(Object.values(keys)).size).toBe(ids.length);
  });

  it("concurrent issues for the same member settle on a single key", async () => {
    const deps = { ...(await setup()), generateId: () => crypto.randomUUID() };
    deps.lock = createLock();
    const results = await Promise.all(Array.from({ length: 5 }, () => issueKey(deps, "alice")));
    expect(new Set(results.map((r) => r.key)).size).toBe(1);
    await expect(loginWithKey(deps, { id: "alice", key: results[0].key })).resolves.toBeTruthy();
  });

  it("revoking invalidates the keys, and the next issue creates a different one", async () => {
    const deps = await setup();
    const { keys } = await issueLoginKeys(deps, { ids: ["alice", "bob"] });
    await revokeLoginKeys(deps, { ids: ["alice"] });
    expect(await stored(deps, "alice")).toBeNull();
    await expect(loginWithKey(deps, { id: "alice", key: keys.alice })).rejects.toBeInstanceOf(InvalidCredentialsError);
    await expect(loginWithKey(deps, { id: "bob", key: keys.bob })).resolves.toBeTruthy();
    const { key } = await issueKey(deps, "alice");
    expect(key).not.toBe(keys.alice);
    await expect(loginWithKey(deps, { id: "alice", key })).resolves.toBeTruthy();
  });

  it.each([
    [undefined, true],
    [false, true],
    [true, false],
  ])("revokeSessions=%s: existing sessions survive=%s", async (revokeSessions, survives) => {
    const deps = await setup();
    const { keys } = await issueLoginKeys(deps, { ids: ["alice", "bob"] });
    const alice = await loginWithKey(deps, { id: "alice", key: keys.alice });
    const bob = await loginWithKey(deps, { id: "bob", key: keys.bob });
    await revokeLoginKeys(deps, { ids: ["alice", "bob"], revokeSessions });
    for (const { token } of [alice, bob]) expect((await getSession(deps, token)) !== null).toBe(survives);
  });

  it.each([
    ["admin", /non-admin/],
    ["ghost", /not found/],
  ])("rejects the whole batch and writes nothing when it contains %s", async (bad, error) => {
    const deps = await setup();
    await expect(issueLoginKeys(deps, { ids: ["alice", bad, "bob"] })).rejects.toThrow(error);
    for (const id of ["alice", "bob", bad]) expect(await stored(deps, id)).toBeNull();
  });

  it("removes the key when a member is promoted to admin, so demoting does not revive the old QR", async () => {
    const deps = await setup();
    const { key } = await issueKey(deps, "alice");
    await updateMember(deps, { id: "alice", name: "Alice", isAdmin: true });
    expect(await stored(deps, "alice")).toBeNull();
    await expect(loginWithKey(deps, { id: "alice", key })).rejects.toBeInstanceOf(InvalidCredentialsError);
    await updateMember(deps, { id: "alice", name: "Alice", isAdmin: false });
    await expect(loginWithKey(deps, { id: "alice", key })).rejects.toBeInstanceOf(InvalidCredentialsError);
  });

  it("keeps the key when a non-admin member is edited", async () => {
    const deps = await setup();
    const { key } = await issueKey(deps, "alice");
    await updateMember(deps, { id: "alice", name: "Alice2" });
    await expect(loginWithKey(deps, { id: "alice", key })).resolves.toBeTruthy();
  });

  it.each([JSON.stringify({ salt: "s", hash: "h" }), "{broken", "null", JSON.stringify({ key: "" })])(
    "treats a stored value other than { key } as not issued: %s",
    async (raw) => {
      const deps = await setup();
      await deps.storage.set("accounts-login-key/alice", raw);
      expect((await listAccounts(deps)).find((m) => m.id === "alice")?.hasLoginKey).toBeUndefined();
      await expect(loginWithKey(deps, { id: "alice", key: "h" })).rejects.toBeInstanceOf(InvalidCredentialsError);
      const { key } = await issueKey(deps, "alice");
      await expect(loginWithKey(deps, { id: "alice", key })).resolves.toBeTruthy();
    },
  );

  it("locks after repeated failures even for the right key, sharing the counter with password login", async () => {
    const deps = await setup();
    await setPassword(deps, { id: "alice", password: "correct-horse" });
    const { key } = await issueKey(deps, "alice");
    for (let i = 0; i < MAX_LOGIN_FAILURES - 1; i++) {
      await expect(loginWithKey(deps, { id: "alice", key: "wrong" })).rejects.toBeInstanceOf(InvalidCredentialsError);
    }
    // 最後の1回はパスワード側の失敗でも同じカウンタに数えられる
    await expect(login(deps, { id: "alice", password: "wrong-password" })).rejects.toBeInstanceOf(InvalidCredentialsError);
    await expect(loginWithKey(deps, { id: "alice", key })).rejects.toBeInstanceOf(LoginLockedError);
  });

  it("a successful key login clears earlier failures", async () => {
    const deps = await setup();
    const { key } = await issueKey(deps, "alice");
    for (let i = 0; i < MAX_LOGIN_FAILURES - 1; i++) {
      await expect(loginWithKey(deps, { id: "alice", key: "wrong" })).rejects.toBeInstanceOf(InvalidCredentialsError);
    }
    await loginWithKey(deps, { id: "alice", key });
    await expect(loginWithKey(deps, { id: "alice", key: "wrong" })).rejects.toBeInstanceOf(InvalidCredentialsError);
  });

  it("deleting a member removes the key", async () => {
    const deps = await setup();
    await issueKey(deps, "alice");
    await deleteMember(deps, "alice");
    expect(await deps.storage.get("accounts-login-key/alice")).toBeNull();
  });

  it("listAccounts flags members that have a key, without exposing it", async () => {
    const deps = await setup();
    const { key } = await issueKey(deps, "alice");
    const list = await listAccounts(deps);
    expect(list.find((m) => m.id === "alice")?.hasLoginKey).toBe(true);
    expect(list.find((m) => m.id === "bob")?.hasLoginKey).toBeUndefined();
    expect(JSON.stringify(list)).not.toContain(key);
  });
});

describe("login key の発行と、名簿の変更・無効化の競合", () => {
  async function setupWithLock() {
    const deps = await setup();
    deps.lock = createLock();
    return deps;
  }

  it.each([
    ["個別編集で管理者にする", (deps: AccountsAuthDeps) => updateMember(deps, { id: "alice", name: "Alice", isAdmin: true })],
    [
      "一括反映で管理者にする",
      (deps: AccountsAuthDeps) => applyRoster(deps, { upserts: [{ id: "alice", name: "Alice", isAdmin: true }], deleteIds: [] }, "admin"),
    ],
    ["無効化する", (deps: AccountsAuthDeps) => revokeLoginKeys(deps, { ids: ["alice"] })],
    ["削除する", (deps: AccountsAuthDeps) => deleteMember(deps, "alice")],
  ])("発行の途中で%sと、キーは残らない", async (_name, competing) => {
    const deps = await setupWithLock();
    await raceWithIssue(deps, "alice", () => competing(deps));
    expect(await stored(deps, "alice")).toBeNull();
  });

  it("昇格のあとに始まった発行は、拒否して何も書かない", async () => {
    const deps = await setupWithLock();
    const promoting = updateMember(deps, { id: "alice", name: "Alice", isAdmin: true });
    await expect(issueLoginKeys(deps, { ids: ["alice"] })).rejects.toThrow(/non-admin/);
    await promoting;
    expect(await stored(deps, "alice")).toBeNull();
  });
});
