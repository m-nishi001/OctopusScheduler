import { beforeEach, describe, expect, it, vi } from "vitest";
import { unzipSync } from "fflate";
import { DOMWrapper, flushPromises, mount } from "@vue/test-utils";
import { container } from "tsyringe";
import { ref } from "vue";
import { AccountsRepository, MemberPhotoCache } from "@octopus/accounts";
import type { Member } from "@octopus/accounts";
import { SessionAdminRepository } from "@octopus/session-hub";

const confirmMock = vi.fn(async (_options: unknown) => true);
const confirmDeleteMock = vi.fn(async (_message: string) => true);
const toastError = vi.fn();
vi.mock("@octopus/ui-kit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@octopus/ui-kit")>();
  return {
    ...actual,
    toast: { ...actual.toast, error: (m: string) => toastError(m) },
    useConfirm: () => ({ ...actual.useConfirm(), confirm: confirmMock, confirmDelete: confirmDeleteMock }),
  };
});
vi.mock("../../../../control/auth/auth-session", () => ({
  useAuthSession: () => ({ currentMember: ref({ id: "admin", name: "管理者", isAdmin: true }) }),
}));
// 写真の縮小・送信は、呼び出し内容だけ確認する。
const preparePhoto = vi.fn(async (_file: File) => ({ hash: "0123456789abcdef", dataUrl: "data:image/jpeg;base64,AAAA" }));
const uploadMemberPhotos = vi.fn(async (_repo: unknown, _photos: unknown[]) => undefined);
vi.mock("@octopus/accounts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@octopus/accounts")>();
  return {
    ...actual,
    preparePhoto: (file: File) => preparePhoto(file),
    uploadMemberPhotos: (repo: unknown, photos: unknown[]) => uploadMemberPhotos(repo, photos),
  };
});
const saveFile = vi.fn((_file: { filename: string; mime: string; bytes: Uint8Array }) => undefined);
vi.mock("@octopus/client-common/blob/save-file", () => ({
  saveFile: (file: { filename: string; mime: string; bytes: Uint8Array }) => saveFile(file),
}));

import MembersEditor from "./members-editor.vue";
import { qrPngBytes } from "./login-qr";

const BASE = "https://app.example/exec";

function makeRepo(accounts: Member[], usage: unknown = { members: 4, usedBytes: 100, maxBytes: null }) {
  const repo = {
    listAccounts: vi.fn(async () => accounts.map((a) => ({ ...a }))),
    // 名簿の画面は listMembers を読まない(読むのは書き出しのときだけ)
    listMembers: vi.fn(async () => accounts.map(({ hasPassword: _p, hasLoginKey: _k, ...m }) => m)),
    getRosterUsage: vi.fn(async () => usage),
    addMember: vi.fn(async (input: Member) => {
      accounts.push({ ...input });
      return input;
    }),
    updateMember: vi.fn(async (input: Member) => {
      const i = accounts.findIndex((a) => a.id === input.id);
      accounts[i] = { ...accounts[i], ...input };
      return accounts[i];
    }),
    deleteMember: vi.fn(async (id: string) => {
      accounts.splice(accounts.findIndex((a) => a.id === id), 1);
    }),
    applyRoster: vi.fn(async (args: { upserts: unknown[]; deleteIds: string[] }) => {
      for (const id of args.deleteIds) accounts.splice(accounts.findIndex((a) => a.id === id), 1);
      return { upserted: 0, deleted: args.deleteIds.length };
    }),
    setPassword: vi.fn(async (_id: string, _pw: string) => undefined),
    // サーバーと同じく、無効化するまでは同じキーを返す。
    issueLoginKeys: vi.fn(async (ids: string[]) => {
      const keys: Record<string, string> = {};
      for (const id of ids) {
        const m = accounts.find((a) => a.id === id)!;
        m.hasLoginKey = true;
        keys[id] = `key-${id}`;
      }
      return keys;
    }),
    revokeLoginKeys: vi.fn(async (ids: string[], _options?: { revokeSessions?: boolean }) => {
      for (const id of ids) accounts.find((a) => a.id === id)!.hasLoginKey = undefined;
    }),
  };
  return repo;
}

const photoCache = () => ({
  ensure: vi.fn(async (_hashes: unknown[]) => undefined),
  get: vi.fn((hash: string | undefined) => (hash === "aaaaaaaaaaaaaaaa" ? "data:image/jpeg;base64,THUMB" : undefined)),
  remember: vi.fn(async (_hash: string, _url: string) => undefined),
});

function register(repo: ReturnType<typeof makeRepo>, photos = photoCache()) {
  container.registerInstance(AccountsRepository, repo as unknown as AccountsRepository);
  container.registerInstance(MemberPhotoCache, photos as unknown as MemberPhotoCache);
  container.registerInstance(SessionAdminRepository, { appBaseUrl: async () => BASE } as unknown as SessionAdminRepository);
  return photos;
}

async function mountEditor(accounts: Member[], usage?: unknown) {
  const repo = makeRepo(accounts, usage);
  const photos = register(repo);
  const wrapper = mount(MembersEditor, { global: { stubs: { teleport: true } } });
  await flushPromises();
  return { wrapper, repo, photos };
}

const people = (): Member[] => [
  { id: "admin", name: "管理者", isAdmin: true, hasPassword: true },
  { id: "alice", name: "Alice", hasPassword: true, photo: "aaaaaaaaaaaaaaaa" },
  { id: "bob", name: "Bob", hasPassword: true, hasLoginKey: true },
  { id: "carol", name: "Carol" },
];

beforeEach(() => {
  container.clearInstances();
  confirmMock.mockReset();
  confirmMock.mockResolvedValue(true);
  confirmDeleteMock.mockReset();
  confirmDeleteMock.mockResolvedValue(true);
  toastError.mockClear();
  saveFile.mockClear();
  preparePhoto.mockClear();
  uploadMemberPhotos.mockClear();
});

type Wrapper = Awaited<ReturnType<typeof mountEditor>>["wrapper"];
const buttonByLabel = (wrapper: Wrapper, label: string) =>
  wrapper.findAll("button").find((b) => b.attributes("aria-label") === label);
const buttonByText = (wrapper: Wrapper, text: string) => wrapper.findAll("button").find((b) => b.text().includes(text));
const rowOf = (wrapper: Wrapper, text: string) => wrapper.findAll("tbody tr").find((r) => r.text().includes(text))!;
const save = (wrapper: Wrapper) => buttonByText(wrapper, "保存")!;

describe("members-editor の一覧", () => {
  it("名簿を listAccounts で1回だけ読み、ID・写真・名前・権限・パスワード・受付QR・操作の列を出す", async () => {
    const { wrapper, repo } = await mountEditor(people());
    expect(repo.listAccounts).toHaveBeenCalledTimes(1);
    expect(repo.listMembers).not.toHaveBeenCalled();

    const heads = wrapper.findAll("thead th").map((th) => th.text());
    expect(heads).toEqual(expect.arrayContaining(["ID", "写真", "名前", "権限", "パスワード", "受付QR", "操作"]));
    const alice = rowOf(wrapper, "Alice").text();
    expect(alice).toContain("一般");
    expect(alice).toContain("設定済み");
    expect(alice).toContain("未発行");
    expect(rowOf(wrapper, "Bob").text()).toContain("発行済み");
    expect(rowOf(wrapper, "Carol").text()).toContain("未設定");
    expect(rowOf(wrapper, "管理者").text()).toContain("管理者");
    expect(wrapper.text()).toContain("4件");
  });

  it("写真があればサムネイル、なければ頭文字を出す", async () => {
    const { wrapper, photos } = await mountEditor(people());
    expect(photos.ensure).toHaveBeenCalledWith(["aaaaaaaaaaaaaaaa"]);
    expect(rowOf(wrapper, "Alice").find('[data-testid="member-thumb"]').attributes("src")).toBe("data:image/jpeg;base64,THUMB");
    expect(rowOf(wrapper, "Bob").find('[data-testid="member-thumb"]').exists()).toBe(false);
    expect(rowOf(wrapper, "Bob").text()).toContain("B");
  });

  it("追加・書き出し・取り込みが同じ画面にあり、「アカウント追加」という別の入口は無い", async () => {
    const { wrapper } = await mountEditor(people());
    expect(wrapper.find('[data-testid="member-add"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="table-export"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="table-export-media"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="table-import-open"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain("アカウント追加");
  });

  it("パスワード設定済みの管理者がいなければ警告する", async () => {
    const warning = "パスワード設定済みの管理者がいません";
    const none = await mountEditor([{ id: "admin", name: "管理者", isAdmin: true }, { id: "a", name: "A", hasPassword: true }]);
    expect(none.wrapper.text()).toContain(warning);
    const ok = await mountEditor(people());
    expect(ok.wrapper.text()).not.toContain(warning);
  });

  it("名簿の容量は、上限があるときだけ表示し、80%を超えたら警告として出す", async () => {
    const unlimited = await mountEditor(people());
    expect(unlimited.wrapper.find('[data-testid="roster-capacity"]').exists()).toBe(false);

    const near = await mountEditor(people(), { members: 120, usedBytes: 85, maxBytes: 100 });
    const el = near.wrapper.find('[data-testid="roster-capacity"]');
    expect(el.text()).toContain("85%");
    expect(el.attributes("role")).toBe("alert");
    expect(el.classes()).toContain("is-warn");
  });

  it("容量の取得に失敗しても一覧は出る", async () => {
    const repo = makeRepo(people());
    repo.getRosterUsage.mockRejectedValue(new Error("x"));
    register(repo);
    const wrapper = mount(MembersEditor, { global: { stubs: { teleport: true } } });
    await flushPromises();
    expect(wrapper.text()).toContain("Alice");
    expect(toastError).not.toHaveBeenCalled();
  });

  it("一覧の取得に失敗したら、エラーを知らせる", async () => {
    const repo = makeRepo(people());
    repo.listAccounts.mockRejectedValue(new Error("boom"));
    register(repo);
    mount(MembersEditor, { global: { stubs: { teleport: true } } });
    await flushPromises();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("boom"));
  });
});

describe("members-editor の追加・編集", () => {
  it("追加: ID・名前・管理者・パスワードを入れて保存すると、作成してからパスワードを設定する", async () => {
    const { wrapper, repo } = await mountEditor(people());
    await wrapper.find('[data-testid="member-add"]').trigger("click");
    const inputs = wrapper.findAll(".members-editor__form input[type=text]");
    await inputs[0].setValue(" dave ");
    await inputs[1].setValue(" Dave ");
    await wrapper.find('[data-testid="member-is-admin"]').setValue(true);
    await wrapper.find('[data-testid="member-password"]').setValue("password-1");
    await save(wrapper).trigger("click");
    await flushPromises();

    expect(repo.addMember).toHaveBeenCalledWith({ id: "dave", name: "Dave", isAdmin: true, photo: undefined });
    expect(repo.setPassword).toHaveBeenCalledWith("dave", "password-1");
    expect(repo.addMember.mock.invocationCallOrder[0]).toBeLessThan(repo.setPassword.mock.invocationCallOrder[0]);
    expect(wrapper.text()).toContain("Dave");
  });

  it("追加: IDか名前が空、またはパスワードが8文字未満なら保存できない", async () => {
    const { wrapper } = await mountEditor(people());
    await wrapper.find('[data-testid="member-add"]').trigger("click");
    const disabled = () => save(wrapper).attributes("disabled") !== undefined;
    expect(disabled()).toBe(true);
    const inputs = wrapper.findAll(".members-editor__form input[type=text]");
    await inputs[0].setValue("dave");
    expect(disabled()).toBe(true);
    await inputs[1].setValue("Dave");
    expect(disabled()).toBe(false);
    await wrapper.find('[data-testid="member-password"]').setValue("short");
    expect(disabled()).toBe(true);
    await wrapper.find('[data-testid="member-password"]').setValue("long-enough");
    expect(disabled()).toBe(false);
  });

  it("編集: IDは変えられず、パスワード空欄なら設定し直さず、写真は触らない(省略=そのまま)", async () => {
    const { wrapper, repo } = await mountEditor(people());
    await rowOf(wrapper, "Alice").find('button[aria-label="編集"]').trigger("click");
    const inputs = wrapper.findAll(".members-editor__form input[type=text]");
    expect((inputs[0].element as HTMLInputElement).disabled).toBe(true);
    expect((inputs[0].element as HTMLInputElement).value).toBe("alice");
    // 現在の写真が編集画面にも出る
    expect(wrapper.find('[data-testid="member-photo-preview"]').attributes("src")).toBe("data:image/jpeg;base64,THUMB");
    await inputs[1].setValue("Alice2");
    await save(wrapper).trigger("click");
    await flushPromises();

    expect(repo.updateMember).toHaveBeenCalledWith({ id: "alice", name: "Alice2", isAdmin: false, photo: undefined });
    expect(repo.setPassword).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain("Alice2");
  });

  it("編集: 管理者にしてパスワードを設定できる", async () => {
    const { wrapper, repo } = await mountEditor(people());
    await rowOf(wrapper, "Carol").find('button[aria-label="編集"]').trigger("click");
    expect((wrapper.find('[data-testid="member-is-admin"]').element as HTMLInputElement).checked).toBe(false);
    await wrapper.find('[data-testid="member-is-admin"]').setValue(true);
    await wrapper.find('[data-testid="member-password"]').setValue("password-2");
    await save(wrapper).trigger("click");
    await flushPromises();
    expect(repo.updateMember).toHaveBeenCalledWith({ id: "carol", name: "Carol", isAdmin: true, photo: undefined });
    expect(repo.setPassword).toHaveBeenCalledWith("carol", "password-2");
  });

  it("編集: 「写真を外す」を押して保存すると、写真を空文字(外す)で送る", async () => {
    const { wrapper, repo } = await mountEditor(people());
    await rowOf(wrapper, "Alice").find('button[aria-label="編集"]').trigger("click");
    await wrapper.find('[data-testid="member-photo-clear"]').trigger("click");
    expect(wrapper.find('[data-testid="member-photo-preview"]').exists()).toBe(false);
    await save(wrapper).trigger("click");
    await flushPromises();
    expect(repo.updateMember).toHaveBeenCalledWith(expect.objectContaining({ id: "alice", photo: "" }));
  });

  it("編集: 写真を選ぶと縮小して送り、そのハッシュを名簿に記録する", async () => {
    const { wrapper, repo, photos } = await mountEditor(people());
    await rowOf(wrapper, "Carol").find('button[aria-label="編集"]').trigger("click");
    const input = wrapper.find('[data-testid="member-photo-input"]');
    const file = new File(["x"], "face.png", { type: "image/png" });
    Object.defineProperty(input.element, "files", { value: [file], configurable: true });
    await input.trigger("change");
    await flushPromises();

    expect(preparePhoto).toHaveBeenCalledWith(file);
    expect(uploadMemberPhotos).toHaveBeenCalledTimes(1);
    expect(photos.remember).toHaveBeenCalledWith("0123456789abcdef", "data:image/jpeg;base64,AAAA");
    expect(wrapper.find('[data-testid="member-photo-preview"]').attributes("src")).toBe("data:image/jpeg;base64,AAAA");

    await save(wrapper).trigger("click");
    await flushPromises();
    expect(repo.updateMember).toHaveBeenCalledWith(expect.objectContaining({ id: "carol", photo: "0123456789abcdef" }));
  });

  it("写真の処理に失敗したら、エラーを出して写真は変えない", async () => {
    const { wrapper, repo } = await mountEditor(people());
    preparePhoto.mockRejectedValueOnce(new Error("画像を読めません"));
    await rowOf(wrapper, "Carol").find('button[aria-label="編集"]').trigger("click");
    const input = wrapper.find('[data-testid="member-photo-input"]');
    Object.defineProperty(input.element, "files", { value: [new File(["x"], "f.png")], configurable: true });
    await input.trigger("change");
    await flushPromises();
    expect(wrapper.text()).toContain("写真を保存できませんでした: 画像を読めません");
    await save(wrapper).trigger("click");
    await flushPromises();
    expect(repo.updateMember).toHaveBeenCalledWith(expect.objectContaining({ id: "carol", photo: undefined }));
  });

  it("ログイン中の自分の管理者権限は外せない", async () => {
    const { wrapper, repo } = await mountEditor(people());
    await rowOf(wrapper, "管理者").find('button[aria-label="編集"]').trigger("click");
    await wrapper.find('[data-testid="member-is-admin"]').setValue(false);
    await save(wrapper).trigger("click");
    await flushPromises();
    expect(repo.updateMember).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain("ログイン中のアカウントの管理者権限は外せません");
  });

  it("サーバーが保存を断ったら、理由を表示してダイアログを閉じない", async () => {
    const { wrapper, repo } = await mountEditor(people());
    repo.updateMember.mockRejectedValueOnce(new Error("名簿が満杯です"));
    await rowOf(wrapper, "Carol").find('button[aria-label="編集"]').trigger("click");
    await save(wrapper).trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("名簿が満杯です");
    expect(wrapper.find(".members-editor__form").exists()).toBe(true);
  });
});

describe("members-editor の削除", () => {
  it("確認してから削除し、一覧を読み直す", async () => {
    const { wrapper, repo } = await mountEditor(people());
    await rowOf(wrapper, "Carol").find('button[aria-label="削除"]').trigger("click");
    await flushPromises();
    expect(confirmDeleteMock).toHaveBeenCalledWith("「Carol」を削除しますか?");
    expect(repo.applyRoster).toHaveBeenCalledWith({ upserts: [], deleteIds: ["carol"] });
    expect(wrapper.text()).not.toContain("Carol");
  });

  it("確認でキャンセルしたら削除しない", async () => {
    const { wrapper, repo } = await mountEditor(people());
    confirmDeleteMock.mockResolvedValueOnce(false);
    await rowOf(wrapper, "Carol").find('button[aria-label="削除"]').trigger("click");
    await flushPromises();
    expect(repo.applyRoster).not.toHaveBeenCalled();
  });

  it("ログイン中の自分は削除できない(確認も出さない)", async () => {
    const { wrapper, repo } = await mountEditor(people());
    await rowOf(wrapper, "管理者").find('button[aria-label="削除"]').trigger("click");
    await flushPromises();
    expect(confirmDeleteMock).not.toHaveBeenCalled();
    expect(repo.applyRoster).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith("ログイン中のアカウントは削除できません");
  });

  it("選択した複数人をまとめて削除できる。自分が含まれていれば何も消さない", async () => {
    const { wrapper, repo } = await mountEditor(people());
    const check = (text: string) => rowOf(wrapper, text).find('input[type="checkbox"]');
    await check("Bob").setValue(true);
    await check("Carol").setValue(true);
    await buttonByText(wrapper, "選択を削除(2)")!.trigger("click");
    await flushPromises();
    expect(repo.applyRoster).toHaveBeenCalledTimes(1);
    expect(repo.applyRoster).toHaveBeenCalledWith({ upserts: [], deleteIds: ["bob", "carol"] });
    expect(repo.deleteMember).not.toHaveBeenCalled();

    repo.applyRoster.mockClear();
    await check("管理者").setValue(true);
    await check("Alice").setValue(true);
    await buttonByText(wrapper, "選択を削除(2)")!.trigger("click");
    await flushPromises();
    expect(repo.applyRoster).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith("ログイン中のアカウントは削除できません");
  });

  it("削除に失敗したらエラーを知らせる", async () => {
    const { wrapper, repo } = await mountEditor(people());
    repo.applyRoster.mockRejectedValueOnce(new Error("busy"));
    await rowOf(wrapper, "Carol").find('button[aria-label="削除"]').trigger("click");
    await flushPromises();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("busy"));
  });
});

const loginUrl = (id: string) => `${BASE}#/login?id=${id}&key=key-${id}`;
const savedFile = () => saveFile.mock.calls.at(-1)![0];
const byId = (wrapper: Wrapper, testId: string) => wrapper.find(`[data-testid="${testId}"]`);
const isDisabled = (wrapper: Wrapper, testId: string) => byId(wrapper, testId).attributes("disabled") !== undefined;
const check = (wrapper: Wrapper, text: string) => rowOf(wrapper, text).find('input[type="checkbox"]');
const isChecked = (wrapper: Wrapper, testId: string) => (byId(wrapper, testId).element as HTMLInputElement).checked;

async function openBulk(wrapper: Wrapper) {
  await byId(wrapper, "member-qr-bulk").trigger("click");
  await flushPromises();
}

async function click(wrapper: Wrapper, testId: string) {
  await byId(wrapper, testId).trigger("click");
  await flushPromises();
}

/** 参加者 n 人(奇数番だけ発行済み)と管理者。 */
const crowd = (n: number): Member[] => [
  { id: "admin", name: "管理者", isAdmin: true, hasPassword: true },
  ...Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `参加者${i + 1}`, hasLoginKey: i % 2 === 0 || undefined })),
];

describe("members-editor の受付QRの列とボタン", () => {
  it("列は 発行済み / 未発行 / —(管理者)で、行の操作は編集と削除だけ", async () => {
    const { wrapper } = await mountEditor(people());
    const cell = (name: string) => rowOf(wrapper, name).findAll("td").map((td) => td.text());
    expect(cell("Bob")).toContain("発行済み");
    expect(cell("Alice")).toContain("未発行");
    expect(cell("管理者")).toContain("—");
    for (const row of wrapper.findAll("tbody tr")) {
      expect(row.findAll("button").map((b) => b.attributes("aria-label"))).toEqual(["編集", "削除"]);
    }
  });

  it("ツールバーのボタンは、選択中の一般メンバーの人数を出す(管理者は数えない)", async () => {
    const { wrapper } = await mountEditor(people());
    const label = () => byId(wrapper, "member-qr-bulk").text();
    expect(label()).toBe("受付QR");
    await check(wrapper, "管理者").setValue(true);
    expect(label()).toBe("受付QR");
    await check(wrapper, "Alice").setValue(true);
    await check(wrapper, "Bob").setValue(true);
    expect(label()).toBe("受付QR(選択2人)");
    expect(byId(wrapper, "member-qr-dialog").exists()).toBe(false);
  });
});

describe("受付QRの一括ダイアログ", () => {
  it("選択が無ければ全員が初期の対象で、対象を切り替えると人数と内訳が変わる", async () => {
    const { wrapper } = await mountEditor(people());
    await openBulk(wrapper);
    const note = () => byId(wrapper, "member-qr-note").text();
    expect(isChecked(wrapper, "member-qr-target-all")).toBe(true);
    expect(isDisabled(wrapper, "member-qr-target-selected")).toBe(true);
    expect(note()).toContain("発行済みの人は前回と同じQR、未発行の人は新しいQRになります(発行済み1人/新規2人)");
    expect(byId(wrapper, "member-qr-revoke").text()).toContain("発行済み1人");
    expect(isChecked(wrapper, "member-qr-revoke-sessions")).toBe(false);
    await byId(wrapper, "member-qr-target-missing").setValue(true);
    expect(note()).toContain("(発行済み0人/新規2人)");
    expect(isDisabled(wrapper, "member-qr-revoke")).toBe(true);
    const info = wrapper.find(".member-qr__info");
    expect(info.element.tagName).toBe("DETAILS");
    expect(info.text()).toContain("受付QRの仕組み");
    expect(info.text()).toContain("QRを差し替えるには: 無効化 → 出力");
  });

  it("選択中の一般メンバーがいれば、それが初期の対象になる", async () => {
    const { wrapper, repo } = await mountEditor(people());
    await check(wrapper, "Carol").setValue(true);
    await check(wrapper, "管理者").setValue(true);
    await openBulk(wrapper);
    expect(isChecked(wrapper, "member-qr-target-selected")).toBe(true);
    await click(wrapper, "member-qr-download");
    expect(repo.issueLoginKeys.mock.calls).toEqual([[["carol"]]]);
  });

  it("対象が0人なら、出力も無効化もできない", async () => {
    const { wrapper } = await mountEditor([{ id: "admin", name: "管理者", isAdmin: true }]);
    await openBulk(wrapper);
    expect(isDisabled(wrapper, "member-qr-download")).toBe(true);
    expect(isDisabled(wrapper, "member-qr-revoke")).toBe(true);
  });

  it("出力: PNG(ログインURLのQR)をまとめた ZIP を保存し、一覧を読み直す", async () => {
    const { wrapper, repo } = await mountEditor(people());
    await openBulk(wrapper);
    await click(wrapper, "member-qr-download");

    expect(repo.issueLoginKeys.mock.calls).toEqual([[["alice", "bob", "carol"]]]);
    expect(saveFile).toHaveBeenCalledTimes(1);
    expect(savedFile().filename).toMatch(/^member-qr-\d{8}-\d{6}\.zip$/);
    expect(savedFile().mime).toBe("application/zip");
    const files = unzipSync(savedFile().bytes);
    expect(Object.keys(files)).toEqual(["alice_Alice.png", "bob_Bob.png", "carol_Carol.png"]);
    expect([...files["bob_Bob.png"]]).toEqual([...qrPngBytes(loginUrl("bob"))]);
    expect(repo.listAccounts).toHaveBeenCalledTimes(2);
    expect(rowOf(wrapper, "Alice").text()).toContain("発行済み");
    expect(byId(wrapper, "member-qr-note").text()).toContain("(発行済み3人/新規0人)");
  });

  it("出力は10人ずつ頼み、進捗を出す。実行中は操作も閉じることもできない", async () => {
    const { wrapper, repo } = await mountEditor(crowd(25));
    const original = repo.issueLoginKeys.getMockImplementation()!;
    const releases: (() => void)[] = [];
    repo.issueLoginKeys.mockImplementation(async (ids: string[]) => {
      await new Promise<void>((resolve) => releases.push(resolve));
      return original(ids);
    });
    await openBulk(wrapper);
    await click(wrapper, "member-qr-download");

    const progress = () => byId(wrapper, "member-qr-progress").text();
    expect(progress()).toBe("発行中… 0 / 25人");
    expect(isDisabled(wrapper, "member-qr-download")).toBe(true);
    expect(isDisabled(wrapper, "member-qr-revoke")).toBe(true);
    expect(buttonByText(wrapper, "閉じる")!.attributes("disabled")).toBeDefined();
    expect(buttonByLabel(wrapper, "閉じる")).toBeUndefined();
    releases[0]();
    await flushPromises();
    expect(progress()).toBe("発行中… 10 / 25人");
    releases[1]();
    await flushPromises();
    expect(progress()).toBe("発行中… 20 / 25人");
    expect(saveFile).not.toHaveBeenCalled();
    releases[2]();
    await flushPromises();

    expect(repo.issueLoginKeys.mock.calls.map((c) => c[0].length)).toEqual([10, 10, 5]);
    expect(Object.keys(unzipSync(savedFile().bytes))).toHaveLength(25);
    expect(byId(wrapper, "member-qr-progress").exists()).toBe(false);
  });

  it("途中で失敗したら中断してエラーを出し、ZIP は保存せず、一覧は読み直す。もう一度押せば出力できる", async () => {
    const { wrapper, repo } = await mountEditor(crowd(25));
    const original = repo.issueLoginKeys.getMockImplementation()!;
    repo.issueLoginKeys.mockImplementationOnce(original).mockRejectedValueOnce(new Error("boom"));
    await openBulk(wrapper);
    await click(wrapper, "member-qr-download");

    expect(repo.issueLoginKeys).toHaveBeenCalledTimes(2);
    expect(saveFile).not.toHaveBeenCalled();
    expect(byId(wrapper, "member-qr-dialog").text()).toContain("boom");
    expect(repo.listAccounts).toHaveBeenCalledTimes(2);

    await click(wrapper, "member-qr-download");
    expect(saveFile).toHaveBeenCalledTimes(1);
    expect(byId(wrapper, "member-qr-dialog").text()).not.toContain("boom");
  });

  it.each([false, true])("無効化: 確認してから、発行済みの人だけを10人ずつ無効化する(セッション終了=%s)", async (sessions) => {
    const { wrapper, repo } = await mountEditor(crowd(25));
    await openBulk(wrapper);
    await byId(wrapper, "member-qr-revoke-sessions").setValue(sessions);
    await click(wrapper, "member-qr-revoke");

    expect(confirmMock).toHaveBeenCalledTimes(1);
    const options = confirmMock.mock.calls[0][0] as { message: string; danger: boolean };
    expect(options.danger).toBe(true);
    expect(options.message).toContain("13人の受付QRを無効化します");
    expect(options.message).toContain(sessions ? "ログイン中のセッションも終了します" : "ログイン中のセッションは終了しません");
    const calls = repo.revokeLoginKeys.mock.calls;
    expect(calls.map((c) => c[0].length)).toEqual([10, 3]);
    expect(calls.flatMap((c) => c[0])).toEqual(Array.from({ length: 13 }, (_, i) => `p${i * 2 + 1}`));
    expect(calls.map((c) => c[1])).toEqual([{ revokeSessions: sessions }, { revokeSessions: sessions }]);
    expect(isDisabled(wrapper, "member-qr-revoke")).toBe(true);
    expect(byId(wrapper, "member-qr-note").text()).toContain("(発行済み0人/新規25人)");
  });

  it("無効化は、確認でキャンセルしたら何もしない。失敗したらエラーを出す", async () => {
    const { wrapper, repo } = await mountEditor(people());
    await openBulk(wrapper);
    confirmMock.mockResolvedValueOnce(false);
    await click(wrapper, "member-qr-revoke");
    expect(repo.revokeLoginKeys).not.toHaveBeenCalled();

    repo.revokeLoginKeys.mockRejectedValueOnce(new Error("busy"));
    await click(wrapper, "member-qr-revoke");
    expect(byId(wrapper, "member-qr-dialog").text()).toContain("busy");
  });

  it("閉じて開き直すと、対象とセッション終了のチェックは初期状態に戻る", async () => {
    const { wrapper } = await mountEditor(people());
    await openBulk(wrapper);
    await byId(wrapper, "member-qr-target-missing").setValue(true);
    await byId(wrapper, "member-qr-revoke-sessions").setValue(true);
    await buttonByText(wrapper, "閉じる")!.trigger("click");
    await openBulk(wrapper);
    expect(isChecked(wrapper, "member-qr-target-all")).toBe(true);
    expect(isChecked(wrapper, "member-qr-revoke-sessions")).toBe(false);
  });
});

describe("編集ダイアログの受付QR", () => {
  const openEditOf = async (wrapper: Wrapper, name: string) => {
    await rowOf(wrapper, name).find('button[aria-label="編集"]').trigger("click");
  };
  const status = (wrapper: Wrapper) => byId(wrapper, "member-qr-field").text();

  it("追加と、管理者の編集では出さない", async () => {
    const { wrapper } = await mountEditor(people());
    await click(wrapper, "member-add");
    expect(byId(wrapper, "member-qr-field").exists()).toBe(false);
    await openEditOf(wrapper, "管理者");
    expect(byId(wrapper, "member-qr-field").exists()).toBe(false);
    await wrapper.find('[data-testid="member-is-admin"]').setValue(false);
    expect(byId(wrapper, "member-qr-field").exists()).toBe(false);
  });

  it("未発行なら発行してダウンロードでき、発行後は再ダウンロード(同じQR)になる", async () => {
    const { wrapper, repo } = await mountEditor(people());
    await openEditOf(wrapper, "Alice");
    expect(status(wrapper)).toContain("受付QR: 未発行");
    expect(byId(wrapper, "member-qr-png").text()).toBe("QRを発行してダウンロード");
    expect(isDisabled(wrapper, "member-qr-invalidate")).toBe(true);

    await click(wrapper, "member-qr-png");
    expect(repo.issueLoginKeys.mock.calls).toEqual([[["alice"]]]);
    expect(savedFile()).toMatchObject({ filename: "alice_Alice.png", mime: "image/png" });
    expect([...savedFile().bytes]).toEqual([...qrPngBytes(loginUrl("alice"))]);
    expect(status(wrapper)).toContain("受付QR: 発行済み");
    expect(byId(wrapper, "member-qr-png").text()).toBe("QRを再ダウンロード(同じQR)");

    await click(wrapper, "member-qr-png");
    expect(saveFile.mock.calls[1][0].bytes).toEqual(saveFile.mock.calls[0][0].bytes);
    expect(confirmMock).not.toHaveBeenCalled();
    expect(repo.updateMember).not.toHaveBeenCalled();
  });

  it.each([false, true])("無効化: 確認してから無効化し、次の操作を案内する(セッション終了=%s)", async (sessions) => {
    // teleport のスタブは親の再描画で中身を作り直すので、欄の中の表示が残ることは本物の Teleport で確かめる。
    const repo = makeRepo(people());
    register(repo);
    const mounted = mount(MembersEditor, { attachTo: document.body });
    await flushPromises();
    await openEditOf(mounted as unknown as Wrapper, "Bob");
    await flushPromises();
    const wrapper = new DOMWrapper(document.body) as unknown as Wrapper;
    await byId(wrapper, "member-qr-field-sessions").setValue(sessions);
    await click(wrapper, "member-qr-invalidate");

    const { message } = confirmMock.mock.calls[0][0] as { message: string };
    expect(message).toContain(
      "Bobさんの受付QRを無効化します。配布済みのQRは使えなくなります。差し替える場合は、続けて[QRを発行してダウンロード]を押してください。",
    );
    expect(message.includes("ログイン中のセッションも終了します")).toBe(sessions);
    expect(repo.revokeLoginKeys).toHaveBeenCalledWith(["bob"], { revokeSessions: sessions });
    expect(status(wrapper)).toContain("受付QR: 未発行");
    expect(status(wrapper)).toContain("無効化しました。新しいQRは[QRを発行してダウンロード]から発行できます");
    expect(byId(wrapper, "member-qr-png").text()).toBe("QRを発行してダウンロード");
    // 続けて発行すると、案内は消える
    await click(wrapper, "member-qr-png");
    expect(status(wrapper)).not.toContain("無効化しました");
    mounted.unmount();
  });

  it("無効化は、確認でキャンセルしたら何もしない", async () => {
    const { wrapper, repo } = await mountEditor(people());
    await openEditOf(wrapper, "Bob");
    confirmMock.mockResolvedValueOnce(false);
    await click(wrapper, "member-qr-invalidate");
    expect(repo.revokeLoginKeys).not.toHaveBeenCalled();
  });

  it("管理者にチェックしている間は操作できず、案内を出す", async () => {
    const { wrapper } = await mountEditor(people());
    await openEditOf(wrapper, "Bob");
    await wrapper.find('[data-testid="member-is-admin"]').setValue(true);
    expect(isDisabled(wrapper, "member-qr-png")).toBe(true);
    expect(isDisabled(wrapper, "member-qr-invalidate")).toBe(true);
    expect(status(wrapper)).toContain("管理者は受付QRの対象外です");
  });

  it("失敗したら理由を出す。別の人の編集を開くと、前の表示は残らない", async () => {
    const { wrapper, repo } = await mountEditor(people());
    repo.issueLoginKeys.mockRejectedValueOnce(new Error("boom"));
    await openEditOf(wrapper, "Alice");
    await click(wrapper, "member-qr-png");
    expect(status(wrapper)).toContain("boom");
    expect(saveFile).not.toHaveBeenCalled();
    await openEditOf(wrapper, "Carol");
    expect(status(wrapper)).not.toContain("boom");
  });
});
