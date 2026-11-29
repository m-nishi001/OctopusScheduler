import type { APIRequestContext, Browser, Page } from "@playwright/test";
import { adminRpc, createSession, expect, loginByQr, newDevice, nextButton, openAdvanced, publishPortal, route, sampleQuiz, seedJackpot, seedQuizzes, test, type Device } from "./fixtures";
import { ackOf, pressMain, pressStop } from "./helpers/jackpot-console";
import { expectQuizConsole, expectQuizStep, expectRankingFinished, type QuizScreen } from "./helpers/quiz-console";

const MEMBER = { id: "jp-twice-01", name: "二度押し太郎" };
const PRIZES = ["特賞", "一等", "二等", "三等"].map((name, i) => ({ id: `jp-twice-p${i + 1}`, name, order: i + 1, rank: 3, animation: "roulette" }));
const DESCRIPTION = {
  screenName: "description",
  settingName: "description-screen-settings",
  settingValue: JSON.stringify({ bgm: "", pages: [1, 2, 3].map((n) => ({ kind: "テキスト", text: `説明の${n}ページ目` })) }),
};
const sessionIds: string[] = [];
let memberKey = "";

test.beforeAll(async ({ request }) => {
  await adminRpc(request, "accounts_addMember", MEMBER);
  memberKey = (await adminRpc<{ key: string }>(request, "accounts_issueLoginKey", { id: MEMBER.id })).key;
});
test.afterAll(async ({ request }) => {
  for (const sessionId of sessionIds) await adminRpc(request, "sessionHub_closeSession", { sessionId }).catch(() => undefined);
  await adminRpc(request, "accounts_deleteMember", { id: MEMBER.id });
});

async function scene(browser: Browser, request: APIRequestContext, label: string) {
  const admin = await newDevice(browser, { signedIn: true });
  const { id: sessionId } = await createSession(admin.page, label);
  sessionIds.push(sessionId);
  const host = await newDevice(browser, { signedIn: true, projector: true });
  host.page.on("dialog", (d) => void d.dismiss());
  await host.page.goto(`/#/session/host/${sessionId}`);
  await expect(host.page.locator(".host-view__title")).toBeVisible();
  await seedJackpot(host.page, { prizes: PRIZES, screens: [DESCRIPTION] });
  await publishPortal(request, sessionId);
  await adminRpc(request, "sessionHub_ensureJackpotPlan", { sessionId, plan: { kakuhenTimings: [], reservedPrizeIds: [] } });
  const guest: Device = await loginByQr(browser, MEMBER.id, memberKey);
  await openAdvanced(admin.page);
  return { admin, host, guest, sessionId };
}

async function sameScreenSecondDevice(request: APIRequestContext, sessionId: string, game: "jackpot" | "quiz" = "jackpot") {
  const { deviceId, token } = await adminRpc<{ deviceId: string; token: string }>(request, "sessionHub_joinOperator", {
    sessionId,
    role: "admin",
    label: "E2E 二度押し",
    deviceId: `e2e-twice-${sessionId}`,
  });
  const credentials = { sessionId, deviceId, token };
  let issued = 0;
  const published = async () => {
    const { state } = await adminRpc<{ state: { data: Record<string, any> } | null }>(request, "sessionHub_poll", { ...credentials, sinceSeq: 0, stateVersion: 0 });
    return state?.data ?? {};
  };
  return {
    published,
    step: async (): Promise<unknown> => (await published()).nextSteps?.[game],
    issue: async (type: string, payload?: unknown): Promise<number> =>
      (await adminRpc<{ seq: number }>(request, "sessionHub_issueCommand", { ...credentials, requestId: `twice-${Date.now()}-${++issued}`, game, type, payload })).seq,
  };
}

type SecondDevice = Awaited<ReturnType<typeof sameScreenSecondDevice>>;

const waitHostApplied = (host: Page, seq: number) =>
  host.waitForFunction((expected) => JSON.parse(localStorage.getItem("octopus.session.host") ?? "{}").appliedSeq >= expected, seq);

async function waitSettled(admin: Page): Promise<void> {
  await expect(nextButton(admin)).toBeEnabled({ timeout: 60_000 });
  await expect(nextButton(admin)).not.toContainText("演出中", { timeout: 60_000 });
}

async function deliverLateSecondPress(admin: Page, host: Page, second: SecondDevice, seenByFirstPress: unknown) {
  await waitSettled(admin);
  await expect.poll(second.step).not.toEqual(seenByFirstPress);
  const afterFirstPress = await second.step();
  const ack = await ackOf(admin);
  await second.issue("advance", { step: seenByFirstPress });
  await waitHostApplied(host, await second.issue("skipWinner", { memberId: "nobody" }));
  await expect.poll(() => ackOf(admin), { timeout: 60_000 }).toBeGreaterThan(ack);
  await waitSettled(admin);
  expect(await second.step(), "遅れて届いた2回目の「次へ」で進行が進んだ").toEqual(afterFirstPress);
}

test("抽選の二度押し: 回り始めた抽選は2回目の「次へ」で止まらず、当選ダイアログは2回目の「次へ」で閉じない", async ({ browser, request }) => {
  test.setTimeout(240_000);
  const { admin, host, guest, sessionId } = await scene(browser, request, "二度押し抽選");
  await admin.page.getByRole("button", { name: "ジャックポット: 抽選" }).click();
  await expect(admin.page.getByTestId("jackpot-state")).toContainText("メンバー抽選", { timeout: 60_000 });
  const second = await sameScreenSecondDevice(request, sessionId);
  const next = nextButton(admin.page);
  const hint = admin.page.getByTestId("next-hint");

  let seenBySpinStart: unknown;
  for (let i = 0; i < 40; i++) {
    await waitSettled(admin.page);
    seenBySpinStart = await second.step();
    await pressMain(admin.page, "次へ");
    await waitSettled(admin.page);
    if ((await next.innerText()).includes("止める") && (await hint.innerText()).includes("景品")) break;
  }
  await expect(next).toContainText("止める");
  await expect(hint).toContainText("景品");

  const spinning = host.page.locator(".roulette-container.spinning");
  await deliverLateSecondPress(admin.page, host.page, second, seenBySpinStart);
  await expect(next).toContainText("止める");
  await expect(spinning).toBeVisible();

  const seenByStop = await second.step();
  await pressStop(admin.page, "景品");
  const dialog = host.page.getByTestId("prize-winning-dialog");
  await expect(dialog).toBeVisible({ timeout: 60_000 });
  await deliverLateSecondPress(admin.page, host.page, second, seenByStop);
  await expect(dialog).toBeVisible();

  for (const device of [admin, host, guest]) await device.context.close();
});

test("説明画面の二度押し: 同じページを見て2回押した「次へ」は、1ページしか進まない", async ({ browser, request }) => {
  test.setTimeout(180_000);
  const { admin, host, guest, sessionId } = await scene(browser, request, "二度押し説明");
  await admin.page.getByRole("button", { name: "ジャックポット: 説明" }).click();
  await expect.poll(() => route(host.page), { timeout: 60_000 }).toBe("/execute/jackpot-description");
  await expect(nextButton(admin.page)).toHaveText(/次のページへ \(2\/3\)/);
  const second = await sameScreenSecondDevice(request, sessionId);
  const publishedPage = async () => (await second.published()).jackpot?.index;
  const seen = await second.step();

  await nextButton(admin.page).click();
  await expect.poll(publishedPage).toBe(1);

  await second.issue("advance", { step: seen });
  await second.issue("back");
  await expect.poll(publishedPage, { message: "2回目の「次へ」が効くと、戻っても2ページ目になる" }).toBe(0);
  await expect(host.page.getByTestId("description-text")).toHaveText("説明の1ページ目");

  for (const device of [admin, host, guest]) await device.context.close();
});

test("クイズの二度押し: どの画面でも、同じ画面を見て押した2回目の「次へ」は画面を飛ばさず、順位発表の2回目は景品を閉じない", async ({ browser, request }) => {
  test.setTimeout(240_000);
  const admin = await newDevice(browser, { signedIn: true });
  const { id: sessionId } = await createSession(admin.page, "二度押しクイズ");
  sessionIds.push(sessionId);
  await seedQuizzes(admin.page, [sampleQuiz("twice1", 60)]);
  await admin.page.reload();
  const host = await newDevice(browser, { signedIn: true, projector: true });
  host.page.on("dialog", (d) => void d.dismiss());
  await host.page.goto(`/#/session/host/${sessionId}`);
  await expect(host.page.locator(".host-view__title")).toBeVisible();
  await seedQuizzes(host.page, [sampleQuiz("twice1", 60)]);
  await publishPortal(request, sessionId);
  const winner = await loginByQr(browser, MEMBER.id, memberKey);

  await admin.page.getByTestId("quiz-select").selectOption("twice1");
  await admin.page.getByTestId("start-quiz").click();
  const second = await sameScreenSecondDevice(request, sessionId, "quiz");
  const next = nextButton(admin.page);

  const redeliver = async (seen: unknown) => {
    const afterFirstPress = await second.step();
    await second.issue("advance", { step: seen });
    await waitHostApplied(host.page, await second.issue("sentinel"));
    expect(await second.step(), "遅れて届いた2回目の「次へ」で進行が進んだ").toEqual(afterFirstPress);
  };

  const pressScreen = async (from: QuizScreen, to: QuizScreen) => {
    await expectQuizConsole(admin.page, from);
    const seen = await second.step();
    await next.click();
    await expectQuizConsole(admin.page, to);
    await redeliver(seen);
    await expect.poll(() => route(host.page)).toBe(`/execute/quiz/twice1/${to}`);
  };

  await pressScreen("intro", "entry");
  await pressScreen("entry", "play");

  await winner.page.getByRole("button", { name: /みかん/ }).click();
  await expect(winner.page.getByTestId("quiz-answered")).toContainText("2. みかん");
  await next.click();
  await expectQuizStep(admin.page, "closed");
  await expect(host.page.getByText("受付を終了しました")).toBeVisible();

  await pressScreen("play", "answer");
  await pressScreen("answer", "result");

  await expectRankingFinished(host.page);
  await expectQuizStep(admin.page, "ranking");
  const seenRanking = await second.step();
  await next.click();
  await expectQuizStep(admin.page, "prizeOpen");
  const dialog = host.page.getByText("おめでとうございます");
  await redeliver(seenRanking);
  await expect(dialog).toBeVisible();
  expect(await route(host.page)).toBe("/execute/quiz/twice1/result");

  await next.click();
  await expect.poll(() => route(host.page)).toBe(`/session/host/${sessionId}`);

  for (const device of [admin, host, winner]) await device.context.close();
});
