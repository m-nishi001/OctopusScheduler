import type { APIRequestContext, Browser, Page } from "@playwright/test";
import {
  adminRpc, createSession, expect, isGas, issueLoginKey, loginByQr, newDevice, nextButton, openAdvanced, openEventTab, publishPortal,
  putServerBlob, readServerJackpotRecord, readServerQuizRecord, route, sampleQuiz, saveServerJackpotRecord, saveServerQuizRecord, seedJackpot, seedQuizzes, test,
} from "./fixtures";
import { blobHash, PNG_1X1, seedServerAsset, uid } from "./helpers/media";

/**
 * ライブ反映(ホストを再起動せずに、サーバーのデータ更新が画面へ入る)の4シナリオ。
 * 管理 RPC `sessionHub_notifyDataUpdated({categories})` がホスト・副ホストへ `dataUpdated` を送り、ホストが取り込み直す。
 *   ① スライドショー再生中に素材を足す → 新しい並びで映る
 *   ② ジャックポット説明の 2 ページ目で画像を差し替える → 2 ページ目のまま画像だけ変わる
 *   ③ クイズの締切後に選択肢の画像を差し替える → 回答窓は再開せず、回答は残り、画像だけ変わる
 *   ④ 主ホストと副ホストが両方いる状態で、管理端末の［ホストを最新化］ → 両方が取り込み直す
 * 画像は PNG_1X1 の後ろに目印の文字列を付けた「中身が違う画像」で、画面の blob URL を読んで目印を調べる(sleep なし。expect.poll で待つ)。
 */
const EVIDENCE = "/workspace/output/v12/v12.3/evidence";
const sessionIds: string[] = [];
const memberIds: string[] = [];
test.skip(isGas, "Cloudflare で確かめる(GAS は push 手段が無い)");
test.use({ actionTimeout: 60_000 });

test.afterAll(async ({ request }) => {
  for (const sessionId of sessionIds) await adminRpc(request, "sessionHub_closeSession", { sessionId }).catch(() => undefined);
  for (const id of memberIds) await adminRpc(request, "accounts_deleteMember", { id }).catch(() => undefined);
});

const png = (tag: string) => Buffer.concat([PNG_1X1, Buffer.from(tag)]);
const notify = (request: APIRequestContext, sessionId: string, categories: string[]) => adminRpc(request, "sessionHub_notifyDataUpdated", { sessionId, categories });
const shot = (page: Page, name: string) => page.screenshot({ path: `${EVIDENCE}/${name}.png` });

/** 画面の画像要素の目印(画像の中身に付けた文字列)。画像が無い・まだ読めないときは null。 */
async function tagOf(page: Page, selector: string): Promise<string | null> {
  return page.evaluate(async (sel) => {
    const img = document.querySelector<HTMLImageElement>(sel);
    if (!img?.src) return null;
    const bytes = new Uint8Array(await (await fetch(img.src)).arrayBuffer());
    return /TAG[0-9a-z]+/.exec(Array.from(bytes.slice(-32), (b) => String.fromCharCode(b)).join(""))?.[0] ?? null;
  }, selector);
}

/** スライドショーが映した画像の目印を、映った順に集める(切り替えの瞬間を MutationObserver で取りこぼさない)。 */
async function recordSlides(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __slides: string[] };
    w.__slides = [];
    const collect = async () => {
      const img = document.querySelector<HTMLImageElement>(".slideshow-container img.slide");
      if (!img?.src) return;
      const bytes = new Uint8Array(await (await fetch(img.src)).arrayBuffer());
      const tag = /TAG[0-9a-z]+/.exec(Array.from(bytes.slice(-32), (b) => String.fromCharCode(b)).join(""))?.[0];
      if (tag) w.__slides.push(tag);
    };
    new MutationObserver(() => void collect()).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });
    void collect();
  });
}
const slidesSeen = (page: Page) => page.evaluate(() => (window as unknown as { __slides?: string[] }).__slides ?? []);

/** 管理端末・ホスト(・副ホスト)を用意し、スライドショーを始める。ホストが入室する前に、素材(2枚)をサーバーへ入れる。 */
async function slideshowScene(browser: Browser, request: APIRequestContext, label: string, withMirror: boolean) {
  const folder = `e2elive${uid()}`;
  const directoryId = `octopus-scheduler/assets/${folder}`;
  const tags = [1, 2, 3].map((n) => `TAG${folder.slice(-5)}s${n}`);
  const asset = (n: number) => ({ id: `e2e${folder}s${n}`, fileName: `s${n}.png`, mime: "image/png", body: png(tags[n - 1]), directoryId });
  await seedServerAsset(request, asset(1));
  await seedServerAsset(request, asset(2));

  const admin = await newDevice(browser, { signedIn: true });
  const { id: sessionId } = await createSession(admin.page, label);
  sessionIds.push(sessionId);
  const host = await newDevice(browser, { signedIn: true, projector: true });
  host.page.on("dialog", (d) => void d.dismiss());
  await host.page.goto(`/#/session/host/${sessionId}`);
  await expect(host.page.locator(".host-view__title")).toBeVisible();
  let mirror: Awaited<ReturnType<typeof newDevice>> | null = null;
  if (withMirror) {
    mirror = await newDevice(browser, { signedIn: true, projector: true });
    mirror.page.on("dialog", (d) => void d.dismiss());
    await mirror.page.goto("/#/sessions");
    await mirror.page.locator("tbody tr", { hasText: label }).first().getByRole("button", { name: "ホストとして開く", exact: true }).click();
    await expect(mirror.page.getByRole("dialog")).toContainText("主ホストが接続中です");
    await mirror.page.getByRole("button", { name: "副ホストとして参加する" }).click();
    await expect(mirror.page.getByTestId("host-mirror")).toBeVisible();
  }
  await admin.page.getByTestId("media-reload").click();
  await admin.page.getByTestId("media-tab-screen").click();
  await admin.page.getByTestId("media-folder-input").fill(folder);
  await admin.page.getByTestId("media-interval").fill("1");
  await recordSlides(host.page);
  await admin.page.getByTestId("media-slideshow-start").click();
  const watchers = [host.page, ...(mirror ? [mirror.page] : [])];
  for (const p of watchers) {
    await expect.poll(() => route(p)).toMatch(/^\/execute\/show-slideshow\//);
    await expect(p.locator(".slideshow-container img.slide")).toBeVisible({ timeout: 30_000 });
    await recordSlides(p);
  }
  return { admin, host, mirror, sessionId, folder, tags, asset };
}

test("① スライドショー再生中に素材を足して通知すると、ホストを再起動せずに新しい並びで映る", async ({ browser, request }) => {
  test.setTimeout(180_000);
  const { admin, host, sessionId, tags, asset } = await slideshowScene(browser, request, "ライブ反映1", false);
  await expect.poll(() => slidesSeen(host.page), { timeout: 30_000 }).toEqual(expect.arrayContaining([tags[0], tags[1]]));
  expect(await slidesSeen(host.page)).not.toContain(tags[2]); // 足す前は 3 枚目は映らない
  await shot(host.page, "1-before-slideshow");

  await seedServerAsset(request, asset(3));
  await notify(request, sessionId, ["assets"]);
  await expect.poll(() => slidesSeen(host.page), { timeout: 60_000, message: "足した素材が映る(ホスト再起動なし)" }).toContain(tags[2]);
  expect(await route(host.page)).toMatch(/^\/execute\/show-slideshow\//);
  await shot(host.page, "1-after-slideshow");
  for (const d of [admin, host]) await d.context.close();
});

test("② ジャックポット説明の 2 ページ目で画像を差し替えて通知すると、2 ページ目のまま画像だけ変わる", async ({ browser, request }) => {
  test.setTimeout(180_000);
  const tag = uid().replace(/[^a-z0-9]/g, "x");
  const before = `TAG${tag}old`;
  const after = `TAG${tag}new`;
  const admin = await newDevice(browser, { signedIn: true });
  const { id: sessionId } = await createSession(admin.page, "ライブ反映2");
  sessionIds.push(sessionId);
  const host = await newDevice(browser, { signedIn: true, projector: true });
  host.page.on("dialog", (d) => void d.dismiss());
  const pages = [{ kind: "テキスト", text: "1ページ目" }, { kind: "画像", image: "live-desc.png" }, { kind: "テキスト", text: "3ページ目" }];
  await seedJackpot(host.page, {
    prizes: [{ id: "live-p1", name: "ライブ景品", order: 1, rank: 3 }],
    screens: [{ screenName: "description", settingName: "description-screen-settings", settingValue: JSON.stringify({ bgm: "", pages }) }],
    images: [{ name: "live-desc.png", mime: "image/png", body: png(before) }],
  });
  await host.page.goto(`/#/session/host/${sessionId}`);
  await expect(host.page.locator(".host-view__title")).toBeVisible();
  await admin.page.getByTestId("start-jackpot").click();
  await expect.poll(() => route(host.page), { timeout: 60_000 }).toBe("/execute/jackpot-description");
  const page = host.page.getByTestId("description-page");
  await expect(page).toHaveAttribute("data-index", "0");
  await expect(nextButton(admin.page)).toBeEnabled();
  await nextButton(admin.page).click(); // 2 ページ目へ
  await expect(page).toHaveAttribute("data-index", "1");
  await expect.poll(() => tagOf(host.page, '[data-testid="description-image"]'), { timeout: 30_000 }).toBe(before);
  await shot(host.page, "2-before-description");

  // 画像を差し替える(同じ名前で、別の中身)。通知するまでは変わらない
  const record = await readServerJackpotRecord<{ prizes: unknown[]; screens: unknown[]; media: Record<string, { hash: string; mime: string; size: number }> }>(request);
  const body = png(after);
  await putServerBlob(request, { module: "jackpot-game", gasPut: "jackpotGame_putBlob" }, { hash: blobHash(body), mime: "image/png", body });
  await saveServerJackpotRecord(request, { schemaVersion: 2, ...record.data, media: { ...record.data.media, "live-desc.png": { hash: blobHash(body), mime: "image/png", size: body.length } } });
  expect(await tagOf(host.page, '[data-testid="description-image"]')).toBe(before);
  await notify(request, sessionId, ["screens", "assets"]);
  await expect.poll(() => tagOf(host.page, '[data-testid="description-image"]'), { timeout: 60_000, message: "画像が差し替わる" }).toBe(after);
  await expect(page).toHaveAttribute("data-index", "1"); // ページは 2 のまま
  expect(await route(host.page)).toBe("/execute/jackpot-description");
  await shot(host.page, "2-after-description");
  for (const d of [admin, host]) await d.context.close();
});

test("③ クイズの締切後に選択肢の画像を差し替えて通知しても、回答窓は再開せず、回答は残り、画像だけ変わる", async ({ browser, request }) => {
  test.setTimeout(240_000);
  const memberId = `live-q-${uid()}`;
  await adminRpc(request, "accounts_addMember", { id: memberId, name: "ライブ参加者" });
  memberIds.push(memberId);
  const key = await issueLoginKey(request, memberId);
  const before = `TAGq${uid()}old`;
  const after = `TAGq${uid()}new`;
  const quiz = { ...sampleQuiz("live-quiz", 300), options: sampleQuiz("live-quiz").options.map((o, i) => (i === 1 ? { ...o, image: "live-opt.png" } : o)) };

  const admin = await newDevice(browser, { signedIn: true });
  await seedQuizzes(admin.page, [quiz], [{ name: "live-opt.png", mime: "image/png", body: png(before) }]);
  const { id: sessionId } = await createSession(admin.page, "ライブ反映3");
  sessionIds.push(sessionId);
  const host = await newDevice(browser, { signedIn: true, projector: true });
  host.page.on("dialog", (d) => void d.dismiss());
  await host.page.goto(`/#/session/host/${sessionId}`);
  await expect(host.page.locator(".host-view__title")).toBeVisible();
  await publishPortal(request, sessionId);
  const taro = await loginByQr(browser, memberId, key);

  await admin.page.getByTestId("quiz-select").selectOption("live-quiz");
  await openAdvanced(admin.page);
  await admin.page.getByRole("button", { name: "出題", exact: true }).click();
  await expect.poll(() => route(host.page), { timeout: 60_000 }).toBe("/execute/quiz/live-quiz/play");
  await expect(admin.page.getByTestId("quiz-state")).toHaveAttribute("data-step", /"kind":"answering"/, { timeout: 60_000 });
  await openEventTab(taro.page);
  await taro.page.getByRole("button", { name: /みかん/ }).click();
  await expect(taro.page.getByTestId("quiz-answered")).toContainText("2. みかん");
  await expect(admin.page.getByTestId("quiz-state")).toContainText("回答 1 人");
  await expect(nextButton(admin.page)).toBeEnabled();
  await nextButton(admin.page).click(); // 受付を締め切る
  await expect(host.page.getByText("受付を終了しました")).toBeVisible();
  await expect(admin.page.getByTestId("quiz-state")).toHaveAttribute("data-step", /"kind":"closed"/, { timeout: 60_000 });
  await expect.poll(() => tagOf(host.page, ".option-image"), { timeout: 30_000 }).toBe(before);
  await shot(host.page, "3-before-quiz-closed");

  const rec = await readServerQuizRecord<{ quizzes: unknown[]; media: Record<string, unknown> }>(request);
  const body = png(after);
  await putServerBlob(request, { module: "quiz-game", gasPut: "quizGame_putBlob" }, { hash: blobHash(body), mime: "image/png", body });
  await saveServerQuizRecord(request, { ...rec.data, media: { ...rec.data.media, "live-opt.png": { hash: blobHash(body), mime: "image/png", size: body.length } } });
  await notify(request, sessionId, ["quizzes", "assets"]);
  await expect.poll(() => tagOf(host.page, ".option-image"), { timeout: 60_000, message: "選択肢の画像が差し替わる" }).toBe(after);

  // 画像が変わった(=取り込みが済んだ)あとで、回答窓・回答・進行が変わっていないこと
  await expect(host.page.getByText("受付を終了しました")).toBeVisible();
  await expect(host.page.getByRole("button", { name: "今すぐ受付停止" })).toHaveCount(0);
  await expect(admin.page.getByTestId("quiz-state")).toHaveAttribute("data-step", /"kind":"closed"/);
  await expect(admin.page.getByTestId("quiz-state")).toContainText("回答 1 人");
  await expect(taro.page.getByTestId("quiz-closed-answer")).toContainText("あなたの回答: 2. みかん");
  await expect(taro.page.getByRole("button", { name: /ぶどう/ })).toBeDisabled();
  expect(await route(host.page)).toBe("/execute/quiz/live-quiz/play");
  await shot(host.page, "3-after-quiz-closed");
  for (const d of [admin, host, taro]) await d.context.close();
});

test("④ 主ホストと副ホストが両方いるとき、［ホストを最新化］で両方が取り込み直す", async ({ browser, request }) => {
  test.setTimeout(240_000);
  const { admin, host, mirror, sessionId, tags, asset } = await slideshowScene(browser, request, "ライブ反映4", true);
  const m = mirror!;
  for (const p of [host.page, m.page]) await expect.poll(() => slidesSeen(p), { timeout: 30_000 }).toEqual(expect.arrayContaining([tags[0], tags[1]]));

  // 通知なしで素材だけ足す: 手動で最新化するまでは、どちらにも映らない
  await seedServerAsset(request, asset(3));
  expect(await slidesSeen(host.page)).not.toContain(tags[2]);
  expect(await slidesSeen(m.page)).not.toContain(tags[2]);
  await expect(admin.page.getByTestId("refresh-host-data")).toBeEnabled();
  await admin.page.getByTestId("refresh-host-data").click();
  await expect.poll(() => slidesSeen(host.page), { timeout: 60_000, message: "主ホストが最新化" }).toContain(tags[2]);
  await expect.poll(() => slidesSeen(m.page), { timeout: 60_000, message: "副ホストが最新化" }).toContain(tags[2]);
  await shot(host.page, "4-main-host-refreshed");
  await shot(m.page, "4-mirror-host-refreshed");
  for (const d of [admin, host, m]) await d.context.close();
});
