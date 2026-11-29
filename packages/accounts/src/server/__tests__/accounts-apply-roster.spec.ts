import { describe, expect, it } from "vitest";
import { InMemoryKeyValueStorage } from "@octopus/infrastructures/testing";
import {
  addMember,
  applyRoster,
  getSession,
  issueLoginKeys,
  listAccounts,
  loginWithKey,
  listMembers,
  login,
  setPassword,
} from "../accounts-use-cases";
import type { AccountsAuthDeps } from "../accounts-use-cases";
import { existsMemberPhotos, putMemberPhoto } from "../member-photos";

const A = "aaaaaaaaaaaaaaaa";
const B = "bbbbbbbbbbbbbbbb";

function createDeps(): AccountsAuthDeps {
  let n = 0;
  return {
    storage: new InMemoryKeyValueStorage(),
    generateId: () => `g-${++n}`,
    hasher: { hash: async (password: string, salt: string) => `${salt}:${password}` },
    now: () => 1_000_000,
  };
}

/** 1人分の受付QRのキーを発行して返す。 */
async function issueKey(deps: Parameters<typeof issueLoginKeys>[0], id: string): Promise<{ key: string }> {
  return { key: (await issueLoginKeys(deps, { ids: [id] })).keys[id] };
}

/** 管理者と、写真・パスワード・受付QR・セッションを持つ参加者を用意する。 */
async function setup() {
  const deps = createDeps();
  await addMember(deps, { id: "root", name: "管理者", isAdmin: true });
  await addMember(deps, { id: "u1", name: "太郎", photo: A });
  await addMember(deps, { id: "u2", name: "次郎", photo: B });
  await addMember(deps, { id: "u3", name: "三郎" });
  await putMemberPhoto(deps, { hash: A, dataUrl: "data:image/webp;base64,QUJD" });
  await putMemberPhoto(deps, { hash: B, dataUrl: "data:image/webp;base64,QUJD" });
  await setPassword(deps, { id: "u1", password: "password-1" });
  await issueKey(deps, "u1");
  const { token } = await login(deps, { id: "u1", password: "password-1" });
  return { deps, token };
}

describe("applyRoster", () => {
  it("追加・更新と削除を1回で反映し、件数を返す", async () => {
    const { deps } = await setup();
    const result = await applyRoster(deps, { upserts: [{ id: "u3", name: "三郎(改)" }, { id: "n1", name: "新人" }], deleteIds: ["u2"] }, "root");
    expect(result).toEqual({ upserted: 2, deleted: 1 });
    expect((await listMembers(deps)).map((m) => [m.id, m.name])).toEqual([
      ["root", "管理者"],
      ["u1", "太郎"],
      ["u3", "三郎(改)"],
      ["n1", "新人"],
    ]);
  });

  it("削除したメンバーの写真・セッション・パスワード・受付QRのキーを片づけ、残る人のものは残す", async () => {
    const { deps, token } = await setup();
    await applyRoster(deps, { upserts: [], deleteIds: ["u1"] }, "root");
    expect(await existsMemberPhotos(deps, [A, B])).toEqual({ existing: [B] });
    expect(await getSession(deps, token)).toBeNull();
    await expect(login(deps, { id: "u1", password: "password-1" })).rejects.toThrow();
    expect(await deps.storage.get("accounts-credential/u1")).toBeNull();
    expect(await deps.storage.get("accounts-login-key/u1")).toBeNull();
    expect(await deps.storage.get("accounts-member-sessions/u1")).toBeNull();
  });

  it("複数メンバーの一括削除で、全員の写真・セッション・資格情報のキーをまとめて片づける", async () => {
    const { deps, token } = await setup();
    await setPassword(deps, { id: "u2", password: "password-2" });
    await setPassword(deps, { id: "u3", password: "password-3" });
    const result = await applyRoster(deps, { upserts: [], deleteIds: ["u1", "u2", "u3", "u1"] }, "root");
    expect(result).toEqual({ upserted: 0, deleted: 3 });
    expect((await listMembers(deps)).map((m) => m.id)).toEqual(["root"]);
    expect(await existsMemberPhotos(deps, [A, B])).toEqual({ existing: [] });
    expect(await getSession(deps, token)).toBeNull();
    for (const id of ["u1", "u2", "u3"]) {
      expect(await deps.storage.get(`accounts-credential/${id}`)).toBeNull();
      expect(await deps.storage.get(`accounts-login-key/${id}`)).toBeNull();
    }
  });

  it("管理者を deleteIds に含めると、全体を拒否して名簿を変えない", async () => {
    const { deps } = await setup();
    const before = await listAccounts(deps);
    await expect(applyRoster(deps, { upserts: [{ id: "new", name: "新人" }], deleteIds: ["u2", "root"] }, "root")).rejects.toThrow("管理者は削除できません");
    expect(await listAccounts(deps)).toEqual(before);
    expect(await existsMemberPhotos(deps, [A, B])).toEqual({ existing: [A, B] });
  });

  it("ログイン中のメンバー(= 管理者)も削除できない", async () => {
    const { deps } = await setup();
    await setPassword(deps, { id: "root", password: "admin-password" });
    const { token } = await login(deps, { id: "root", password: "admin-password" });
    const me = await getSession(deps, token);
    await expect(applyRoster(deps, { upserts: [], deleteIds: [me!.id] }, "root")).rejects.toThrow();
    expect(await getSession(deps, token)).not.toBeNull();
  });

  it("同じ ID を追加・更新と削除の両方に指定すると拒否する。無い ID の削除は無視する", async () => {
    const { deps } = await setup();
    await expect(applyRoster(deps, { upserts: [{ id: "u3", name: "x" }], deleteIds: ["u3"] }, "root")).rejects.toThrow();
    await expect(applyRoster(deps, { upserts: [], deleteIds: ["missing"] }, "root")).resolves.toEqual({ upserted: 0, deleted: 0 });
  });

  it("写真を差し替えた人の古い写真は消え、削除と差し替えが同じ写真を指していても整合する", async () => {
    const { deps } = await setup();
    await applyRoster(deps, { upserts: [{ id: "u1", name: "太郎", photo: B }], deleteIds: ["u2"] }, "root");
    expect(await existsMemberPhotos(deps, [A, B])).toEqual({ existing: [B] });
  });

  describe("管理者の付与・剥奪", () => {
    it("管理者にした人は、受付QRのキーが消える(キーでログインできなくなる)。パスワードは残る", async () => {
      const { deps } = await setup();
      const { key } = await issueKey(deps, "u2");
      await setPassword(deps, { id: "u2", password: "password-2" });
      await applyRoster(deps, { upserts: [{ id: "u2", name: "次郎", isAdmin: true }], deleteIds: [] }, "root");
      expect((await listAccounts(deps)).find((m) => m.id === "u2")).toMatchObject({ isAdmin: true, hasPassword: true });
      expect((await listAccounts(deps)).find((m) => m.id === "u2")?.hasLoginKey).toBeFalsy();
      await expect(loginWithKey(deps, { id: "u2", key })).rejects.toThrow();
      await expect(login(deps, { id: "u2", password: "password-2" })).resolves.toBeTruthy();
    });

    it("管理者を外した人は、持っていたセッションが無効になる。ほかの人のセッションは残る", async () => {
      const { deps, token } = await setup();
      await applyRoster(deps, { upserts: [{ id: "u3", name: "三郎", isAdmin: true }, { id: "u1", name: "太郎", isAdmin: true }], deleteIds: [] }, "root");
      await setPassword(deps, { id: "u3", password: "password-3" });
      const t3 = (await login(deps, { id: "u3", password: "password-3" })).token;
      expect(await getSession(deps, t3)).not.toBeNull();
      await applyRoster(deps, { upserts: [{ id: "u3", name: "三郎", isAdmin: false }], deleteIds: [] }, "root");
      expect(await getSession(deps, t3)).toBeNull();
      expect(await getSession(deps, token)).toMatchObject({ id: "u1", isAdmin: true });
    });

    it("自分の管理者権限を外す指定は、名簿を変えずに全体を拒否する", async () => {
      const { deps } = await setup();
      await applyRoster(deps, { upserts: [{ id: "u3", name: "三郎", isAdmin: true }], deleteIds: [] }, "root");
      const before = await listAccounts(deps);
      await expect(applyRoster(deps, { upserts: [{ id: "u1", name: "太郎(改)" }, { id: "root", name: "管理者", isAdmin: false }], deleteIds: [] }, "root")).rejects.toThrow("自分の管理者権限は外せません");
      expect(await listAccounts(deps)).toEqual(before);
    });

    it("管理者が0人になる指定は拒否する(実行者が名簿にいない場合でも)", async () => {
      const { deps } = await setup();
      await expect(applyRoster(deps, { upserts: [{ id: "root", name: "管理者", isAdmin: false }], deleteIds: [] }, "ghost")).rejects.toThrow("管理者が0人");
      expect((await listAccounts(deps)).find((m) => m.id === "root")?.isAdmin).toBe(true);
    });
  });
});
