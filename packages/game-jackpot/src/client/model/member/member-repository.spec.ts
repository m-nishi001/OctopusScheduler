import "reflect-metadata";
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { AccountsRepository, Member as DirectoryMember } from "@octopus/accounts";
import { StaleEditError } from "@octopus/sync-engine";
import { MemberRepository } from "./member-repository";
import { clearJackpotDevice, makeJackpotServer } from "../../testing/jackpot-server";

function createMockDirectory(initial: DirectoryMember[] = []) {
  const members = [...initial];
  return {
    listMembers: vi.fn(async () => [...members]),
    addMember: vi.fn(async (args: { id?: string; name: string }) => {
      if (members.some((m) => m.id === args.id)) throw new Error("duplicate");
      const created: DirectoryMember = { id: args.id || `generated-${members.length}`, name: args.name };
      members.push(created);
      return created;
    }),
    updateMember: vi.fn(async (args: { id: string; name: string }) => {
      const index = members.findIndex((m) => m.id === args.id);
      members[index] = { ...members[index], name: args.name };
      return members[index];
    }),
  };
}

describe("MemberRepository(当選しやすさ・抽選対象の正はサーバー)", () => {
  let server: ReturnType<typeof makeJackpotServer>;
  let directory: ReturnType<typeof createMockDirectory>;
  let repo: MemberRepository;
  const open = () => new MemberRepository(directory as unknown as AccountsRepository, server.api as never);
  const shown = async (id: string, target: MemberRepository = repo) => (await target.getMemberById(id))!;
  const edit = async (id: string, change: { name?: string; weight?: number; eligible?: boolean }) => {
    const seen = await shown(id);
    await repo.updateMember(seen, { ...seen, ...change });
  };

  beforeEach(async () => {
    await clearJackpotDevice();
    server = makeJackpotServer();
    directory = createMockDirectory([{ id: "s1", name: "A" }, { id: "s2", name: "B" }]);
    repo = open();
  });

  it("控えが空の端末で1人を変えても、ほかの人の設定は残る", async () => {
    await edit("s1", { weight: 8 });
    await clearJackpotDevice();
    await open().updateMember({ id: "s2", name: "B", eligible: true }, { id: "s2", name: "B", eligible: false });
    expect(await server.extras()).toEqual([{ memberId: "s1", weight: 8 }, { memberId: "s2", eligible: false }]);
  });

  it("同じ人でも別の項目は両方残る。同じ項目は後の保存を止める", async () => {
    const seen = await shown("s1");
    await repo.updateMember(seen, { ...seen, weight: 8 });
    await repo.updateMember(seen, { ...seen, eligible: false });
    expect(await shown("s1")).toMatchObject({ weight: 8, eligible: false });
    await expect(repo.updateMember(seen, { ...seen, weight: 2 })).rejects.toBeInstanceOf(StaleEditError);
    expect(await shown("s1")).toMatchObject({ weight: 8, eligible: false });
    // 同じ内容の押し直しは成功する
    await repo.updateMember(seen, { ...seen, weight: 8 });
  });

  it("名前は、画面で変えたときだけ名簿に書く(他の人の改名を戻さない)", async () => {
    const seen = await shown("s1");
    await directory.updateMember({ id: "s1", name: "他の人が改名" });
    directory.updateMember.mockClear();
    await repo.updateMember(seen, { ...seen, weight: 3 });
    expect(directory.updateMember).not.toHaveBeenCalled();
  });

  it("設定を初期値に戻すのは、表示中の値が前提。複数は全部通るか全部中止。戻し済みは成功", async () => {
    await edit("s1", { weight: 8 });
    await edit("s2", { weight: 2 });
    const rows = [await shown("s1"), await shown("s2")];
    await edit("s2", { weight: 9 });
    await expect(repo.resetMembers(rows)).rejects.toBeInstanceOf(StaleEditError);
    expect((await server.extras()).map((e: { weight: number }) => e.weight)).toEqual([8, 9]);
    const latest = [await shown("s1"), await shown("s2")];
    await repo.resetMembers(latest);
    await repo.resetMembers(latest);
    expect(await server.extras()).toEqual([]);
  });

  it("追加は同じ id で押し直せる。名簿の追加後に設定の保存が失敗しても、名簿は二重にならない", async () => {
    const original = server.api.saveMemberExtras;
    server.api.saveMemberExtras = async () => {
      throw new Error("offline");
    };
    const member = { id: "new-id", name: "太郎", weight: 3, eligible: true };
    await expect(repo.addMember(member)).rejects.toThrow("offline");
    server.api.saveMemberExtras = original;
    await repo.addMember(member);
    await repo.addMember(member);
    expect(directory.addMember).toHaveBeenCalledTimes(1);
    expect(await shown("new-id")).toMatchObject({ name: "太郎", weight: 3, eligible: true });
  });

  it("取込は、プレビューで読んだ版のままのときだけ。名簿にいない id は作らずに返す", async () => {
    const { version } = await repo.readLatestExtras();
    const rows = [{ id: "s1", weight: 7 }, { id: "ghost", weight: 1 }];
    await expect(repo.importExtras(version, rows)).resolves.toEqual({ updated: 1, unknown: ["ghost"] });
    await repo.importExtras(version, rows);
    await expect(repo.importExtras(version, [{ id: "s2", weight: 4 }])).rejects.toThrow("プレビューし直してください");
    expect(await server.extras()).toEqual([{ memberId: "s1", weight: 7, eligible: true }]);
  });

  it("読むだけではサーバーに何も書かない。控えが無ければサーバーから取り込み、取り込めなければ失敗する(全員を対象と取り違えない)", async () => {
    const save = vi.spyOn(server.api, "saveMemberExtras");
    expect((await repo.getMembers()).map((m) => [m.id, m.weight, m.eligible])).toEqual([["s1", undefined, true], ["s2", undefined, true]]);
    expect(save).not.toHaveBeenCalled();
    await clearJackpotDevice();
    server.api.getMemberExtras = async () => {
      throw new Error("offline");
    };
    await expect(open().getMembers()).rejects.toThrow("offline");
  });
});
