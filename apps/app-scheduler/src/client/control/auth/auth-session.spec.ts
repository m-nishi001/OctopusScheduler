import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ token: null as string | null }));
const repo = vi.hoisted(() => ({ getSession: vi.fn(), login: vi.fn(), loginWithKey: vi.fn(), logout: vi.fn() }));
const device = vi.hoisted(() => ({ ensure: vi.fn(), reset: vi.fn() }));
/** 呼ばれた順番の控え。 */
const calls = vi.hoisted(() => [] as string[]);
const tabs = vi.hoisted(() => ({ announce: vi.fn(), listener: null as null | ((token: string) => void) }));

vi.mock("@octopus/client-common/storage/app-indexeddb-manager", () => ({
  DeviceResetError: class DeviceResetError extends Error {},
  ensureDeviceDataFor: device.ensure,
  resetDeviceData: device.reset,
}));
vi.mock("@octopus/client-common/auth/session-tab-sync", () => ({
  announceLogout: tabs.announce,
  onLogoutAnnounced: (fn: (token: string) => void) => {
    tabs.listener = fn;
  },
}));

vi.mock("@octopus/client-common/auth/session-token-store", () => ({
  getSessionToken: () => store.token,
  setSessionToken: (t: string | null) => {
    store.token = t;
  },
}));
vi.mock("@octopus/accounts", () => ({ AccountsRepository: class AccountsRepository {} }));
vi.mock("tsyringe", () => ({ container: { resolve: () => repo } }));

async function load() {
  vi.resetModules();
  return import("./auth-session");
}

beforeEach(() => {
  store.token = "fake-token";
  repo.getSession.mockReset();
  repo.login.mockReset();
  repo.loginWithKey.mockReset();
  repo.logout.mockReset();
  device.ensure.mockReset();
  device.reset.mockReset();
  tabs.announce.mockReset();
  calls.length = 0;
});

const admin = { id: "a", name: "管理者", isAdmin: true };
const guest = { id: "p", name: "参加者", isAdmin: false };

describe("ensureRole", () => {
  it("通信エラーのときは「確認できない」を返し、トークンを消さない", async () => {
    repo.getSession.mockRejectedValue(new Error("network"));
    const { ensureRole } = await load();
    expect(await ensureRole()).toBe("unverified");
    expect(store.token).toBe("fake-token");
    // 再試行は接続待ち画面のバックオフに任せる(API クライアント内部の再試行は使わない)
    expect(repo.getSession).toHaveBeenCalledWith("fake-token", { retries: 0 });
  });

  it("サーバーが null を返したら未ログイン(null)になり、トークンが消える", async () => {
    repo.getSession.mockResolvedValue(null);
    const { ensureRole } = await load();
    expect(await ensureRole()).toBeNull();
    expect(store.token).toBeNull();
  });

  it("通信エラーのあと、再試行して成功すると役割が返る", async () => {
    repo.getSession
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce({ member: { id: "a", isAdmin: true }, instanceId: "instance-1" });
    const { ensureRole } = await load();
    expect(await ensureRole()).toBe("unverified");
    expect(await ensureRole()).toBe("admin");
    expect(store.token).toBe("fake-token");
    expect(await ensureRole()).toBe("admin");
    expect(repo.getSession).toHaveBeenCalledTimes(2);
  });

  it("トークンが無ければサーバーに問い合わせず未ログイン", async () => {
    store.token = null;
    const { ensureRole } = await load();
    expect(await ensureRole()).toBeNull();
    expect(repo.getSession).not.toHaveBeenCalled();
  });
});

describe("端末のデータの確認", () => {
  const ways = [
    ["signIn", (m: Awaited<ReturnType<typeof load>>) => m.signIn("a", "pw"), () => repo.login],
    ["signInWithKey", (m: Awaited<ReturnType<typeof load>>) => m.signInWithKey("a", "k"), () => repo.loginWithKey],
  ] as const;

  it.each(ways)("%s: 管理者は、確認が終わってからトークンとログイン中のメンバーを入れる", async (_name, act, rpc) => {
    store.token = null;
    rpc().mockResolvedValue({ token: "new-token", member: admin, instanceId: "i1" });
    const module = await load();
    const { currentMember } = module.useAuthSession();
    let finish: () => void = () => undefined;
    device.ensure.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    const done = act(module);
    await vi.waitFor(() => expect(device.ensure).toHaveBeenCalledWith("i1"));
    expect(currentMember.value).toBeNull();
    expect(store.token).toBeNull();
    finish();
    await done;
    expect(currentMember.value?.id).toBe("a");
    expect(store.token).toBe("new-token");
  });

  it.each(ways)("%s: 消せなければログインにせず、発行されたセッションを破棄する", async (_name, act, rpc) => {
    store.token = null;
    rpc().mockResolvedValue({ token: "new-token", member: admin, instanceId: "i1" });
    device.ensure.mockRejectedValue(new Error("消せません"));
    const module = await load();
    await expect(act(module)).rejects.toThrow("消せません");
    expect(module.useAuthSession().currentMember.value).toBeNull();
    expect(store.token).toBeNull();
    expect(repo.logout).toHaveBeenCalledWith("new-token");
  });

  it("復帰でも、確認が終わるまでメンバーを入れない。失敗したら「確認できない」になり、再試行できる", async () => {
    repo.getSession.mockResolvedValue({ member: admin, instanceId: "i1" });
    const { DeviceResetError } = await import("@octopus/client-common/storage/app-indexeddb-manager");
    device.ensure.mockRejectedValueOnce(new DeviceResetError("消せません" as never));
    const module = await load();
    const session = module.useAuthSession();
    expect(await module.ensureRole()).toBe("unverified");
    expect(session.currentMember.value).toBeNull();
    expect(store.token).toBe("fake-token");

    let seen: unknown = "未確認";
    device.ensure.mockImplementationOnce(async () => {
      seen = session.currentMember.value;
    });
    expect(await module.ensureRole()).toBe("admin");
    expect(seen).toBeNull();
    expect(session.deviceError.value).toBeNull();
  });

  it("参加者は端末のデータを確かめない", async () => {
    repo.getSession.mockResolvedValue({ member: guest, instanceId: "i1" });
    const { ensureRole } = await load();
    expect(await ensureRole()).toBe("participant");
    expect(device.ensure).not.toHaveBeenCalled();
  });
});

describe("ログアウト", () => {
  function setup() {
    vi.stubGlobal("sessionStorage", { clear: () => calls.push("sessionStorage.clear") });
    repo.logout.mockImplementation(async () => void calls.push("server"));
    tabs.announce.mockImplementation(() => calls.push("announce"));
  }

  it("止める → sessionStorage を空にする → 別タブへ知らせる → サーバー、の順。IndexedDB は消さない", async () => {
    setup();
    const { signOut, onBeforeSignOut } = await load();
    onBeforeSignOut(() => calls.push("stop"));
    await signOut();
    expect(calls).toEqual(["stop", "sessionStorage.clear", "announce", "server"]);
    expect(repo.logout).toHaveBeenCalledWith("fake-token");
    expect(store.token).toBeNull();
    expect(device.reset).not.toHaveBeenCalled();
    expect(device.ensure).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("同じトークンの別タブのログアウトだけに従う(サーバーは呼ばない)", async () => {
    setup();
    const { followLogoutFromOtherTabs } = await load();
    const then = vi.fn();
    followLogoutFromOtherTabs(then);
    tabs.listener!("another-token");
    expect(then).not.toHaveBeenCalled();
    expect(store.token).toBe("fake-token");
    tabs.listener!("fake-token");
    expect(then).toHaveBeenCalledOnce();
    expect(store.token).toBeNull();
    expect(repo.logout).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("キャッシュを削除すると、タブの状態を捨てて端末のデータを消す", async () => {
    setup();
    device.reset.mockImplementation(async () => void calls.push("reset"));
    const { clearDeviceCache } = await load();
    await clearDeviceCache();
    expect(calls).toEqual(["sessionStorage.clear", "reset"]);
    expect(device.reset).toHaveBeenCalledWith(null);
    vi.unstubAllGlobals();
  });
});
