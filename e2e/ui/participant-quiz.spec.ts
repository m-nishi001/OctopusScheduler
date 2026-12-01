import type { APIRequestContext, Page } from "@playwright/test";
import { adminRpc, createSession, expect, newDevice, nextButton, openAdvanced, openEventTab, route, sampleQuiz, test, seedQuizzes, issueLoginKey } from "./fixtures";
import { expectQuizConsole, expectQuizStep, expectRankingFinished } from "./helpers/quiz-console";

/**
 * クイズを、ホスト(投影)・管理・参加者(ログイン済みのスマホ)で通しで動かす。
 * 出題 → 参加者の回答(サーバ時刻の締切) → 締切 → 正解発表 → 結果、までを実ブラウザで確認する。
 * 参加者は受付QRでログインした別々のブラウザコンテキスト(= 別々のスマホ)。参加者・セッションは各テストの中で作り、終わったら消す。
 */

const NAMES = ["太郎", "花子", "次郎"];
const ids = NAMES.map((_, i) => `qz-e2e-${String(i + 1).padStart(2, "0")}`);
const keys = new Map<string, string>();
const sessionIds: string[] = [];

const qrUrl = (id: string) => `/#/login?id=${encodeURIComponent(id)}&key=${encodeURIComponent(keys.get(id)!)}`;

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ request }) => {
  for (const [i, id] of ids.entries()) {
    await adminRpc(request, "accounts_addMember", { id, name: NAMES[i] });
    keys.set(id, await issueLoginKey(request, id));
  }
});

test.afterAll(async ({ request }) => {
  for (const sessionId of sessionIds) await adminRpc(request, "sessionHub_closeSession", { sessionId }).catch(() => undefined);
  for (const id of ids) await adminRpc(request, "accounts_deleteMember", { id });
});

const publish = (request: APIRequestContext, sessionId: string, published = true) =>
  adminRpc(request, "sessionHub_setPortalSession", { sessionId, published });

const seedQuiz = (page: Page, id: string, timeLimit = 60) =>
  seedQuizzes(page, [sampleQuiz(id, timeLimit)]);

async function scene(browser: import("@playwright/test").Browser, request: APIRequestContext, label: string, quizId: string, timeLimit: number) {
  const admin = await newDevice(browser, { signedIn: true });
  const { id: sessionId } = await createSession(admin.page, label);
  sessionIds.push(sessionId);
  await seedQuiz(admin.page, quizId, timeLimit); // 管理端末の一覧に出すため
  await admin.page.reload();
  const host = await newDevice(browser, { signedIn: true, projector: true });
  host.page.on("dialog", (d) => void d.dismiss());
  await host.page.goto(`/#/session/host/${sessionId}`);
  await expect(host.page.locator(".host-view__title")).toBeVisible();
  await seedQuiz(host.page, quizId, timeLimit);
  await publish(request, sessionId);
  return { admin, host, sessionId };
}

async function login(browser: import("@playwright/test").Browser, id: string) {
  const d = await newDevice(browser, { mobile: true });
  await d.page.goto(qrUrl(id));
  // 出題中に入った人は、ホームではなくイベントタブに着く
  await expect(d.page.locator(".pp-tabs")).toBeVisible();
  await expect(d.page.getByTestId("portal-conn")).toContainText("接続中");
  return d;
}

test.describe("クイズ（参加者ポータル）", () => {
  test("出題 → 参加者の回答 → 締切 → 正解発表 → 結果まで、管理端末の操作だけで進む", async ({ browser, request }) => {
    test.setTimeout(180_000);
    const { admin, host, sessionId } = await scene(browser, request, "クイズ会場", "qz1", 60);
    const taro = await login(browser, ids[0]);
    const hanako = await login(browser, ids[1]);
    const jiro = await login(browser, ids[2]); // 回答しない人

    // 管理端末: クイズを選んでイントロ → QR → 出題
    await admin.page.getByTestId("quiz-select").selectOption("qz1");
    await openAdvanced(admin.page);
    await admin.page.getByTestId("advanced").getByRole("button", { name: "イントロ" }).click();
    await expect.poll(() => route(host.page)).toBe("/execute/quiz/qz1/intro");
    // 出題の前（イントロ）はホームにいる人を移動させないので、イベントタブを開いて待つ
    await openEventTab(taro.page);
    await expect(taro.page.getByTestId("quiz-panel")).toContainText("クイズが始まります");

    await expectQuizConsole(admin.page, "intro");
    await nextButton(admin.page).click(); // → QR
    await expect.poll(() => route(host.page)).toBe("/execute/quiz/qz1/entry");
    await expectQuizConsole(admin.page, "entry");
    await nextButton(admin.page).click(); // → 出題
    await expect.poll(() => route(host.page)).toBe("/execute/quiz/qz1/play");
    await expect(admin.page.getByTestId("now")).toContainText("回答受付中");

    // 参加者のスマホに問題と選択肢・残り時間が出て、出題と同時にホームにいる人はイベントタブへ移る
    await expect(taro.page.getByTestId("quiz-panel")).toContainText("みかんはどれ?");
    await expect(taro.page.getByTestId("quiz-timer")).toContainText("残り");
    // 別の画面（マイページ）にいる人には、バナーで出題を知らせる
    await jiro.page.getByRole("link", { name: "マイページ" }).click();
    await expect(jiro.page.getByTestId("event-banner")).toContainText("クイズ出題中!");
    await jiro.page.getByTestId("event-banner").click();
    await expect(jiro.page.getByTestId("quiz-panel")).toContainText("みかんはどれ?");

    // 太郎は最初に誤ってりんごを押し、受付中に選び直してみかんにする(最後に選んだものが回答になる)
    await taro.page.getByRole("button", { name: /りんご/ }).click();
    await expect(taro.page.getByTestId("quiz-answered")).toContainText("1. りんご");
    await expect(taro.page.getByTestId("quiz-changeable")).toBeVisible();
    await expect(taro.page.getByRole("button", { name: /みかん/ })).toBeEnabled();
    await taro.page.getByRole("button", { name: /みかん/ }).click();
    await expect(taro.page.getByTestId("quiz-answered")).toContainText("2. みかん");
    await hanako.page.getByRole("button", { name: /りんご/ }).click();
    await expect(hanako.page.getByTestId("quiz-answered")).toContainText("1. りんご");
    // 管理端末に回答数(まとめて配信)。選び直しても人数は増えない
    await expect(admin.page.getByTestId("quiz-state")).toContainText("回答 2 人");

    // 同じ人が別のスマホで選び直すと、その選択に置き換わる(2人分にはならない)
    const taro2 = await login(browser, ids[0]);
    await expect(taro2.page.getByTestId("quiz-panel")).toContainText("みかんはどれ?");
    await taro2.page.getByRole("button", { name: /ぶどう/ }).click();
    await expect(taro2.page.getByTestId("quiz-answered")).toContainText("3. ぶどう");
    await taro2.page.getByRole("button", { name: /みかん/ }).click();
    await expect(taro2.page.getByTestId("quiz-answered")).toContainText("2. みかん");
    await expect(admin.page.getByTestId("quiz-state")).toContainText("回答 2 人");

    // 参加者のリロードでも回答済み表示が残る
    await taro.page.reload();
    await expect(taro.page.getByTestId("quiz-answered")).toContainText("2. みかん");

    // 管理端末から受付を締め切る → 以後は回答できない
    await nextButton(admin.page).click(); // 回答受付中は主ボタンが「受付を締め切る」
    await expect(host.page.getByText("受付を終了しました")).toBeVisible();
    await expect(jiro.page.getByTestId("quiz-closed")).toContainText("回答受付終了です!");
    await expect(jiro.page.getByTestId("quiz-closed-unanswered")).toBeVisible();
    // 締切後は、回答済みの人も選び直せない
    await expect(taro.page.getByRole("button", { name: /ぶどう/ })).toBeDisabled();
    await expect(taro.page.getByTestId("quiz-changeable")).toBeHidden();
    await expect(taro.page.getByTestId("quiz-closed")).toContainText("回答受付終了です!");
    await expect(taro.page.getByTestId("quiz-closed-answer")).toContainText("あなたの回答: 2. みかん");

    // 正解発表: 参加者の画面に正解と正誤が出る
    await expectQuizStep(admin.page, "closed");
    await nextButton(admin.page).click();
    await expect.poll(() => route(host.page)).toBe("/execute/quiz/qz1/answer");
    await expect(taro.page.getByTestId("quiz-correct")).toContainText("2. みかん");
    await expect(taro.page.getByTestId("quiz-verdict")).toHaveText("正解！");
    await expect(hanako.page.getByTestId("quiz-verdict")).toContainText("残念");
    await expect(jiro.page.getByTestId("quiz-panel")).toContainText("あなたは回答していません");

    // 結果: ホストにランキング(正答者=太郎)が出る
    await expectQuizConsole(admin.page, "answer");
    await nextButton(admin.page).click();
    await expect.poll(() => route(host.page)).toBe("/execute/quiz/qz1/result");
    // 順位発表は最下位(10位)から積み上がる: 行が増えるたびに順位の数字が重複せず、最後に1位(太郎)が最上段に出る
    const badges = () => host.page.locator(".ranking-item .rank-badge").allTextContents();
    expect((await badges()).length).toBeLessThanOrEqual(10);
    for (let i = 0; i < 30; i++) {
      const seen = await badges();
      expect(new Set(seen).size).toBe(seen.length);
      if (seen[0] === "1") break;
      await host.page.waitForTimeout(500);
    }
    await expect(host.page.locator(".ranking-item").first()).toContainText("太郎", { timeout: 30_000 });
    await expect(host.page.locator(".ranking-item .rank-badge").first()).toHaveText("1");
    await expect(host.page.locator(".ranking-item .rank-badge").last()).toHaveText("10");
    await expect(taro.page.getByTestId("quiz-panel")).toContainText("会場の画面をご覧ください");

    // 順位発表の1位の祝福演出が始まるまでに、結果がサーバー(R2)に保存される(参加者ポータルの「結果」の元データ)
    type Results = { rev: number; quiz: { rounds: Array<{ title: string; answeredCount: number; correctCount: number; top: Array<{ name: string }> }> } };
    await expect
      .poll(async () => (await adminRpc<Results>(request, "sessionHub_getResults", { sessionId })).quiz.rounds[0] ?? null, { timeout: 60_000 })
      .toMatchObject({ title: "果物クイズ", answeredCount: 2, correctCount: 1, top: [{ name: "太郎" }] });

    // 当選者がいるので「次へ」で景品(当選者名つき)が出て、もう一度「次へ」でロビーに戻る(管理画面には出ない)
    // 結果の保存は祝福演出の開始時に済むので、保存の確認は発表の終わりを意味しない。順位発表が終わってから押す
    await expectRankingFinished(host.page);
    await expectQuizConsole(admin.page, "result");
    const next = nextButton(admin.page);
    await next.click();
    await expect(host.page.getByText("おめでとうございます")).toBeVisible();
    await expect(host.page.getByText("太郎 さん")).toBeVisible();
    await expect(host.page.getByText("太郎 さん"), "白いダイアログの上で、当選者名が読める文字色").toHaveCSS("color", "rgb(17, 24, 39)");
    await expectQuizStep(admin.page, "prizeOpen");
    await next.click();
    await expect.poll(() => route(host.page)).toBe(`/session/host/${sessionId}`);

    await publish(request, sessionId, false);
    for (const d of [admin, host, taro, taro2, hanako, jiro]) await d.context.close();
  });

  test("エントリー画面: 受付を手動で始めなくても自動で始まり、人数が増え、「次へ」で締め切って出題に進む", async ({ browser, request }) => {
    test.setTimeout(150_000);
    const { admin, host, sessionId } = await scene(browser, request, "エントリー会場", "qz6", 60);
    const taro = await login(browser, ids[0]);
    const hanako = await login(browser, ids[1]);

    // 「このクイズを始める」だけ(エントリー受付は手動で始めない)
    await admin.page.getByTestId("quiz-select").selectOption("qz6");
    await admin.page.getByTestId("start-quiz").click();
    await expect.poll(() => route(host.page)).toBe("/execute/quiz/qz6/intro");
    await expect(admin.page.getByTestId("entry-state")).toContainText("受付は始まっていません");
    // 受付が始まる前は「お待ちください」だけ(「参加する」のリンクもボタンも無い)
    for (const g of [taro, hanako]) {
      await expect(g.page.getByTestId("entry-none")).toContainText("お待ちください");
      await expect(g.page.getByTestId("entry-button")).toHaveCount(0);
      await expect(g.page.getByTestId("home-join")).toHaveCount(0);
    }

    // イントロの次: ホストはQRではなくエントリー画面になり、受付が自動で始まる
    await expectQuizConsole(admin.page, "intro");
    await nextButton(admin.page).click();
    await expect.poll(() => route(host.page)).toBe("/execute/quiz/qz6/entry");
    await expect(admin.page.getByTestId("now")).toContainText("エントリー受付中");
    await expect(host.page.getByTestId("stage-label")).toHaveText("エントリー受付中!");
    await expect(host.page.getByTestId("stage-count")).toHaveText("0");
    await expect(admin.page.getByTestId("entry-state")).toContainText("受付中");

    // 参加者がエントリーするたびに、会場の人数が増える
    for (const g of [taro, hanako]) {
      // 1タップでエントリー(ホームのカードのボタン。別の画面へは移らない)
      await g.page.getByTestId("entry-button").click();
      await expect(g.page.getByTestId("entry-done")).toContainText("エントリー済み ✓");
    }
    await expect(host.page.getByTestId("stage-count")).toHaveText("2");
    await expect(host.page.getByTestId("entry-bubble")).toHaveCount(2);
    await host.page.screenshot({ path: "/tmp/claude-0/quiz-host-entry.png" });

    // 「次へ」でエントリーを締め切って出題へ。エントリーした人の一覧は残る
    await expectQuizConsole(admin.page, "entry");
    await nextButton(admin.page).click();
    await expect.poll(() => route(host.page)).toBe("/execute/quiz/qz6/play");
    await expect(admin.page.getByTestId("now")).toContainText("回答受付中");
    await expect(admin.page.getByTestId("entry-state")).toContainText("エントリー受付は終了");
    await expect(admin.page.getByTestId("entry-count")).toHaveText("2");

    // 次へのあとに、もう一度エントリーを押す必要は無い。そのまま出題が出て、答えられる
    for (const g of [taro, hanako]) {
      await expect(g.page.getByTestId("quiz-panel")).toContainText("みかんはどれ?");
      await expect(g.page.getByTestId("entry-button")).toHaveCount(0);
      await expect(g.page.getByRole("button", { name: /みかん/ })).toBeEnabled();
    }
    await taro.page.getByRole("button", { name: /みかん/ }).click();
    await expect(taro.page.getByTestId("quiz-answered")).toContainText("2. みかん");

    await publish(request, sessionId, false);
    for (const d of [admin, host, taro, hanako]) await d.context.close();
  });

  test("全員不正解なら景品は出さず、「次へ」でそのままロビーに戻る", async ({ browser, request }) => {
    test.setTimeout(150_000);
    const { admin, host, sessionId } = await scene(browser, request, "不正解会場", "qz4", 60);
    const hanako = await login(browser, ids[1]);

    await admin.page.getByTestId("quiz-select").selectOption("qz4");
    await openAdvanced(admin.page);
    await admin.page.getByTestId("advanced").getByRole("button", { name: "出題" }).click();
    await expect.poll(() => route(host.page)).toBe("/execute/quiz/qz4/play");
    await hanako.page.getByRole("button", { name: /りんご/ }).click(); // 正解は2番なので不正解
    await expect(hanako.page.getByTestId("quiz-answered")).toContainText("1. りんご");
    await nextButton(admin.page).click(); // 回答受付中は主ボタンが「受付を締め切る」

    const next = nextButton(admin.page);
    await expect(next).not.toContainText("締め切る"); // 締切が反映される前に押すと、また締切を送るだけで先へ進まない
    await expectQuizStep(admin.page, "closed");
    await next.click(); // → 正解
    await expect.poll(() => route(host.page)).toBe("/execute/quiz/qz4/answer");
    await expectQuizConsole(admin.page, "answer");
    await next.click(); // → 結果
    await expect.poll(() => route(host.page)).toBe("/execute/quiz/qz4/result");
    await expect(host.page.getByText("全員不正解").first()).toBeVisible({ timeout: 30_000 });

    // 景品ダイアログは出ない。次へ → ロビー
    await expectQuizConsole(admin.page, "result");
    await next.click();
    await expect.poll(() => route(host.page)).toBe(`/session/host/${sessionId}`);
    await expect(host.page.getByText("おめでとうございます")).toBeHidden();

    await publish(request, sessionId, false);
    for (const d of [admin, host, hanako]) await d.context.close();
  });

  test("制限時間が来ればホストが何もしなくても受付が終わり、締切後の回答は拒否される", async ({ browser, request }) => {
    test.setTimeout(150_000);
    const { admin, host, sessionId } = await scene(browser, request, "締切会場", "qz2", 4);
    const phone = await login(browser, ids[0]);
    const late = await login(browser, ids[1]);

    await admin.page.getByTestId("quiz-select").selectOption("qz2");
    await openAdvanced(admin.page);
    await admin.page.getByTestId("advanced").getByRole("button", { name: "出題" }).click();
    await expect(phone.page.getByTestId("quiz-panel")).toContainText("みかんはどれ?");
    await expect(late.page.getByTestId("quiz-panel")).toContainText("みかんはどれ?");
    await phone.page.getByRole("button", { name: /りんご/ }).click(); // 回答済みの人
    await expect(phone.page.getByTestId("quiz-answered")).toContainText("1. りんご");
    // 4秒の制限時間が過ぎると、回答できなくなる(ボタンが無効 + 「回答受付終了です!」)。残り時間の表示は消える
    for (const [p, answered] of [[phone, true], [late, false]] as const) {
      await expect(p.page.getByTestId("quiz-closed")).toContainText("回答受付終了です!", { timeout: 20_000 });
      await expect(p.page.getByTestId("quiz-timer")).toBeHidden();
      await expect(p.page.getByRole("button", { name: /みかん/ })).toBeDisabled();
      if (answered) await expect(p.page.getByTestId("quiz-closed-answer")).toContainText("あなたの回答: 1. りんご");
      else await expect(p.page.getByTestId("quiz-closed-unanswered")).toBeVisible();
    }
    // 選び直しはできない(強制的に押しても回答は変わらない)
    await phone.page.getByRole("button", { name: /みかん/ }).click({ force: true });
    await expect(phone.page.getByTestId("quiz-closed-answer")).toContainText("1. りんご");
    // 狭い画面でも、はみ出さずに読める
    await phone.page.setViewportSize({ width: 320, height: 640 });
    const box = await phone.page.getByTestId("quiz-closed").boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(320);
    await expect(host.page.getByText("受付を終了しました")).toBeVisible();

    await publish(request, sessionId, false);
    for (const d of [admin, host, phone, late]) await d.context.close();
  });

  test("ホストのリロードでも出題が続き、回答済みの人の回答は消えない", async ({ browser, request }) => {
    test.setTimeout(150_000);
    const { admin, host, sessionId } = await scene(browser, request, "再読込会場", "qz3", 90);
    const phone = await login(browser, ids[0]);

    await admin.page.getByTestId("quiz-select").selectOption("qz3");
    await openAdvanced(admin.page);
    await admin.page.getByTestId("advanced").getByRole("button", { name: "出題" }).click();
    await expect(phone.page.getByTestId("quiz-timer")).toBeVisible();
    await phone.page.getByRole("button", { name: /ぶどう/ }).click();
    await expect(phone.page.getByTestId("quiz-answered")).toContainText("3. ぶどう");

    await host.page.waitForTimeout(4000); // 時間を進めてからリロードする(やり直しなら残り時間が90に戻って判別できる)
    await host.page.reload(); // 出題中にホストがリロード
    await expect(admin.page.getByTestId("now")).toContainText("回答受付中");
    await expect(admin.page.getByTestId("quiz-state")).toContainText("回答 1 人"); // 回答は消えない
    // 残り時間は最初からやり直しではない(90秒のまま戻らない)。答えた人の画面では、残り時間の表示は出し続ける
    const text = await phone.page.getByTestId("quiz-timer").innerText();
    expect(Number(text.match(/\d+/)![0])).toBeLessThan(89);

    await publish(request, sessionId, false);
    for (const d of [admin, host, phone]) await d.context.close();
  });

  test("締め切った問題は、ホストの再読み込みや出し直しでも回答が残る。「やり直す」を確認したときだけ破棄する", async ({ browser, request }) => {
    test.setTimeout(180_000);
    const { admin, host, sessionId } = await scene(browser, request, "出し直し会場", "qz7", 90);
    const phone = await login(browser, ids[0]);
    const advanced = (name: string) => admin.page.getByTestId("advanced").getByRole("button", { name, exact: true });
    const answerCount = admin.page.getByTestId("quiz-state");

    await admin.page.getByTestId("quiz-select").selectOption("qz7");
    await admin.page.getByTestId("start-quiz").click();
    await expectQuizConsole(admin.page, "intro");
    await openAdvanced(admin.page);
    await advanced("出題").click();
    await expect(phone.page.getByTestId("quiz-timer")).toBeVisible();
    await expect(admin.page.getByTestId("redo-button")).toHaveCount(0); // 受付中は出さない
    await phone.page.getByRole("button", { name: /ぶどう/ }).click();
    await expect(phone.page.getByTestId("quiz-answered")).toContainText("3. ぶどう");
    await expect(answerCount).toContainText("回答 1 人");
    await nextButton(admin.page).click(); // 受付を締め切る
    await expectQuizStep(admin.page, "closed");

    const expectClosedScreen = async () => {
      await expectQuizStep(admin.page, "closed");
      await expect(host.page.getByText("受付を終了しました")).toBeVisible();
      await expect(host.page.locator(".timer-pill .time")).toHaveText("0"); // カウントダウンはやり直さない
      await expect(host.page.getByRole("button", { name: "今すぐ受付停止" })).toHaveCount(0);
      await expect(answerCount).toContainText("回答 1 人");
      await expect(admin.page.getByTestId("now")).toContainText("受付終了");
    };

    // ホストの再読み込み。接続の確認(サーバーの返事)より先に出題画面が受付を開いても、同じ回になる(順序を固定する)
    const releases: Array<() => void> = [];
    let held = true;
    await host.page.routeWebSocket(/\/ws\//, (ws) => {
      const server = ws.connectToServer();
      server.onMessage((message) => {
        if (held) releases.push(() => ws.send(message));
        else ws.send(message);
      });
    });
    const opened = host.page.waitForResponse((r) => r.url().endsWith("/rpc") && (r.request().postData() ?? "").includes("sessionHub_openRound"));
    await host.page.reload();
    const openedBody = (await opened).request().postData()!;
    held = false;
    for (const release of releases.splice(0)) release();
    expect(openedBody, "回のキーには、発生中のイベントのIDが入ったまま").toMatch(/qz7:live:[0-9a-f-]{36}/);
    await expectClosedScreen();

    // 別の画面へ移ってから、同じ問題を「出題」し直す
    await advanced("正解").click();
    await expectQuizConsole(admin.page, "answer");
    await advanced("出題").click();
    await expectQuizConsole(admin.page, "play");
    await expectClosedScreen();
    await expect(phone.page.getByTestId("quiz-closed-answer")).toContainText("3. ぶどう");

    // そのまま正解・結果へ進め、回答は順位の集計に使われる
    await nextButton(admin.page).click();
    await expectQuizConsole(admin.page, "answer");
    await expect(phone.page.getByTestId("quiz-verdict")).toContainText("残念");
    await advanced("出題").click();
    await expectQuizConsole(admin.page, "play");
    await expectClosedScreen();

    // 「やり直す」→ キャンセル: 何も変わらない
    const dialog = admin.page.getByRole("dialog");
    await admin.page.getByTestId("redo-button").click();
    await expect(dialog).toContainText("回答が破棄されます。続けますか?");
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => route(host.page)).toBe("/execute/quiz/qz7/play");
    await expect(answerCount).toContainText("回答 1 人");

    // 「やり直す」→ 確定: 回答を破棄してエントリー画面へ。「次へ」で、回答の無い新しい受付が始まる
    await admin.page.getByTestId("redo-button").click();
    await dialog.getByRole("button", { name: "やり直す" }).click();
    await expect.poll(() => route(host.page)).toBe("/execute/quiz/qz7/entry");
    await expectQuizConsole(admin.page, "entry");
    await nextButton(admin.page).click();
    await expect.poll(() => route(host.page)).toBe("/execute/quiz/qz7/play");
    await expect(admin.page.getByTestId("now")).toContainText("回答受付中");
    await expect(answerCount).toContainText("回答 0 人");
    await expect(phone.page.getByTestId("quiz-timer")).toBeVisible();
    await expect(phone.page.getByTestId("quiz-answered")).toHaveCount(0); // 破棄した回の「回答済み」は残らない
    await phone.page.getByRole("button", { name: /みかん/ }).click();
    await expect(phone.page.getByTestId("quiz-answered")).toContainText("2. みかん");
    await expect(answerCount).toContainText("回答 1 人");

    await publish(request, sessionId, false);
    for (const d of [admin, host, phone]) await d.context.close();
  });
});
