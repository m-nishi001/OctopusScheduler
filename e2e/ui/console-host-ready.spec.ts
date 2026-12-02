import { createSession, expect, newDevice, route, sampleQuiz, seedQuizzes, test, adminRpc } from "./fixtures";

/**
 * ホストの最新化の準備状態(`session.ready`)。ホストが最新化している間は、操作端末の開始ボタンが無効になり、
 * 終わると有効に戻る。待ちは、ホストの取り込み通信を保留・解放する決定的な信号と、画面の自動待機(expect)だけで行う。
 */
const sessionIds: string[] = [];
test.afterAll(async ({ request }) => {
  for (const sessionId of sessionIds) await adminRpc(request, "sessionHub_closeSession", { sessionId }).catch(() => undefined);
});

test("ホストが最新化している間は開始ボタンが無効で、終わると有効になり、画面が開く", async ({ browser }) => {
  test.setTimeout(120_000);
  const admin = await newDevice(browser, { signedIn: true });
  await seedQuizzes(admin.page, [sampleQuiz("hr1", 60)]);
  const { id: sessionId } = await createSession(admin.page, "準備状態");
  sessionIds.push(sessionId);
  const host = await newDevice(browser, { signedIn: true, projector: true });
  host.page.on("dialog", (d) => void d.dismiss());
  await host.page.goto(`/#/session/host/${sessionId}`);
  await expect(host.page.locator(".host-view__title")).toBeVisible();
  await expect(admin.page.getByTestId("start-jackpot")).toBeEnabled();

  // ここからホストのクイズ取り込みを保留する
  let held = false;
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  await host.page.route("**/rpc", async (r) => {
    if ((r.request().postData() ?? "").includes("quizGame_getRecord")) {
      held = true;
      await released;
    }
    await r.continue();
  });

  await admin.page.getByTestId("start-jackpot").click();
  await expect.poll(() => held).toBe(true);
  // 取り込み中は、開始ボタンが無効(ホストの公開した準備状態を見る)
  await expect(admin.page.getByTestId("start-jackpot")).toBeDisabled();
  await expect(admin.page.getByTestId("start-entry")).toBeDisabled();
  expect(await route(host.page)).not.toMatch(/^\/execute\/jackpot/);

  release();
  await expect.poll(() => route(host.page)).toMatch(/^\/execute\/jackpot/);
  await expect(admin.page.getByTestId("start-entry")).toBeEnabled();
  await admin.context.close();
  await host.context.close();
});
