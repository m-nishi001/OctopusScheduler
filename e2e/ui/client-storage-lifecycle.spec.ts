import { ADMIN_ID, ADMIN_PASSWORD, adminRpc, expect, markFirstPulled, newDevice, seedStore, readDeviceState, readStoreValue, test } from "./fixtures";
import type { Device } from "./fixtures";
import type { APIRequestContext, Browser, Page } from "@playwright/test";

/**
 * 端末のデータ(IndexedDB・sessionStorage)の後始末。正はサーバーで、端末は消えてもよいものとして扱う。
 * - サーバーの環境(instanceId)が変わったら、端末の古いデータを消す。古いデータはサーバーへ送らない。
 * - 消したあと、最初の同期が成功するまでは、サーバー側を正とする。
 * - ログアウトでは sessionStorage を空にし、IndexedDB は残す。
 * 待つのはすべて、サーバーの記録か端末の記録の状態(固定の時間は待たない)。
 */

const stamp = () => Math.random().toString(36).slice(2, 8);

const quizData = (title: string) => ({
  quizzes: [{ id: `lifecycle-${title}`, title, question: "?", options: [{ no: 1, text: "A", color: "#ef4444", image: null }], correctNo: 1, timeLimit: 30, bgm: null }],
  media: {},
});

const readServerQuizzes = async (request: APIRequestContext) => (await adminRpc<{ json: string | null }>(request, "quizGame_getRecord", {})).json;

/** サーバーのクイズの一覧を入れ替える。更新日時は過去にして、「端末のほうが新しい」状況を作れるようにする。 */
async function seedServerQuizzes(request: APIRequestContext, title: string): Promise<string> {
  const json = JSON.stringify({ updatedAt: Date.now() - 60_000, data: quizData(title) });
  await adminRpc(request, "quizGame_saveRecord", { json });
  return json;
}

type LocalRecord = { data: { quizzes: Array<{ title: string }> }; updatedAt: number };
const localQuizTitles = async (page: Page) =>
  (await readStoreValue<LocalRecord>(page, "quiz-game", "QuizData", "record"))?.data.quizzes.map((q) => q.title) ?? null;

/** 端末に、サーバーより新しいクイズの一覧を直接入れる(アプリの印は変えない)。 */
const putLocalQuizzes = (page: Page, title: string) =>
  seedStore(page, "quiz-game", "QuizData", [{ id: "record", value: { data: quizData(title), updatedAt: Date.now() + 60_000 } }]);

/** 端末の記録を、別の環境のものに書き換える(サーバーを作り直したのと同じ状況)。 */
async function pretendOldEnvironment(page: Page): Promise<void> {
  const state = await readDeviceState(page);
  await seedStore(page, "octopus-app-meta", "meta", [{ id: "state", value: { ...state, instanceId: "previous-environment" } }]);
}

/** 画面から管理者としてログインする(テストごとに別のトークンになるので、ログアウトしても他のテストに響かない)。 */
async function submitLogin(page: Page): Promise<void> {
  await page.locator('input[autocomplete="username"]').fill(ADMIN_ID);
  await page.locator('input[type="password"]').fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).not.toHaveURL(/#\/login/);
}

async function loggedInDevice(browser: Browser): Promise<Device> {
  const d = await newDevice(browser);
  await d.page.goto("/#/login");
  await submitLogin(d.page);
  return d;
}

const goHash = (page: Page, path: string) => page.evaluate((p) => void (location.hash = `#${p}`), path);

async function signOutFromHome(page: Page): Promise<void> {
  await goHash(page, "/home");
  await page.getByRole("button", { name: "ログアウト" }).click();
  await expect(page).toHaveURL(/#\/login/);
}

test.describe.configure({ mode: "serial" });

let originalQuizRecord: string | null = null;
test.beforeAll(async ({ request }) => {
  originalQuizRecord = await readServerQuizzes(request);
});
test.afterAll(async ({ request }) => {
  await adminRpc(request, "quizGame_saveRecord", { json: originalQuizRecord ?? JSON.stringify({ updatedAt: Date.now(), data: { quizzes: [], media: {} } }) });
});

test("環境が変わった端末は、同じタブ・別タブが DB を開いたままでも古いデータを消し、サーバーを上書きしない", async ({ browser, request }) => {
  const title = `サーバー-${stamp()}`;
  const serverJson = await seedServerQuizzes(request, title);
  const d = await loggedInDevice(browser);
  try {
    // このタブと別タブで、アプリにデータベースを開かせる(クイズの準備画面が同期する)
    await goHash(d.page, "/quiz-admin");
    await expect.poll(() => localQuizTitles(d.page)).toEqual([title]);
    const [other] = await Promise.all([d.page.waitForEvent("popup"), d.page.evaluate(() => void window.open("#/quiz-admin", "_blank"))]);
    await expect(other.getByText(title).first()).toBeVisible();
    await signOutFromHome(d.page);

    // 古い環境のデータ(サーバーより新しい)と、古いファイルが残っている端末
    await putLocalQuizzes(d.page, "古い環境のクイズ");
    await seedStore(d.page, "octopus-scheduler-asset-blobs", "Blobs", [{ id: "stale-file", value: "old" }]);
    await pretendOldEnvironment(d.page);
    const before = (await readDeviceState(d.page))!;

    // 再読み込みせずに、同じタブでログインし直す(localforage の接続は開いたまま)
    await submitLogin(d.page);
    const after = (await readDeviceState(d.page))!;
    expect(after.instanceId).not.toBe("previous-environment");
    expect(after.wiping).toBe(false);
    expect(after.epoch).not.toBe(before.epoch);
    expect(await readStoreValue(d.page, "quiz-game", "QuizData", "record")).toBeNull();
    expect(await readStoreValue(d.page, "octopus-scheduler-asset-blobs", "Blobs", "stale-file")).toBeNull();

    // 消したあとも、開いていた接続のまま読み書きできて、サーバーの一覧を取り込む
    await goHash(d.page, "/quiz-admin");
    await expect(d.page.getByText(title).first()).toBeVisible();
    await expect.poll(() => localQuizTitles(d.page)).toEqual([title]);
    expect(await readServerQuizzes(request)).toBe(serverJson);
    // IndexedDB 以外(localStorage)へ切り替わっていない
    expect(await d.page.evaluate(() => localStorage.length)).toBe(0);
  } finally {
    await d.context.close();
  }
});

test("消した直後に端末で作ったクイズは、最初の取り込みが終わるまでサーバーを上書きしない(再読み込みしても)。取り込んだあとの編集は送られる", async ({ browser, request }) => {
  const title = `サーバー-${stamp()}`;
  const serverJson = await seedServerQuizzes(request, title);
  // 新しい端末(未記録)。ホーム画面ではクイズを同期しないので、取り込み前のまま
  const d = await loggedInDevice(browser);
  try {
    await expect(d.page).toHaveURL(/#\/home/);
    await putLocalQuizzes(d.page, "取り込み前の編集");
    // 印は再読み込みをまたいで残る。再読み込みの確認(同じ環境)では消し直さない
    const epoch = (await readDeviceState(d.page))!.epoch;
    await d.page.reload();
    await expect(d.page.getByTestId("home-run")).toBeVisible();
    expect((await readDeviceState(d.page))!.epoch).toBe(epoch);
    expect(await localQuizTitles(d.page)).toEqual(["取り込み前の編集"]);

    await goHash(d.page, "/quiz-admin");
    await expect.poll(() => localQuizTitles(d.page)).toEqual([title]);
    await expect.poll(() => readStoreValue(d.page, "octopus-app-meta", "meta", "synced:quizzes")).toBe(epoch);
    expect(await readServerQuizzes(request)).toBe(serverJson);

    // 取り込んだあとは、更新日時の新しいほうが勝つ(端末の編集が送られる)
    await putLocalQuizzes(d.page, "取り込み後の編集");
    await d.page.reload();
    await expect.poll(async () => (await readServerQuizzes(request))?.includes("取り込み後の編集") ?? false).toBe(true);
  } finally {
    await d.context.close();
  }
});

test("ログアウトは sessionStorage を空にして IndexedDB を残し、同じトークンの別タブもログイン画面へ移る。同じ環境への再ログインでは消さない", async ({ browser }) => {
  const d = await loggedInDevice(browser);
  try {
    await markFirstPulled(d.page);
    await seedStore(d.page, "octopus-cache", "resources", [{ id: "keep-me", value: "kept" }]);
    const state = await readDeviceState(d.page);
    await d.page.evaluate(() => sessionStorage.setItem("octopus.session.client", "dummy"));
    const [other] = await Promise.all([d.page.waitForEvent("popup"), d.page.evaluate(() => void window.open("#/sessions", "_blank"))]);
    await expect(other.getByRole("heading", { name: "セッション" })).toBeVisible();

    await signOutFromHome(d.page);
    expect(await d.page.evaluate(() => sessionStorage.length)).toBe(0);
    await expect(other).toHaveURL(/#\/login/);
    await expect.poll(() => other.evaluate(() => sessionStorage.length)).toBe(0);
    expect(await readStoreValue(d.page, "octopus-cache", "resources", "keep-me")).toBe("kept");

    await submitLogin(d.page);
    expect(await readDeviceState(d.page)).toEqual(state);
    expect(await readStoreValue(d.page, "octopus-cache", "resources", "keep-me")).toBe("kept");
  } finally {
    await d.context.close();
  }
});

test("ログイン画面の「キャッシュを削除」は、確認してから端末のデータを消す", async ({ browser }) => {
  const d = await loggedInDevice(browser);
  try {
    await signOutFromHome(d.page);
    await seedStore(d.page, "octopus-cache", "resources", [{ id: "remove-me", value: "x" }]);
    await d.page.evaluate(() => {
      localStorage.setItem("octopus-session-token", "legacy");
      sessionStorage.setItem("octopus.session.client", "dummy");
    });
    await expect(d.page.getByTestId("storage-usage")).toContainText("MB");

    await d.page.getByTestId("clear-cache").click();
    await expect(d.page.getByText("未アップロードのデータは破棄されます。続けますか?")).toBeVisible();
    await d.page.getByRole("button", { name: "キャンセル" }).click();
    expect(await readStoreValue(d.page, "octopus-cache", "resources", "remove-me")).toBe("x");

    await d.page.getByTestId("clear-cache").click();
    await d.page.getByRole("button", { name: "削除", exact: true }).click();
    await expect(d.page.getByTestId("clear-cache-message")).toHaveText("キャッシュを削除しました。");
    expect(await readStoreValue(d.page, "octopus-cache", "resources", "remove-me")).toBeNull();
    expect(await d.page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0]);
    expect(await readDeviceState(d.page)).toMatchObject({ instanceId: null, wiping: false });
  } finally {
    await d.context.close();
  }
});
