import { expect, newDevice, readServerQuizRecord, sampleQuiz, saveServerQuizRecord, seedQuizzes, test } from "./fixtures";
import type { Device } from "./fixtures";
import type { APIRequestContext, Page, Route } from "@playwright/test";

/**
 * クイズの保存はサーバーが正。画面はサーバーの応答まで待ち、他の人が同じクイズを変えていたら上書きせずに知らせる。
 * 待つのはすべて、要求の保留・解放と、画面とサーバーの状態(固定の時間は待たない)。
 */

let original: unknown;
test.beforeAll(async ({ request }) => {
  original = (await readServerQuizRecord(request)).data;
});
test.afterAll(async ({ request }) => {
  const quizzes = original as { media?: Record<string, unknown> };
  await saveServerQuizRecord(request, Object.keys(quizzes.media ?? {}).length ? { quizzes: [], media: {} } : quizzes);
});

const quiz = (id: string, title: string) => ({ ...sampleQuiz(id), title });
const serverTitles = async (request: APIRequestContext) =>
  (await readServerQuizRecord<{ quizzes: Array<{ title: string }> }>(request)).data.quizzes.map((q) => q.title);

async function openList(device: Device, ...titles: string[]): Promise<void> {
  await device.page.goto("/#/quiz-admin/quizzes");
  for (const title of titles) await expect(row(device.page, title)).toBeVisible();
}
const row = (page: Page, title: string) => page.getByRole("row").filter({ has: page.getByText(title, { exact: true }) });
const editDialog = (page: Page) => page.getByRole("dialog", { name: "クイズ編集" });
const titleInput = (page: Page) => editDialog(page).locator("input[type=text]").first();
async function openEditor(page: Page, title: string): Promise<void> {
  await row(page, title).getByRole("button", { name: "編集" }).click();
  await expect(titleInput(page)).toHaveValue(title);
}
const pressSave = (page: Page) => editDialog(page).getByRole("button", { name: "保存", exact: true }).click();
const isSave = (route: Route) => (route.request().postData() ?? "").includes("quizGame_saveRecord");

test("保存はサーバーの応答まで画面を覆ってダイアログを残し、応答のあと閉じる。直後に再読み込みしても残る", async ({ browser, request }) => {
  const d = await newDevice(browser, { signedIn: true });
  try {
    await seedQuizzes(d.page, [quiz("save-a", "保存前")]);
    await openList(d, "保存前");
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let held = false;
    await d.page.route("**/rpc", async (route) => {
      if (isSave(route)) {
        held = true;
        await released;
      }
      await route.continue();
    });
    await openEditor(d.page, "保存前");
    await titleInput(d.page).fill("保存後");
    await pressSave(d.page);
    await expect.poll(() => held).toBe(true);
    await expect(d.page.getByText("サーバーに保存しています")).toBeVisible();
    await expect(editDialog(d.page)).toBeVisible();
    expect(await serverTitles(request)).toEqual(["保存前"]);
    release();
    await expect(editDialog(d.page)).toBeHidden();
    // 閉じた時点でサーバーに届いている
    expect(await serverTitles(request)).toEqual(["保存後"]);
    await d.page.reload();
    await expect(row(d.page, "保存後")).toBeVisible();
  } finally {
    await d.context.close();
  }
});

test("2台が別のクイズを編集すると両方残る。同じクイズの2台目は「他の人が更新しました」で上書きせず、最新を読み込める", async ({ browser, request }) => {
  const a = await newDevice(browser, { signedIn: true });
  const b = await newDevice(browser, { signedIn: true });
  try {
    await seedQuizzes(a.page, [quiz("two-a", "一番"), quiz("two-b", "二番")]);
    await openList(a, "一番", "二番");
    await openList(b, "一番", "二番");

    // 別のクイズ: b は a の変更を知らない控えのまま保存する
    await openEditor(a.page, "一番");
    await openEditor(b.page, "二番");
    await titleInput(a.page).fill("一番(a)");
    await titleInput(b.page).fill("二番(b)");
    await pressSave(a.page);
    await expect(editDialog(a.page)).toBeHidden();
    await pressSave(b.page);
    await expect(editDialog(b.page)).toBeHidden();
    expect(await serverTitles(request)).toEqual(["一番(a)", "二番(b)"]);
    await expect(row(b.page, "一番(a)")).toBeVisible();

    // 同じクイズ
    await a.page.reload();
    await openList(a, "一番(a)", "二番(b)");
    await openEditor(a.page, "一番(a)");
    await openEditor(b.page, "一番(a)");
    await titleInput(a.page).fill("先の保存");
    await titleInput(b.page).fill("後の保存");
    await pressSave(a.page);
    await expect(editDialog(a.page)).toBeHidden();
    await pressSave(b.page);
    const notice = b.page.getByTestId("quiz-save-error");
    await expect(notice).toContainText("他の人が更新しました。上書きはしていません");
    await expect(notice).toBeInViewport(); // 長いダイアログでも、保存を押した場所から見える
    await expect(titleInput(b.page)).toHaveValue("後の保存");
    expect(await serverTitles(request)).toEqual(["先の保存", "二番(b)"]);

    await notice.getByRole("button", { name: "最新を読み込む" }).click();
    await expect(b.page.getByText("入力は破棄されます。続けますか?")).toBeVisible();
    await b.page.getByRole("button", { name: "破棄して読み込む" }).click();
    await expect(titleInput(b.page)).toHaveValue("先の保存");
    await titleInput(b.page).fill("読み込んでから保存");
    await pressSave(b.page);
    await expect(editDialog(b.page)).toBeHidden();
    expect(await serverTitles(request)).toEqual(["読み込んでから保存", "二番(b)"]);
  } finally {
    await a.context.close();
    await b.context.close();
  }
});

test("保存に失敗したら入力を残して理由を出し、もう一度保存すると届く", async ({ browser, request }) => {
  const d = await newDevice(browser, { signedIn: true });
  try {
    await seedQuizzes(d.page, [quiz("fail-a", "失敗前")]);
    await openList(d, "失敗前");
    const failing = async (route: Route) => (isSave(route) ? route.abort() : route.continue());
    await d.page.route("**/rpc", failing);
    await openEditor(d.page, "失敗前");
    await titleInput(d.page).fill("入力した題");
    await pressSave(d.page);
    await expect(d.page.getByTestId("quiz-save-error")).toContainText("保存できませんでした。通信を確認して、もう一度保存してください", { timeout: 30_000 });
    await expect(titleInput(d.page)).toHaveValue("入力した題");
    expect(await serverTitles(request)).toEqual(["失敗前"]);
    await d.page.unroute("**/rpc", failing);
    await pressSave(d.page);
    await expect(editDialog(d.page)).toBeHidden();
    expect(await serverTitles(request)).toEqual(["入力した題"]);
  } finally {
    await d.context.close();
  }
});
