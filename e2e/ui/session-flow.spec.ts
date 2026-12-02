import { addParticipant, ADMIN_ID, ADMIN_PASSWORD, adminRpc, createSession, expect, isGas, loginByQr, newDevice, openAdvanced, publishPortal, removeParticipant, route, test } from "./fixtures";
import { expectNoHorizontalOverflow } from "./helpers/responsive";

/**
 * ホスト(投影)・管理・参加者の3種類の端末を、別々のブラウザコンテキストとして同時に動かす。
 * 実 workerd(Durable Object + WebSocket)上で、画面から見える挙動を通しで確認する。
 * 参加者は受付QRでログインした別々のスマホ。参加者・セッションは各テストの中で作り、終わったら消す。
 */

const PREFIX = "sf-e2e";
const ids = Array.from({ length: 5 }, (_, i) => `${PREFIX}-${i + 1}`);
const keys = new Map<string, string>();
const sessionIds: string[] = [];

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ request }) => {
  for (const [i, id] of ids.entries()) keys.set(id, await addParticipant(request, id, `参加者${i + 1}`));
});

test.afterAll(async ({ request }) => {
  for (const sessionId of sessionIds) await adminRpc(request, "sessionHub_closeSession", { sessionId }).catch(() => undefined);
  for (const id of ids) await removeParticipant(request, id).catch(() => undefined);
});

const login = (browser: import("@playwright/test").Browser, i = 0) => loginByQr(browser, ids[i], keys.get(ids[i])!);

test.describe("認証", () => {
  test("未ログインでは、管理画面も参加者ポータルもログイン画面へ", async ({ browser }) => {
    const d = await newDevice(browser);
    await d.page.goto("/#/sessions");
    await expect(d.page).toHaveURL(/#\/login/);
    await d.page.goto("/#/session/host/whatever");
    await expect(d.page).toHaveURL(/#\/login/);
    await d.page.goto("/#/session/console/whatever");
    await expect(d.page).toHaveURL(/#\/login/);
    await d.page.goto("/#/p");
    await expect(d.page).toHaveURL(/#\/login/);
    await d.context.close();
  });

  test("誤ったパスワードは拒否され、正しい認証情報でログインすると元の画面へ戻る", async ({ browser }) => {
    const d = await newDevice(browser);
    await d.page.goto("/#/sessions");
    await expect(d.page).toHaveURL(/#\/login/);
    await d.page.locator('input[autocomplete="username"]').fill(ADMIN_ID);
    await d.page.locator('input[type="password"]').fill("wrong-password-123");
    await d.page.getByRole("button", { name: "ログイン" }).click();
    await expect(d.page.getByText("Invalid id or password")).toBeVisible();
    await expect(d.page).toHaveURL(/#\/login/);

    await d.page.locator('input[type="password"]').fill(ADMIN_PASSWORD);
    await d.page.getByRole("button", { name: "ログイン" }).click();
    await expect(d.page.getByRole("heading", { name: "セッション" })).toBeVisible();
    await expect(d.page).toHaveURL(/#\/sessions/);

    // ログイン状態はリロードしても維持される(誤操作対策)
    await d.page.reload();
    await expect(d.page.getByRole("heading", { name: "セッション" })).toBeVisible();
    await d.context.close();
  });

  test("ログイン状態はタブごと: 手で開いた新しいタブは未ログイン、「実行画面を開く」のタブはログイン済みで開く", async ({ browser }) => {
    // signedIn は使わない(コンテキストの全タブへトークンが入り、引き継ぎを確かめられない)
    const d = await newDevice(browser);
    await d.page.goto("/#/login");
    await d.page.locator('input[autocomplete="username"]').fill(ADMIN_ID);
    await d.page.locator('input[type="password"]').fill(ADMIN_PASSWORD);
    await d.page.getByRole("button", { name: "ログイン" }).click();
    await expect(d.page).toHaveURL(/#\/home/);

    const manual = await d.context.newPage();
    await manual.goto("/#/settings");
    await expect(manual).toHaveURL(/#\/login/);

    await d.page.goto("/#/settings");
    const [popup] = await Promise.all([d.page.waitForEvent("popup"), d.page.getByRole("button", { name: "実行画面を開く" }).click()]);
    await expect.poll(() => popup.evaluate(() => sessionStorage.getItem("octopus-session-token"))).toBeTruthy();
    await popup.reload();
    await expect(popup).toHaveURL(/#\/execute/);
    expect(await d.page.evaluate(() => localStorage.length)).toBe(0);
    await d.context.close();
  });
});

test.describe("再読み込み時の通信エラー", () => {
  const TOKEN_KEY = "octopus-session-token";

  test("通信できないまま再読み込みしても、ログイン画面へ飛ばさず接続待ち画面を出し、復帰したら元の画面へ戻る", async ({ browser }) => {
    test.skip(isGas, "Cloudflare 専用(GAS 版は /rpc を使わず google.script.run で通信するため、/rpc の遮断では通信エラーを再現できない)");
    const d = await newDevice(browser, { signedIn: true });
    await d.page.goto("/#/sessions");
    await expect(d.page.getByRole("heading", { name: "セッション" })).toBeVisible();

    // ページ本体は取得できる状態で、RPC だけが通信エラーになる状況(圏外・タイムアウト相当)
    const rpcBodies: string[] = [];
    await d.context.route("**/rpc", (r) => {
      rpcBodies.push(r.request().postData() ?? "");
      return r.abort("internetdisconnected");
    });
    await d.page.reload();
    await expect(d.page.getByTestId("connecting-view")).toBeVisible();
    await expect(d.page).toHaveURL(/#\/connecting\?redirect=(%2F|\/)sessions/);
    // 管理画面の中身は出ない。表示するのは文言とリンクだけ
    await expect(d.page.getByRole("heading", { name: "セッション" })).toHaveCount(0);
    await expect(d.page.getByTestId("connecting-to-login")).toBeVisible();
    // トークンは残り、ログイン画面には行かない
    expect(await d.page.evaluate((k) => sessionStorage.getItem(k), TOKEN_KEY)).not.toBeNull();
    await expect(d.page).not.toHaveURL(/#\/login/);

    await d.context.unroute("**/rpc");
    await expect(d.page.getByRole("heading", { name: "セッション" })).toBeVisible({ timeout: 20_000 });
    await expect(d.page).toHaveURL(/#\/sessions/);
    await d.context.close();
  });

  test("サーバーが無効と判定したトークン(改ざん)は、接続待ちにならずログイン画面へ送られ、トークンが消える", async ({ browser }) => {
    const d = await newDevice(browser);
    await d.page.goto("/#/login");
    await d.page.evaluate((k) => sessionStorage.setItem(k, "tampered-invalid-token-0000"), TOKEN_KEY);
    await d.page.goto("/#/sessions");
    await d.page.reload();
    // GAS 版は応答に遅延があるので、確認が終わってログイン画面が出るまで待ってから確かめる
    await expect(d.page.locator('input[autocomplete="username"]')).toBeVisible();
    await expect(d.page).toHaveURL(/#\/login/);
    await expect(d.page.getByTestId("connecting-view")).toHaveCount(0);
    await expect.poll(() => d.page.evaluate((k) => sessionStorage.getItem(k), TOKEN_KEY)).toBeNull();
    await d.context.close();
  });

  test("別のタブでログアウトしたあと再読み込みすると、ログイン画面になる", async ({ browser }) => {
    const d = await newDevice(browser);
    await d.page.goto("/#/login");
    await d.page.locator('input[autocomplete="username"]').fill(ADMIN_ID);
    await d.page.locator('input[type="password"]').fill(ADMIN_PASSWORD);
    await d.page.getByRole("button", { name: "ログイン" }).click();
    await expect(d.page).toHaveURL(/#\/home/);
    const token = await d.page.evaluate((k) => sessionStorage.getItem(k), TOKEN_KEY);
    // 別タブ相当: 同じトークンをサーバーで失効させる(ログアウト)
    const res = await d.page.request.post("/rpc", { data: { name: "accounts_logout", args: { token } } });
    expect(res.ok()).toBe(true);
    await d.page.reload();
    await expect(d.page.locator('input[autocomplete="username"]')).toBeVisible();
    await expect(d.page).toHaveURL(/#\/login/);
    await expect(d.page.getByTestId("connecting-view")).toHaveCount(0);
    await d.context.close();
  });

  test("参加者は通信できない状態で管理画面を開いても、中身は表示されない。接続待ちの戻り先も外部へ飛ばない", async ({ browser, request }) => {
    test.skip(isGas, "Cloudflare 専用(GAS 版は /rpc を使わず google.script.run で通信するため、/rpc の遮断では通信エラーを再現できない)");
    const adminDev = await newDevice(browser, { signedIn: true });
    await openSession(adminDev.page, request, "通信エラー確認");
    const d = await login(browser);
    await d.context.route("**/rpc", (r) => r.abort("internetdisconnected"));
    await d.page.goto("/#/sessions");
    await d.page.reload();
    await expect(d.page.getByTestId("connecting-view")).toBeVisible();
    await expect(d.page.getByRole("heading", { name: "セッション" })).toHaveCount(0);

    for (const bad of ["https://example.com", "//example.com"]) {
      await d.page.goto(`/#/connecting?redirect=${encodeURIComponent(bad)}`);
      await d.context.unroute("**/rpc");
      await expect(d.page.getByTestId("home-greeting")).toBeVisible({ timeout: 20_000 });
      expect(new URL(d.page.url()).origin).toBe(new URL(test.info().project.use.baseURL ?? d.page.url()).origin);
      await d.context.route("**/rpc", (r) => r.abort("internetdisconnected"));
    }
    await d.context.close();
    await adminDev.context.close();
  });

  test("セッション上限(1人10件)で追い出された端末は、再読み込みすると接続待ちではなくログイン画面になる", async ({ browser, request }) => {
    const id = `${PREFIX}-limit`;
    const key = await addParticipant(request, id, "上限確認");
    try {
      const rpc = async (name: string, args: unknown) => (await request.post("/rpc", { data: { name, args } })).json();
      // ポータルの公開に依存しないよう、受付QRでログインして挨拶が出るところまでで足りる
      const d = await newDevice(browser, { mobile: true });
      await d.page.goto(`/#/login?id=${encodeURIComponent(id)}&key=${encodeURIComponent(key)}`);
      await expect(d.page.getByTestId("home-greeting")).toBeVisible();
      for (let i = 0; i < 11; i++) {
        const res = await rpc("accounts_loginWithKey", { id, key });
        expect(res.status).toBe("success");
      }
      await d.page.reload();
      await expect(d.page).toHaveURL(/#\/login/);
      await expect(d.page.getByTestId("connecting-view")).toHaveCount(0);
      expect(await d.page.evaluate((k) => sessionStorage.getItem(k), TOKEN_KEY)).toBeNull();
      await d.context.close();
    } finally {
      await removeParticipant(request, id).catch(() => undefined);
    }
  });

  test("管理用のRPCは、無効なトークン・トークン無し・期限切れ相当のトークンでは拒否される", async ({ request }) => {
    const call = async (auth: unknown) => {
      const args = auth === undefined ? {} : { __octopusAuth: auth };
      const res = await request.post("/rpc", { data: { name: "accounts_listAccounts", args } });
      return res.json();
    };
    for (const auth of [undefined, "", "invalid-token-0000", "expired-like-token-9999"]) {
      const json = await call(auth);
      expect(json.status).not.toBe("success");
      expect(JSON.stringify(json)).not.toContain(ADMIN_ID);
    }
  });

  test("通信できない間の再試行は10秒間隔までのバックオフで、1タブ1分あたり少ない", async ({ browser }) => {
    test.skip(isGas, "Cloudflare 専用(GAS 版は /rpc を使わず google.script.run で通信するため、/rpc の遮断では通信エラーを再現できない)");
    test.setTimeout(90_000);
    const d = await newDevice(browser, { signedIn: true });
    await d.page.goto("/#/sessions");
    await expect(d.page.getByRole("heading", { name: "セッション" })).toBeVisible();
    // 時間は偽の時計で進める(実時間で40秒待って間隔を測ると、CI の負荷で試行の回数がぶれる)。
    // 通信の試行ごとに、ページの中の時刻(偽の時計)を記録する。時計は、通信が1つも進行中でないときだけ少しずつ進める
    // (通信の失敗の処理が遅れても、次の再試行の予定の時刻が、その分ずれない)。
    await d.page.clock.install({ time: 0 });
    await d.page.clock.pauseAt(1_000); // 時計を止める(実時間では進まない)。以降は runFor だけで進む
    await d.page.addInitScript(() => {
      const w = window as unknown as { __rpcTimes: number[]; __rpcInflight: number };
      w.__rpcTimes = [];
      w.__rpcInflight = 0;
      const original = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
        if (!url.includes("/rpc")) return original(input, init);
        w.__rpcTimes.push(Date.now());
        w.__rpcInflight++;
        return original(input, init).finally(() => {
          // 失敗の処理(再試行の予約)が終わってから、進行中でなくなったことにする
          queueMicrotask(() => void w.__rpcInflight--);
        });
      };
    });
    await d.context.route("**/rpc", (r) => r.abort("internetdisconnected"));
    await d.page.reload();
    await expect(d.page.getByTestId("connecting-view")).toBeVisible();
    const probe = () => d.page.evaluate(() => { const w = window as unknown as { __rpcTimes: number[]; __rpcInflight: number }; return { n: w.__rpcTimes.length, inflight: w.__rpcInflight }; });
    for (let guard = 0; guard < 400 && (await probe()).n < 8; guard++) {
      await expect.poll(async () => (await probe()).inflight, { message: "通信が1つも進行中でない" }).toBe(0);
      await d.page.clock.runFor(250);
    }
    const times = await d.page.evaluate(() => (window as unknown as { __rpcTimes: number[] }).__rpcTimes);
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    expect(gaps.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...gaps.slice(1))).toBeGreaterThanOrEqual(900);
    expect(gaps.at(-1)!).toBeGreaterThanOrEqual(9000);
    expect(Math.max(...gaps), "間隔の上限").toBeLessThanOrEqual(10_500);
    // 最初の試行から1分(偽の時計)の間の試行は少ない
    expect(times.filter((t) => t - times[0] <= 60_000).length).toBeLessThanOrEqual(12);
    await d.context.close();
  });
});

/** セッションを作り、参加者ポータルに公開する(参加者のスマホが自動で入る)。 */
async function openSession(adminPage: import("@playwright/test").Page, request: import("@playwright/test").APIRequestContext, label: string) {
  const created = await createSession(adminPage, label);
  sessionIds.push(created.id);
  await publishPortal(request, created.id);
  return created;
}

test.describe("ホスト・管理・参加者の通し", () => {
  test("作成 → ホスト起動 → 参加者ログイン → 遠隔で画面切り替え → 参加者の人数にも反映", async ({ browser, request }) => {
    const adminDev = await newDevice(browser, { signedIn: true });
    const { id } = await openSession(adminDev.page, request, "E2E会場");

    // 管理コンソール: ホスト未接続の警告
    await expect(adminDev.page.getByTestId("host-warning")).toBeVisible();
    await expect(adminDev.page.getByTestId("host-card")).toContainText("ホスト未接続");

    // ホスト(プロジェクター): 参加コードやQRは出さず、ログインの案内を出す
    const host = await newDevice(browser, { signedIn: true, projector: true });
    await host.page.goto(`/#/session/host/${id}`);
    await expect(host.page.locator(".host-view__title")).toContainText("E2E会場");
    await expect(host.page.getByTestId("host-guide")).toContainText("ログイン");
    await expect(host.page.locator("img.session-qr__image")).toHaveCount(0);

    // 参加者(スマホ・受付QRでログイン済み)
    const phone = await login(browser, 0);
    await expect(phone.page.getByTestId("home-greeting")).toContainText("参加者1");

    // 管理コンソールとホストに参加者が反映される(在席はまとめて配信される)
    await expect(adminDev.page.getByTestId("host-card")).toContainText("ホスト接続中");
    await expect(adminDev.page.getByTestId("host-card")).toContainText("参加者 1 人");
    await expect(adminDev.page.getByTestId("host-warning")).toBeHidden();
    await expect(host.page.getByTestId("host-count")).toContainText("1");

    // 遠隔操作: ホストの画面を切り替える
    await openAdvanced(adminDev.page);
    await adminDev.page.getByRole("button", { name: "ジャックポット: 結果" }).click();
    await expect.poll(() => route(host.page)).toBe("/execute/jackpot-result");
    // 投影する演出画面の隅には、接続状態を出さない
    await expect(host.page.getByTestId("result-screen")).toBeVisible();
    await expect(host.page.getByTestId("host-badge")).toHaveCount(0);
    // 管理コンソール: 表示中の画面と操作ログ、ホストの適用済み(未適用0件)
    await expect(adminDev.page.getByTestId("now")).toContainText("結果表示中");
    await expect(adminDev.page.getByTestId("log")).toContainText("session.navigate");
    await expect(adminDev.page.getByTestId("host-card")).not.toContainText("未適用のコマンド");

    // ロビーに戻す
    await adminDev.page.getByRole("button", { name: "ロビー" }).click();
    await expect.poll(() => route(host.page)).toBe(`/session/host/${id}`);

    await publishPortal(request, id, false);
    for (const d of [adminDev, host, phone]) await d.context.close();
  });

  test("ホストが無操作でも接続中のままで、画面を閉じると未接続になる", async ({ browser }) => {
    const adminDev = await newDevice(browser, { signedIn: true });
    const { id } = await createSession(adminDev.page, "死活会場");
    sessionIds.push(id);
    const host = await newDevice(browser, { signedIn: true, projector: true });
    await host.page.goto(`/#/session/host/${id}`);
    await expect(adminDev.page.getByTestId("host-card")).toContainText("ホスト接続中");

    // 状態が変わらないまま「途絶」の閾値(20秒)を十分に超えても、接続中のまま
    await adminDev.page.waitForTimeout(30_000);
    await expect(adminDev.page.getByTestId("host-card")).toContainText("ホスト接続中");
    await expect(adminDev.page.getByTestId("host-card")).not.toContainText("途絶");

    // ホスト画面を閉じると、切断が配信されて未接続になる。
    // GAS には切断の通知(WebSocket)が無く、ホストの応答が途絶えて20秒たつと「ホストの応答が○秒途絶えています」になる。
    await host.context.close();
    await expect(adminDev.page.getByTestId("host-card")).toContainText(isGas ? /ホストの応答が\d+秒途絶えています/ : "ホスト未接続", { timeout: isGas ? 60_000 : 15_000 });

    await adminDev.context.close();
  });

  test("ホストのリロードから自動復帰し、その後の遠隔操作も引き続き届く", async ({ browser }) => {
    const adminDev = await newDevice(browser, { signedIn: true });
    const { id } = await createSession(adminDev.page, "リロード会場");
    sessionIds.push(id);
    const host = await newDevice(browser, { signedIn: true, projector: true });
    await host.page.goto(`/#/session/host/${id}`);
    await expect(host.page.locator(".host-view__title")).toContainText("リロード会場");
    await expect(adminDev.page.getByTestId("host-card")).toContainText("ホスト接続中");

    // 演出画面に切り替えた状態でリロード
    await openAdvanced(adminDev.page);
    await adminDev.page.getByRole("button", { name: "ジャックポット: 結果" }).click();
    await expect.poll(() => route(host.page)).toBe("/execute/jackpot-result");
    await host.page.reload();
    await expect(host.page.getByTestId("result-screen")).toBeVisible();
    // ホスト端末が増えていない(同じ端末として復帰)= 引き継ぎ確認が出ていない
    await expect(host.page.getByText("主ホストが接続中です")).toBeHidden();

    await adminDev.page.getByRole("button", { name: "ロビー" }).click();
    await expect.poll(() => route(host.page)).toBe(`/session/host/${id}`);
    await expect(host.page.locator(".host-view__title")).toContainText("リロード会場");
    for (const d of [adminDev, host]) await d.context.close();
  });

  test("ジャックポットのエンディングが終わると、ホストは自動でロビーへ戻る", async ({ browser, request }) => {
    const adminDev = await newDevice(browser, { signedIn: true });
    const { id } = await openSession(adminDev.page, request, "自動復帰会場");
    const host = await newDevice(browser, { signedIn: true, projector: true });
    await host.page.goto(`/#/session/host/${id}`);
    await expect(host.page.locator(".host-view__title")).toContainText("自動復帰会場");

    // イベントを開催しておく(エンディングが終わってロビーへ戻ると、自動で終了する)
    await openAdvanced(adminDev.page);
    await adminDev.page.getByTestId("event-title").fill("自動終了イベント");
    await adminDev.page.getByRole("button", { name: "イベントを開始" }).click();
    await expect(adminDev.page.getByTestId("event-state")).toContainText("自動終了イベント");

    // エンディングを映す(画面設定が空のe2e環境では、すぐに最後まで流れ終わる)。管理端末は何も押さない。
    await adminDev.page.getByRole("button", { name: "ジャックポット: エンディング" }).click();
    await expect.poll(() => route(host.page), { timeout: 30_000 }).toBe(`/session/host/${id}`);
    await expect(host.page.locator(".host-view__title")).toContainText("自動復帰会場");
    await expect(host.page.locator(".connection-banner")).toHaveText("接続中");
    // ロビーへ戻ったので、イベントは自動で終了している
    await expect(adminDev.page.getByTestId("event-state")).toContainText("イベントは開催していません");

    await publishPortal(request, id, false);
    for (const d of [adminDev, host]) await d.context.close();
  });

  test("参加者の誤リロードで自動復帰する(ログインは保たれ、人数も増えない)", async ({ browser, request }) => {
    const adminDev = await newDevice(browser, { signedIn: true });
    const { id } = await openSession(adminDev.page, request, "復帰会場");
    const host = await newDevice(browser, { signedIn: true, projector: true });
    await host.page.goto(`/#/session/host/${id}`);
    await expect(host.page.locator(".host-view__title")).toBeVisible();

    const phone = await login(browser, 0);
    await expect(host.page.getByTestId("host-count")).toContainText("1");

    // 誤リロード 3 回。ログインし直さずに戻り、参加者数も増えない(同じ端末として復帰)
    for (let i = 0; i < 3; i++) {
      await phone.page.reload();
      await expect(phone.page.getByTestId("home-greeting")).toBeVisible();
      await expect(phone.page.getByTestId("portal-conn")).toContainText("接続中");
    }
    await expect(adminDev.page.getByTestId("host-card")).toContainText("参加者 1 人");

    await publishPortal(request, id, false);
    for (const d of [adminDev, host, phone]) await d.context.close();
  });

  test("参加者を5人入れても、人数が正しく反映される", async ({ browser, request }) => {
    const adminDev = await newDevice(browser, { signedIn: true });
    const { id } = await openSession(adminDev.page, request, "多人数会場");
    const phones = await Promise.all(ids.map((_, i) => login(browser, i)));
    await expect(adminDev.page.getByTestId("host-card")).toContainText("参加者 5 人");
    // 1人がログアウト(退出)すると減る。GAS には切断の通知が無く、応答が途絶えて CLIENT_ALIVE_MS(60秒)たつと減る。
    await phones[0].page.getByRole("link", { name: "マイページ" }).click();
    await phones[0].page.getByTestId("me-signout").click();
    await expect(adminDev.page.getByTestId("host-card")).toContainText("参加者 4 人", { timeout: isGas ? 90_000 : 15_000 });

    await publishPortal(request, id, false);
    for (const d of [adminDev, ...phones]) await d.context.close();
  });
});

test.describe("ホストの引き継ぎと終了", () => {
  test("別の端末がホストを引き継ぐと、旧ホストは操作を受け付けず、新ホストだけが動く", async ({ browser }) => {
    const adminDev = await newDevice(browser, { signedIn: true });
    const { id } = await createSession(adminDev.page, "引き継ぎ会場");
    sessionIds.push(id);

    const host1 = await newDevice(browser, { signedIn: true, projector: true });
    await host1.page.goto(`/#/session/host/${id}`);
    await expect(host1.page.locator(".host-view__title")).toBeVisible();

    const host2 = await newDevice(browser, { signedIn: true, projector: true });
    await host2.page.goto(`/#/session/host/${id}`);
    await expect(host2.page.getByText("主ホストが接続中です")).toBeVisible();
    await host2.page.getByRole("button", { name: "主ホストを引き継ぐ" }).click();
    await expect(host2.page.locator(".host-view__title")).toContainText("引き継ぎ会場");

    // 旧ホストには引き継がれた旨が出る
    await expect(host1.page.getByTestId("replaced")).toBeVisible();

    // 以後の遠隔操作は新ホストだけに届く
    await openAdvanced(adminDev.page);
    await adminDev.page.getByRole("button", { name: "ジャックポット: 説明" }).click();
    await expect.poll(() => route(host2.page)).toBe("/execute/jackpot-description");
    expect(await route(host1.page)).toBe(`/session/host/${id}`);

    // 旧ホストは「ホストに戻す」で引き継ぎ返せる
    await host1.page.getByRole("button", { name: "この端末をホストに戻す" }).click();
    await expect(host1.page.locator(".host-view__title")).toBeVisible();
    // 引き継がれた側が演出画面にいる間は何も出さない。以後の操作が戻した側にだけ届くことで確かめる
    await adminDev.page.getByRole("button", { name: "ジャックポット: 結果" }).click();
    await expect.poll(() => route(host1.page)).toBe("/execute/jackpot-result");
    expect(await route(host2.page)).toBe("/execute/jackpot-description");
    await expect(host2.page.getByTestId("host-badge")).toHaveCount(0);
    for (const d of [adminDev, host1, host2]) await d.context.close();
  });

  test("セッションを終了すると、ホスト・管理・参加者の全端末に終了が伝わる", async ({ browser, request }) => {
    const adminDev = await newDevice(browser, { signedIn: true });
    const { id, name } = await openSession(adminDev.page, request, "終了会場");
    const host = await newDevice(browser, { signedIn: true, projector: true });
    await host.page.goto(`/#/session/host/${id}`);
    const phone = await login(browser, 0);

    // 一覧の画面から終了(確認ダイアログあり)
    const lister = await newDevice(browser, { signedIn: true });
    await lister.page.goto("/#/sessions");
    const row = lister.page.locator("tbody tr", { hasText: name });
    await row.getByRole("button", { name: "終了" }).click();
    await lister.page.getByRole("button", { name: "終了する" }).click();
    await expect(row).toContainText("終了");

    // 参加者は、公開中のセッションがなくなるので「イベント待ち」に戻る
    await expect(phone.page.getByTestId("portal-conn")).toContainText("イベント待ち");
    await expect(adminDev.page.getByText("このセッションは終了しました")).toBeVisible();
    // ホストの画面: ロビーの接続表示が終了を示す
    await expect(host.page.locator(".connection-banner")).toHaveText("セッションは終了しました");
    for (const d of [adminDev, host, phone, lister]) await d.context.close();
  });
});

test.describe("異常系・環境差", () => {
  test("存在しないセッションの管理コンソール・ホスト画面はエラーを表示する", async ({ browser }) => {
    const d = await newDevice(browser, { signedIn: true });
    await d.page.goto("/#/session/console/no-such-session");
    await expect(d.page.getByRole("alert")).toContainText("セッションが見つかりません");
    await d.page.goto("/#/session/host/no-such-session");
    await expect(d.page.getByRole("alert")).toContainText("セッションが見つかりません");
    await expect(d.page.getByRole("button", { name: "もう一度接続する" })).toBeVisible();
    await d.context.close();
  });

  test("WebSocket が使えない回線でも、ポーリングに切り替わって参加・反映できる", async ({ browser, request }) => {
    test.skip(isGas, "Cloudflare 専用(GAS には WebSocket が無く、常にポーリングで動く。ほかのテストがその経路を通る)");
    const adminDev = await newDevice(browser, { signedIn: true });
    const { id } = await openSession(adminDev.page, request, "WS不可会場");
    const host = await newDevice(browser, { signedIn: true, projector: true });
    await host.page.goto(`/#/session/host/${id}`);
    await expect(host.page.locator(".host-view__title")).toBeVisible();

    const phone = await newDevice(browser, { mobile: true });
    await phone.context.route("**/ws/**", (r) => r.abort()); // 社内ネットワーク等で WebSocket が遮断されている想定
    await phone.page.goto(`/#/login?id=${ids[0]}&key=${encodeURIComponent(keys.get(ids[0])!)}`);
    await expect(phone.page.getByTestId("home-greeting")).toBeVisible();
    // ポーリングへ切り替わった後も、人数が反映される
    await expect(adminDev.page.getByTestId("host-card")).toContainText("参加者 1 人", { timeout: 40_000 });
    await expect(phone.page.getByTestId("portal-conn")).toContainText("接続中", { timeout: 40_000 });

    await publishPortal(request, id, false);
    for (const d of [adminDev, host, phone]) await d.context.close();
  });

  test("スマホの画面幅で横スクロールが出ない(ログイン前・ログイン後)", async ({ browser }) => {
    const phone = await newDevice(browser, { mobile: true });
    await phone.page.goto("/#/login");
    await expect(phone.page.locator('input[type="password"]')).toBeVisible();
    await expectNoHorizontalOverflow(phone.page, "ログイン前");
    await phone.context.close();

    // ログイン後(ホーム)も同じ。同じページでハッシュだけ変えると読み込み直されないので、別の端末で開く
    const loggedIn = await newDevice(browser, { mobile: true });
    await loggedIn.page.goto(`/#/login?id=${ids[0]}&key=${encodeURIComponent(keys.get(ids[0])!)}`);
    await expect(loggedIn.page.getByTestId("home-greeting")).toBeVisible();
    await expectNoHorizontalOverflow(loggedIn.page, "ログイン後");
    await loggedIn.context.close();
  });

  test("ブラウザがオフラインになっても落ちず、復帰すると自動で再接続する", async ({ browser, request }) => {
    const adminDev = await newDevice(browser, { signedIn: true });
    const { id } = await openSession(adminDev.page, request, "オフライン会場");
    const phone = await login(browser, 0);

    await phone.context.setOffline(true);
    // 切断を検知して「再接続中」と表示する(画面は壊れず、ホームは表示されたまま)
    await expect(phone.page.getByTestId("portal-conn")).toContainText("再接続中", { timeout: 90_000 });
    await expect(phone.page.getByTestId("home-greeting")).toBeVisible();
    await phone.context.setOffline(false);
    await expect(phone.page.getByTestId("portal-conn")).toContainText("接続中", { timeout: 90_000 });
    await expect(phone.page.getByTestId("home-greeting")).toBeVisible();

    await publishPortal(request, id, false);
    await adminDev.context.close();
    await phone.context.close();
  });
});
