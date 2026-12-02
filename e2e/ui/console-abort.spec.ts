import type { Page } from "@playwright/test";
import { acceptConfirm, addParticipant, adminRpc, createSession, expect, loginByQr, newDevice, openAdvanced, removeParticipant, route, sampleQuiz, seedJackpot, expectJackpotPulled, seedQuizzes, test } from "./fixtures";
import { advanceUntilStop, pressMain } from "./helpers/jackpot-console";
import { expectQuizConsole, expectQuizStep } from "./helpers/quiz-console";

/**
 * 管理端末の「イベントを中断」。抽選の演出中・回答の受付中・順位発表の途中で押しても、会場はロビーに戻り、
 * 画面の音が止まって、イベントと表示状態が外れる。抽選の結果は消えず、開き直すと同じ抽選の続きから演出できる。
 */

const ids = ["abort-e2e-1", "abort-e2e-2", "abort-e2e-3"];
const keys: string[] = [];
const sessionIds: string[] = [];
const PRIZES = Array.from({ length: 4 }, (_, i) => ({ id: `abort-p${i + 1}`, name: `中断景品${i + 1}`, order: i + 1, rank: 3 }));

interface ServerState {
  draws: Array<{ drawId: string; memberId: string; revealedAtMs: number | null }>;
}

test.beforeAll(async ({ request }) => {
  for (const [i, id] of ids.entries()) keys.push(await addParticipant(request, id, `中断${i + 1}`));
});
test.afterAll(async ({ request }) => {
  for (const sessionId of sessionIds) await adminRpc(request, "sessionHub_closeSession", { sessionId }).catch(() => undefined);
  for (const id of ids) await removeParticipant(request, id);
});

/** 会場の画面BGMのチャンネルで鳴っている(読み込み中を含む)曲の数。 */
const screenTracks = (page: Page) =>
  page.evaluate(() => (window as unknown as { __sound: { snapshot(): { screen: { tracks: unknown[] } } } }).__sound.snapshot().screen.tracks.length);

async function open(browser: import("@playwright/test").Browser, label: string) {
  const admin = await newDevice(browser, { signedIn: true });
  const { id: sessionId } = await createSession(admin.page, label);
  sessionIds.push(sessionId);
  const host = await newDevice(browser, { signedIn: true, projector: true });
  host.page.on("dialog", (d) => void d.dismiss());
  const pageErrors: string[] = [];
  host.page.on("pageerror", (e) => pageErrors.push(e.message));
  await host.page.goto(`/#/session/host/${sessionId}`);
  await expect(host.page.locator(".host-view__title")).toBeVisible();
  return { admin, host, sessionId, pageErrors };
}

/** 中断を押して確認し、会場がロビーに戻って、イベントと各ゲームの表示状態が外れるのを待つ。 */
async function abort(admin: Page, host: Page, sessionId: string) {
  await admin.getByTestId("abort-event").click();
  await acceptConfirm(admin, "中断する");
  await expect.poll(() => route(host)).toBe(`/session/host/${sessionId}`);
  await expect(host.locator(".host-view__title")).toBeVisible();
  await expect(admin.getByTestId("event-state")).toContainText("イベントは開催していません");
  await expect(admin.getByTestId("jackpot-state")).toHaveText("");
  await expect(admin.getByTestId("quiz-state")).toHaveText("");
  await expect.poll(() => screenTracks(host)).toBe(0);
}

test("ジャックポット: メンバー抽選・景品抽選の演出中に中断でき、結果は残り、開き直して続けられる", async ({ browser, request }) => {
  test.setTimeout(240_000);
  const { admin, host, sessionId, pageErrors } = await open(browser, "中断抽選");
  // デモ抽選の設定は既定(ON)のまま入れる。設定はサーバーに同期されて、あとの spec(console-one-click の既定の確認)に残るため
  await seedJackpot(host.page, { prizes: PRIZES, demoDraw: true });
  // 開いてあるホストの控えは入れる前のもの。開き直すホストの準備(サーバーの取り込み)で、入れたレコードを取り込むまで待つ
  await host.page.reload();
  await expect(host.page.locator(".host-view__title")).toBeVisible({ timeout: 60_000 });
  await expectJackpotPulled(host.page, request);
  await adminRpc(request, "sessionHub_setPortalSession", { sessionId, published: true });
  await adminRpc(request, "sessionHub_ensureJackpotPlan", { sessionId, plan: { kakuhenTimings: [1], reservedPrizeIds: [PRIZES[3].id] } });
  const guests = await Promise.all(ids.map((id, i) => loginByQr(browser, id, keys[i])));
  const drawsOnServer = async () => (await adminRpc<ServerState>(request, "sessionHub_getJackpotState", { sessionId })).draws;
  const openDraw = async () => {
    await openAdvanced(admin.page);
    await admin.page.getByTestId("presets").getByRole("button", { name: "ジャックポット: 抽選" }).click();
    await expect.poll(() => route(host.page)).toBe("/execute/jackpot-draw");
    await expect(admin.page.getByTestId("jackpot-state")).toContainText("メンバー抽選", { timeout: 60_000 });
  };

  await openDraw();
  // メンバーのリールが回っている最中
  await advanceUntilStop(admin.page, "メンバー");
  await abort(admin.page, host.page, sessionId);
  const first = (await drawsOnServer())[0];
  expect(first, "確定した抽選は残る").toBeTruthy();

  // 開き直すと、同じ抽選の続きから。確変の景品抽選の止めた直後(減速・確変の演出の途中)に中断する
  await openDraw();
  await advanceUntilStop(admin.page, "景品");
  await pressMain(admin.page, "止める");
  await abort(admin.page, host.page, sessionId);
  await expect(host.page.locator(".kakuhen-overlay, .jp-stage")).toHaveCount(0);
  expect((await drawsOnServer()).map((d) => d.drawId)).toContain(first.drawId);

  await openDraw();
  await advanceUntilStop(admin.page, "メンバー");
  expect((await drawsOnServer())[0].memberId).toBe(first.memberId);
  await abort(admin.page, host.page, sessionId);
  expect(pageErrors).toEqual([]);
  for (const d of [admin, host, ...guests]) await d.context.close();
});

test("クイズ: 回答の受付中と順位発表の途中で中断でき、参加者の画面からも消える", async ({ browser, request }) => {
  test.setTimeout(240_000);
  const { admin, host, sessionId, pageErrors } = await open(browser, "中断クイズ");
  await seedQuizzes(admin.page, [sampleQuiz("abort-q", 60)]);
  await admin.page.reload();
  await seedQuizzes(host.page, [sampleQuiz("abort-q", 60)]);
  await adminRpc(request, "sessionHub_setPortalSession", { sessionId, published: true });
  const guest = await loginByQr(browser, ids[0], keys[0]);
  const play = async () => {
    await openAdvanced(admin.page);
    await admin.page.getByTestId("event-title").fill("中断クイズ大会");
    await admin.page.getByRole("button", { name: /^イベントを(開始|切り替える)$/ }).click();
    await expect(admin.page.getByTestId("event-state")).toContainText("中断クイズ大会");
    await admin.page.getByTestId("quiz-select").selectOption("abort-q");
    await admin.page.getByTestId("advanced").getByRole("button", { name: "出題" }).click();
    await expect.poll(() => route(host.page)).toBe("/execute/quiz/abort-q/play");
    await expectQuizStep(admin.page, "answering");
    await expect(guest.page.getByRole("button", { name: /みかん/ })).toBeVisible();
  };

  await play();
  await abort(admin.page, host.page, sessionId);
  await expect(guest.page.getByRole("button", { name: /みかん/ })).toHaveCount(0);

  await play();
  await guest.page.getByRole("button", { name: /みかん/ }).click();
  await expect(guest.page.getByTestId("quiz-answered")).toContainText("2. みかん");
  await expect(admin.page.getByTestId("next-button")).toContainText("締め切る");
  await admin.page.getByTestId("next-button").click(); // 受付を締め切る
  await expectQuizStep(admin.page, "closed");
  await admin.page.getByTestId("next-button").click(); // → 正解発表
  await expectQuizConsole(admin.page, "answer");
  await admin.page.getByTestId("next-button").click(); // → 順位発表
  await expect.poll(() => route(host.page)).toBe("/execute/quiz/abort-q/result");
  await expect(guest.page.getByTestId("quiz-reveal-watch")).toBeVisible();
  await abort(admin.page, host.page, sessionId);
  await expect(guest.page.getByTestId("quiz-reveal-watch")).toHaveCount(0);
  await expect(guest.page.getByTestId("quiz-my-rank")).toHaveCount(0);
  expect(pageErrors).toEqual([]);
  for (const d of [admin, host, guest]) await d.context.close();
});
