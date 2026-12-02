import { adminRpc, createSession, expect, newDevice, route, test } from "./fixtures";
import type { Page } from "@playwright/test";
import { expectNoHorizontalOverflow, VIEWPORTS } from "./helpers/responsive";

/**
 * 管理端末の音量(全体・ミュート・種類ごと)が、ホスト(投影)の音の通り道にすぐ反映され、
 * ホストのリロード(ロビー・別の画面)と管理端末のリロードのあとも戻ることを確かめる。
 */
const sessionIds: string[] = [];
test.afterAll(async ({ request }) => {
  for (const sessionId of sessionIds) await adminRpc(request, "sessionHub_closeSession", { sessionId }).catch(() => undefined);
});

type Mix = Record<"master" | "venue" | "screen" | "effect" | "video", number>;

/** ホストの音の通り道の、いまの実際の音量(小数2桁)。 */
const mixOf = (page: Page) =>
  page.evaluate(() => {
    const mix = (window as unknown as { __sound?: { snapshot: () => { mix: Mix } } }).__sound?.snapshot().mix;
    return mix ? (Object.fromEntries(Object.entries(mix).map(([k, v]) => [k, Math.round(v * 100) / 100])) as Mix) : null;
  });

/** 自動再生の制限を解除する(音量のなめらかな変化は、音の時計が動いている間だけ進む)。 */
const unlock = (page: Page) => page.mouse.click(5, 300);

test("音量とミュートがホストにすぐ反映され、リロードしても戻る", async ({ browser }) => {
  test.setTimeout(180_000);
  const admin = await newDevice(browser, { signedIn: true });
  const { id: sessionId } = await createSession(admin.page, "音量");
  sessionIds.push(sessionId);
  const host = await newDevice(browser, { signedIn: true, projector: true });
  host.page.on("dialog", (d) => void d.dismiss());
  await host.page.goto(`/#/session/host/${sessionId}`);
  await expect(host.page.locator(".host-view__title")).toBeVisible();
  await unlock(host.page);

  await admin.page.getByTestId("volume-master").fill("40");
  await expect.poll(async () => (await mixOf(host.page))?.master).toBe(0.4);
  await admin.page.getByTestId("volume-mute").click();
  await expect.poll(async () => (await mixOf(host.page))?.master).toBe(0);
  await admin.page.getByTestId("volume-mute").click();
  await expect.poll(async () => (await mixOf(host.page))?.master).toBe(0.4);

  await admin.page.getByTestId("volume-detail").locator("summary").click();
  for (const [key, level] of [["venue", "70"], ["screen", "60"], ["effect", "50"], ["video", "30"]]) {
    await admin.page.getByTestId(`volume-${key}`).fill(level);
  }
  const expected: Mix = { master: 0.4, venue: 0.7, screen: 0.6, effect: 0.5, video: 0.3 };
  await expect.poll(() => mixOf(host.page)).toEqual(expected);

  await expectNoHorizontalOverflow(admin.page, "音量欄/desktop");
  await admin.page.setViewportSize(VIEWPORTS.phone);
  await expectNoHorizontalOverflow(admin.page, "音量欄/phone");

  // ホストのロビーを読み込み直す(入り直し)
  await host.page.reload();
  await expect(host.page.locator(".host-view__title")).toBeVisible();
  await unlock(host.page);
  await expect.poll(() => mixOf(host.page)).toEqual(expected);

  // ロビー以外の画面で読み込み直す(保存済みの入室情報からの復帰だけが働く)
  await admin.page.getByTestId("advanced").locator("summary").click();
  await admin.page.getByTestId("presets").getByRole("button", { name: "エントリー受付(バブル)" }).click();
  await expect.poll(() => route(host.page)).toBe("/event-entry");
  await host.page.reload();
  await expect.poll(() => route(host.page)).toBe("/event-entry");
  // この画面には音のロックを解除する操作が無い。止まっている間でも、音量は設定されている
  await expect.poll(() => mixOf(host.page)).toEqual(expected);

  // 管理端末を読み込み直しても、いまの値を表示する
  await admin.page.reload();
  await expect(admin.page.getByTestId("volume-master")).toHaveValue("40");
  await admin.page.getByTestId("volume-detail").locator("summary").click();
  await expect(admin.page.getByTestId("volume-video")).toHaveValue("30");

  // 復帰したあとも、変更が届く
  await admin.page.getByTestId("volume-master").fill("90");
  await expect.poll(async () => (await mixOf(host.page))?.master).toBe(0.9);
  for (const d of [admin, host]) await d.context.close();
});
