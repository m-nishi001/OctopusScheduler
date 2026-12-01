import { ADMIN_ID, ADMIN_PASSWORD, adminRpc, expect, markFirstPulled, newDevice, readDeviceState, readServerQuizRecord, readStoreValue, saveServerQuizRecord, seedStore, test } from "./fixtures";
import type { Device } from "./fixtures";
import type { APIRequestContext, Browser, Page } from "@playwright/test";

/**
 * 端末のデータ(IndexedDB・sessionStorage)の後始末。正はサーバーで、端末は消えてもよいものとして扱う。
 * - サーバーの環境(instanceId)が変わったら、端末の古いデータを消す。古いデータはサーバーへ送らない。
 * - クイズはサーバーが正で、端末は控え。控えがサーバーへ送られることはない(ほかの種類は、最初の同期が成功するまでサーバー側を正とする。単体テストで確かめる)。
 * - ログアウトでは sessionStorage を空にし、IndexedDB は残す。
 * 待つのはすべて、サーバーの記録か端末の記録の状態(固定の時間は待たない)。
 */

const stamp = () => Math.random().toString(36).slice(2, 8);

const quizData = (title: string) => ({
  quizzes: [{ id: `lifecycle-${title}`, title, question: "?", options: [{ no: 1, text: "A", color: "#ef4444", image: null }], correctNo: 1, timeLimit: 30, bgm: null }],
  media: {},
});

const readServerQuizzes = async (request: APIRequestContext) => (await adminRpc<{ json: string | null }>(request, "quizGame_getRecord", {})).json;

/** サーバーのクイズの一覧を入れ替え、保存されたテキストを返す。 */
async function seedServerQuizzes(request: APIRequestContext, title: string): Promise<string> {
  await saveServerQuizRecord(request, quizData(title));
  return (await readServerQuizzes(request))!;
}

type LocalRecord = { version: number; data: { quizzes: Array<{ title: string }> } };
const localQuizTitles = async (page: Page) =>
  (await readStoreValue<LocalRecord>(page, "quiz-game", "QuizData", "record"))?.data.quizzes.map((q) => q.title) ?? null;

/** 端末の控えに、サーバーより大きい版のクイズの一覧を直接入れる(作り直す前の環境の控えと同じ状況)。 */
const putLocalQuizzes = (page: Page, title: string) =>
  seedStore(page, "quiz-game", "QuizData", [{ id: "record", value: { data: quizData(title), version: Number.MAX_SAFE_INTEGER } }]);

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

let originalQuizzes: unknown;
test.beforeAll(async ({ request }) => {
  originalQuizzes = (await readServerQuizRecord(request)).data;
});
test.afterAll(async ({ request }) => {
  // 素材は元に戻せない(外れたファイルは消える)ので、素材があった場合は空にする
  const quizzes = originalQuizzes as { media?: Record<string, unknown> };
  await saveServerQuizRecord(request, Object.keys(quizzes.media ?? {}).length ? { quizzes: [], media: {} } : quizzes);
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

    // 古い環境のデータ(版がサーバーより大きい控え)と、古いファイルが残っている端末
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

test("版の無い以前の形の控えは、日時が新しくても使わない。画面はサーバーの一覧になり、控えはサーバーへ送られない", async ({ browser, request }) => {
  const title = `サーバー-${stamp()}`;
  const serverJson = await seedServerQuizzes(request, title);
  const d = await loggedInDevice(browser);
  try {
    await expect(d.page).toHaveURL(/#\/home/);
    // 版の無い以前の形の控え(端末のほうが新しい日時)は使わず、サーバーの一覧を取り込む
    await seedStore(d.page, "quiz-game", "QuizData", [{ id: "record", value: { data: quizData("以前の形の控え"), updatedAt: Date.now() + 60_000 } }]);
    await goHash(d.page, "/quiz-admin");
    await expect(d.page.getByText(title).first()).toBeVisible();
    await expect.poll(() => localQuizTitles(d.page)).toEqual([title]);
    expect(await readServerQuizzes(request)).toBe(serverJson);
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
