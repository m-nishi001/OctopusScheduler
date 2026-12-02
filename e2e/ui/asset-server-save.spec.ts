import { adminRpc, expect, newDevice, test } from "./fixtures";
import type { APIRequestContext, Page, Route } from "@playwright/test";
import { PNG_1X1, removeServerAsset, uid } from "./helpers/media";

/**
 * 素材の保存はサーバーが正: 追加のダイアログは、サーバーの応答まで閉じない。閉じた時点で、タブを閉じても残る。
 * 失敗したら選んだファイルが残り、押し直しても二重にならない。別々の端末が足した素材は、どちらも残る。
 * 待つのはすべて、サーバーの記録か画面の状態(固定の時間は待たない)。
 */

type Entry = { id: string; name: string };
async function serverEntries(request: APIRequestContext): Promise<Entry[]> {
  const { json } = await adminRpc<{ json: string | null }>(request, "octopusScheduler_getAssetRecord", {});
  return json ? JSON.parse(json).data : [];
}
const serverCount = async (request: APIRequestContext, name: string) => (await serverEntries(request)).filter((e) => e.name === name).length;

const pngFile = (name: string) => ({ name, mimeType: "image/png", buffer: Buffer.concat([PNG_1X1, Buffer.from(name)]) });
const addDialog = (page: Page) => page.getByRole("dialog", { name: "アセットを追加" });
const row = (page: Page, name: string) => page.getByRole("row").filter({ hasText: name });
const isSave = (route: Route) => (route.request().postData() ?? "").includes("octopusScheduler_saveAssetRecord");

async function openAddDialog(page: Page, name: string): Promise<void> {
  await page.goto("/#/settings?tab=assets");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await addDialog(page).locator("input[type=file]").setInputFiles(pngFile(name));
}
const pressAdd = (page: Page) => addDialog(page).getByRole("button", { name: "追加", exact: true }).click();

const added: string[] = [];
test.afterAll(async ({ request }) => {
  for (const entry of await serverEntries(request)) if (added.includes(entry.name)) await removeServerAsset(request, entry.id);
});
const newName = (label: string) => {
  const name = `e2e-save-${label}-${uid()}.png`;
  added.push(name);
  return name;
};

test("追加はサーバーの応答まで画面を覆う。ダイアログが閉じた直後にタブを閉じても、サーバーに残る", async ({ browser, request }) => {
  const d = await newDevice(browser, { signedIn: true });
  const name = newName("close");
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
  await openAddDialog(d.page, name);
  await pressAdd(d.page);
  await expect.poll(() => held).toBe(true);
  await expect(d.page.getByText("サーバーに保存しています")).toBeVisible();
  await expect(addDialog(d.page)).toBeVisible();
  expect(await serverCount(request, name)).toBe(0);
  release();
  await expect(addDialog(d.page)).toBeHidden();
  await d.context.close();
  expect(await serverCount(request, name)).toBe(1);
});

test("保存に失敗したら、選んだファイルと理由が残り、押し直すと1件だけ保存される", async ({ browser, request }) => {
  const d = await newDevice(browser, { signedIn: true });
  try {
    const name = newName("fail");
    const failing = async (route: Route) => (isSave(route) ? route.abort() : route.continue());
    await d.page.route("**/rpc", failing);
    await openAddDialog(d.page, name);
    await pressAdd(d.page);
    await expect(d.page.getByTestId("asset-add-error")).toContainText("保存できませんでした", { timeout: 60_000 });
    await expect(addDialog(d.page)).toContainText(name);
    expect(await serverCount(request, name)).toBe(0);
    await d.page.unroute("**/rpc", failing);
    await pressAdd(d.page);
    await expect(addDialog(d.page)).toBeHidden();
    await expect(row(d.page, name)).toHaveCount(1);
    expect(await serverCount(request, name)).toBe(1);
  } finally {
    await d.context.close();
  }
});

test("2台が別々の素材を足すと、どちらもサーバーに残り、あとから足した端末の一覧に両方出る", async ({ browser, request }) => {
  const a = await newDevice(browser, { signedIn: true });
  const b = await newDevice(browser, { signedIn: true });
  try {
    const first = newName("two-a");
    const second = newName("two-b");
    // 先に両方の端末で追加のダイアログを開いておく(b は a の追加を知らない)
    await openAddDialog(a.page, first);
    await openAddDialog(b.page, second);
    await pressAdd(a.page);
    await expect(addDialog(a.page)).toBeHidden();
    await pressAdd(b.page);
    await expect(addDialog(b.page)).toBeHidden();
    expect([await serverCount(request, first), await serverCount(request, second)]).toEqual([1, 1]);
    await expect(row(b.page, first)).toHaveCount(1);
    await expect(row(b.page, second)).toHaveCount(1);
  } finally {
    await a.context.close();
    await b.context.close();
  }
});
