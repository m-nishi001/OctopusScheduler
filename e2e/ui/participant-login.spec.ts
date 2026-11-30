import type { APIRequestContext } from "@playwright/test";
import { ADMIN_ID, ADMIN_PASSWORD, adminRpc, expect, issueLoginKey, newDevice, test } from "./fixtures";
import { downloadBy, expectQrPng, qrLoginUrlOf } from "./helpers/member-qr";

/**
 * 受付QR(参加者個別のログインキー)と、役割(管理者 / 参加者)ごとの入口の出し分け。
 * 参加者は各テストの中で作り、終わったら消す(他のテストの名簿に影響しない)。
 * 実 workerd 上で、参加者を別々のブラウザコンテキスト(=別のスマホ)として同時に動かす。
 */

const CROWD = 10;
const PASSWORD = "participant-pw-1234";
const ids = Array.from({ length: CROWD }, (_, i) => `p0-e2e-${String(i + 1).padStart(2, "0")}`);
const keys = new Map<string, string>();

const qrUrl = (id: string, key: string) => `/#/login?id=${encodeURIComponent(id)}&key=${encodeURIComponent(key)}`;

test.describe.configure({ mode: "serial" });

async function createParticipants(request: APIRequestContext) {
  for (const id of ids) {
    await adminRpc(request, "accounts_addMember", { id, name: `参加者${id.slice(-2)}` });
    await adminRpc(request, "accounts_setPassword", { id, password: PASSWORD });
    keys.set(id, await issueLoginKey(request, id));
  }
}

async function removeParticipants(request: APIRequestContext) {
  for (const id of ids) await adminRpc(request, "accounts_deleteMember", { id });
}

test.beforeAll(async ({ request }) => {
  await createParticipants(request);
});

test.afterAll(async ({ request }) => {
  await removeParticipants(request);
});

test.describe("受付QRでのログイン", () => {
  test("QRのURLを開くと、そのままログインして参加者ポータルへ。キーはURLに残らない", async ({ browser }) => {
    const [id] = ids;
    const d = await newDevice(browser, { mobile: true });
    await d.page.goto(qrUrl(id, keys.get(id)!));
    await expect(d.page.getByTestId("home-greeting")).toContainText("参加者01 さん");
    await expect(d.page).toHaveURL(/#\/p$/);
    expect(d.page.url()).not.toContain(keys.get(id)!);

    // リロードしてもログインは維持される
    await d.page.reload();
    await expect(d.page.getByTestId("home-greeting")).toBeVisible();
    await d.context.close();
  });

  test("キーを外部のQR生成サービスなどに送らない", async ({ browser }) => {
    const [id] = ids;
    const d = await newDevice(browser, { mobile: true });
    const external: string[] = [];
    d.page.on("request", (req) => {
      const url = new URL(req.url());
      if (url.host !== new URL(process.env.BASE!).host) external.push(req.url());
    });
    await d.page.goto(qrUrl(id, keys.get(id)!));
    await expect(d.page.getByTestId("home-greeting")).toBeVisible();
    expect(external.filter((u) => u.includes(keys.get(id)!))).toEqual([]);
    await d.context.close();
  });

  test("無効なキーはログインできず、フォームからID/パスワードで入れる", async ({ browser }) => {
    const [id] = ids;
    const d = await newDevice(browser, { mobile: true });
    await d.page.goto(qrUrl(id, "0".repeat(64)));
    await expect(d.page.getByText("QRコードでログインできませんでした")).toBeVisible();
    await expect(d.page).toHaveURL(/#\/login$/);
    await expect(d.page.locator('input[autocomplete="username"]')).toHaveValue(id);

    await d.page.locator('input[type="password"]').fill(PASSWORD);
    await d.page.getByRole("button", { name: "ログイン" }).click();
    await expect(d.page.getByTestId("home-greeting")).toBeVisible();
    await d.context.close();
  });

  test("出力し直しても同じQRで入れる。無効化すると古いQRは使えず、次に出力した新しいQRで入れる", async ({ browser, request }) => {
    const id = ids[1];
    const first = keys.get(id)!;
    expect(await issueLoginKey(request, id)).toBe(first);

    /** 別のスマホでQRのURLを開き、入れるかどうかを確かめる。 */
    const scan = async (key: string, accepted: boolean) => {
      const d = await newDevice(browser, { mobile: true });
      await d.page.goto(qrUrl(id, key));
      if (accepted) await expect(d.page.getByTestId("home-greeting")).toBeVisible();
      else await expect(d.page.getByText("QRコードでログインできませんでした")).toBeVisible();
      await d.context.close();
    };
    await scan(first, true);

    await adminRpc(request, "accounts_revokeLoginKeys", { ids: [id] });
    await scan(first, false);

    const next = await issueLoginKey(request, id);
    keys.set(id, next);
    expect(next).not.toBe(first);
    await scan(first, false);
    await scan(next, true);
  });

  test("無効化で「セッションも終了する」を選んだときだけ、ログイン中の端末がログアウトになる", async ({ browser, request }) => {
    const id = ids[3];
    const d = await newDevice(browser, { mobile: true });
    await d.page.goto(qrUrl(id, await issueLoginKey(request, id)));
    await expect(d.page.getByTestId("home-greeting")).toBeVisible();
    const token = (await d.page.evaluate(() => sessionStorage.getItem("octopus-session-token")))!;
    const session = async () => {
      const res = await d.page.request.post("/rpc", { data: { name: "accounts_getSession", args: { token } } });
      return (await res.json()).data as { member: { id: string } } | null;
    };

    await adminRpc(request, "accounts_revokeLoginKeys", { ids: [id] });
    expect((await session())?.member.id).toBe(id);

    await issueLoginKey(request, id);
    await adminRpc(request, "accounts_revokeLoginKeys", { ids: [id], revokeSessions: true });
    expect(await session()).toBeNull();
    await d.page.reload();
    await expect(d.page).toHaveURL(/#\/login/);
    await d.context.close();
  });

  test("管理者には受付QRを発行できない", async ({ request }) => {
    await expect(adminRpc(request, "accounts_issueLoginKeys", { ids: [ADMIN_ID] })).rejects.toThrow(/non-admin/);
  });
});

test.describe("役割ごとの入口", () => {
  test("参加者は管理画面を直打ちしても参加者ポータルへ戻される", async ({ browser }) => {
    const [id] = ids;
    const d = await newDevice(browser, { mobile: true });
    await d.page.goto("/#/login");
    await d.page.locator('input[autocomplete="username"]').fill(id);
    await d.page.locator('input[type="password"]').fill(PASSWORD);
    await d.page.getByRole("button", { name: "ログイン" }).click();
    await expect(d.page).toHaveURL(/#\/p$/);

    for (const path of ["/home", "/settings", "/sessions", "/execute", "/session/console/whatever"]) {
      await d.page.goto(`/#${path}`);
      await expect(d.page.getByTestId("home-greeting")).toBeVisible();
      await expect(d.page).toHaveURL(/#\/p$/);
    }
    // ログイン済みなら /login を開いても参加者ポータルへ
    await d.page.goto("/#/login");
    await expect(d.page).toHaveURL(/#\/p$/);
    await d.context.close();
  });

  test("参加者のサーバー権限は管理者APIに及ばない(UIを迂回しても拒否される)", async ({ browser }) => {
    const [id] = ids;
    const d = await newDevice(browser, { mobile: true });
    await d.page.goto(qrUrl(id, keys.get(id)!));
    await expect(d.page.getByTestId("home-greeting")).toBeVisible();
    const token = await d.page.evaluate(() => sessionStorage.getItem("octopus-session-token"));
    expect(token).toBeTruthy();
    for (const name of ["accounts_listAccounts", "accounts_issueLoginKeys", "accounts_revokeLoginKeys", "accounts_setPassword", "sessionHub_listSessions"]) {
      const res = await d.page.request.post("/rpc", { data: { name, args: { __octopusAuth: token, args: { id, ids: [id], password: "hacked-password-1" } } } });
      const body = await res.text();
      expect(body, name).toContain("Unauthorized");
    }
    await d.context.close();
  });

  test("管理者は同じURLから入って管理画面に着き、参加者ポータルも開ける", async ({ browser }) => {
    const d = await newDevice(browser);
    await d.page.goto("/");
    await expect(d.page).toHaveURL(/#\/login/);
    await d.page.locator('input[autocomplete="username"]').fill(ADMIN_ID);
    await d.page.locator('input[type="password"]').fill(ADMIN_PASSWORD);
    await d.page.getByRole("button", { name: "ログイン" }).click();
    await expect(d.page).toHaveURL(/#\/home$/);
    await d.page.goto("/#/p");
    await expect(d.page.getByTestId("home-greeting")).toBeVisible();
    await d.context.close();
  });
});

test.describe("管理画面からの受付QR発行", () => {
  test("編集画面からPNGを出力でき、出力し直しても同じ画像。無効化は確認が要り、次の出力は新しいQRになる", async ({ browser, request }) => {
    const id = ids[2];
    await adminRpc(request, "accounts_revokeLoginKeys", { ids: [id] });
    const admin = await newDevice(browser, { signedIn: true });
    const external: string[] = [];
    admin.page.on("request", (req) => {
      const url = new URL(req.url());
      if (url.protocol.startsWith("http") && url.host !== new URL(process.env.BASE!).host) external.push(req.url());
    });
    await admin.page.goto("/#/settings?tab=members");
    const row = admin.page.locator("tbody tr", { hasText: id });
    await expect(row).toContainText("未発行");
    await row.getByRole("button", { name: "編集" }).click();
    const field = admin.page.getByTestId("member-qr-field");
    const png = field.getByTestId("member-qr-png");
    await expect(field).toContainText("受付QR: 未発行");
    await expect(png).toHaveText("QRを発行してダウンロード");

    const first = await downloadBy(admin.page, png);
    expect(first.filename).toBe(`${id}_参加者03.png`);
    await expect(png).toHaveText("QRを再ダウンロード(同じQR)");
    await expect(row).toContainText("発行済み");
    const firstKey = await issueLoginKey(request, id);
    expectQrPng(first.bytes, await qrLoginUrlOf(admin.page, request, id, firstKey));
    expect((await downloadBy(admin.page, png)).bytes.equals(first.bytes)).toBe(true);

    // 確認でキャンセルすれば、何も起きない
    const confirm = admin.page.getByRole("dialog", { name: "受付QRの無効化" });
    await field.getByTestId("member-qr-invalidate").click();
    await expect(confirm).toContainText("参加者03さんの受付QRを無効化します");
    await confirm.getByRole("button", { name: "キャンセル" }).click();
    await expect(confirm).toBeHidden();
    await expect(field).toContainText("受付QR: 発行済み");

    await field.getByTestId("member-qr-invalidate").click();
    await confirm.getByRole("button", { name: "無効化", exact: true }).click();
    await expect(field).toContainText("無効化しました。新しいQRは[QRを発行してダウンロード]から発行できます");
    await expect(field).toContainText("受付QR: 未発行");

    const second = await downloadBy(admin.page, png);
    await expect(field).toContainText("受付QR: 発行済み");
    const secondKey = await issueLoginKey(request, id);
    expect(secondKey).not.toBe(firstKey);
    expect(second.bytes.equals(first.bytes)).toBe(false);
    expectQrPng(second.bytes, await qrLoginUrlOf(admin.page, request, id, secondKey));
    keys.set(id, secondKey);
    // QRはブラウザ内で作り、キーを外部へ送らない
    expect(external.filter((u) => /qr/i.test(u) || u.includes(firstKey) || u.includes(secondKey))).toEqual([]);
    await admin.context.close();
  });

  test("管理者の行は受付QRが「—」で、行にも編集画面にも受付QRの操作が出ない", async ({ browser }) => {
    const admin = await newDevice(browser, { signedIn: true });
    await admin.page.goto("/#/settings?tab=members");
    const row = admin.page.locator("tbody tr", { hasText: ADMIN_ID }).first();
    await expect(row.locator('td[data-label="受付QR"]')).toHaveText("—");
    await expect(row.getByRole("button", { name: /QR/ })).toHaveCount(0);
    await row.getByRole("button", { name: "編集" }).click();
    await expect(admin.page.getByTestId("member-is-admin")).toBeVisible();
    await expect(admin.page.getByTestId("member-qr-field")).toHaveCount(0);
    await admin.context.close();
  });
});

test.describe("受付の混雑", () => {
  test(`${CROWD}人が同時にQRを読み取っても、全員が自分の名前でログインできる`, async ({ browser, request }) => {
    // 直前までのテストで失効・再発行したキーに依存しないよう、全員のキーを発行し直す
    for (const id of ids) keys.set(id, await issueLoginKey(request, id));

    const devices = await Promise.all(ids.map(() => newDevice(browser, { mobile: true })));
    // 受付で一斉に読み取った状況: 全員のログインを同時に始める
    await Promise.all(devices.map((d, i) => d.page.goto(qrUrl(ids[i], keys.get(ids[i])!))));
    for (const [i, d] of devices.entries()) {
      await expect(d.page.getByTestId("home-greeting"), ids[i]).toContainText(`参加者${ids[i].slice(-2)} さん`);
      await expect(d.page).toHaveURL(/#\/p$/);
    }
    await Promise.all(devices.map((d) => d.context.close()));
  });
});
