import type { APIRequestContext, BrowserContext, Page } from "@playwright/test";
import {
  adminRpc,
  createSession,
  expect,
  isGas,
  issueLoginKey,
  loginByQr,
  newDevice,
  nextButton,
  openAdvanced,
  openEventTab,
  route,
  sampleQuiz,
  seedJackpot,
  expectJackpotPulled,
  expectQuizPulled,
  seedQuizzes,
  test,
} from "./fixtures";
import { advanceUntilStop, pressMain, pressStop } from "./helpers/jackpot-console";
import { expectQuizConsole, expectQuizStep, expectRankingFinished } from "./helpers/quiz-console";

/**
 * 副ホスト(読み取り専用のミラー)の通し。主ホスト・副ホスト・管理端末・参加者のスマホを別々のブラウザコンテキストで開く。
 *   - 副ホストは主ホストを追い出さず、同じ画面に追従する(管理端末の指示でも、主ホストの Enter でも)
 *   - 抽選の当選者と景品は、主ホストと必ず同じ(確変・飛ばして引き直し・参加者の停止・途中で開き直した場合も)
 *   - 副ホストのキー操作は効かない。音の制限が残る間は、どの画面でも解除の案内を出す
 */

const ids = Array.from({ length: 5 }, (_, i) => `mirror-${i + 1}`);
const nameOf = (id: string) => `ミラー${id.slice(-1)}`;
const keys = new Map<string, string>();
const PRIZES = Array.from({ length: 3 }, (_, i) => ({ id: `mirror-p${i + 1}`, name: `ミラー景品${i + 1}`, order: i + 1, rank: 3 }));
const sessionIds: string[] = [];

interface ServerState {
  excludedMemberIds: string[];
  draws: Array<{ drawId: string; memberId: string; memberName: string; prizeId: string; prizeName: string; isKakuhen: boolean; revealedAtMs: number | null }>;
}
const serverState = (request: APIRequestContext, sessionId: string) => adminRpc<ServerState>(request, "sessionHub_getJackpotState", { sessionId });

test.beforeAll(async ({ request }) => {
  for (const id of ids) {
    await adminRpc(request, "accounts_addMember", { id, name: nameOf(id) });
    keys.set(id, await issueLoginKey(request, id));
  }
});

test.afterAll(async ({ request }) => {
  for (const sessionId of sessionIds) await adminRpc(request, "sessionHub_closeSession", { sessionId }).catch(() => undefined);
  for (const id of ids) await adminRpc(request, "accounts_deleteMember", { id });
});

/**
 * 音の自動再生の制限を真似る。読み込みのたびに、利用者の本物の操作(isTrusted の pointerdown)があるまで `suspended` のままにする。
 * ブラウザの制限そのもの(--autoplay-policy)は使えない。Playwright の page.evaluate は利用者の操作とみなされ、
 * テストが画面を読むだけで制限が解けてしまうので、結果が決まらない。
 */
async function limitAutoplay(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    let touched = false;
    let unlocked = false;
    window.addEventListener("pointerdown", (e) => { if (e.isTrusted) touched = true; }, true);
    const state = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, "state")!;
    Object.defineProperty(BaseAudioContext.prototype, "state", {
      configurable: true,
      get() {
        return unlocked ? state.get!.call(this) : "suspended";
      },
    });
    const resume = AudioContext.prototype.resume;
    AudioContext.prototype.resume = async function (this: AudioContext) {
      if (!touched) return;
      await resume.call(this);
      unlocked = true;
      this.dispatchEvent(new Event("statechange"));
    };
  });
}

/** 画面に出ている景品の当選ダイアログの景品名。 */
const prizeDialogName = (page: Page) => page.getByTestId("prize-winning-name");

/**
 * 主ホストと副ホストの画面に出た当選(メンバーのダイアログ・景品のダイアログ)を、出た順に記録する。
 * 演出は短い時間で次へ進むので、ある瞬間を見に行くのでなく、DOM の変化を MutationObserver で取りこぼさず集める。
 */
async function recordWinners(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __winners: string[] };
    w.__winners = [];
    const seen = new Map<Element, string>();
    const collect = () => {
      for (const el of document.querySelectorAll('[data-testid="member-winner-name"], [data-testid="prize-winning-name"]')) {
        const text = `${el.getAttribute("data-testid")}:${(el.textContent ?? "").trim().split("\n")[0]}`;
        if (seen.get(el) === text) continue;
        seen.set(el, text);
        w.__winners.push(text);
      }
    };
    new MutationObserver(collect).observe(document.body, { subtree: true, childList: true, characterData: true });
    collect();
  });
}
const winnersOf = (page: Page) => page.evaluate(() => (window as unknown as { __winners: string[] }).__winners);

// 操作の待ちにも上限を付ける(出ないボタンを、テスト全体の期限まで待たない)
test.use({ actionTimeout: 60_000 });

test("副ホストは主ホストを追い出さず、画面・抽選の当選・クイズに追従する", async ({ browser, request }) => {
  test.skip(isGas, "Cloudflare で確かめる(GAS はポーリングの間隔が長い)");
  test.setTimeout(600_000);

  const admin = await newDevice(browser, { signedIn: true });
  const { id: sessionId } = await createSession(admin.page, "ミラー会場");
  sessionIds.push(sessionId);
  const host = await newDevice(browser, { signedIn: true, projector: true });
  const hostErrors: string[] = [];
  host.page.on("dialog", (d) => void (hostErrors.push(d.message()), d.dismiss()));
  await host.page.goto(`/#/session/host/${sessionId}`);
  await expect(host.page.locator(".host-view__title")).toContainText("ミラー会場");

  // 副ホストは、音の自動再生の制限がある端末として開く(別の部屋の端末で、読み込み直した状態)
  const mirror = await newDevice(browser, { signedIn: true, projector: true });
  await limitAutoplay(mirror.context);
  const m = mirror.page;
  const mirrorErrors: string[] = [];
  m.on("dialog", (d) => void (mirrorErrors.push(d.message()), d.dismiss()));
  m.on("pageerror", (e) => mirrorErrors.push(e.message));
  await m.goto("/#/sessions");

  // 主ホストの接続中に「ホストとして開く」と、2択が出る。「副ホストとして参加する」で入る
  await m.locator("tbody tr", { hasText: "ミラー会場" }).first().getByRole("button", { name: "ホストとして開く", exact: true }).click();
  await expect(m.getByRole("dialog")).toContainText("主ホストが接続中です");
  await m.getByRole("button", { name: "副ホストとして参加する" }).click();
  await expect(m.getByTestId("host-mirror")).toBeVisible();
  await expect(m).toHaveURL(new RegExp(`/session/host/${sessionId}\\?mirror=1$`));
  await expect(host.page.locator(".host-view__title")).toBeVisible();
  await expect(host.page.getByTestId("replaced")).toHaveCount(0);

  // 端末のデータ(景品・クイズ)は、主ホストと副ホストの両方に入れる(本番はサーバーから取り込む)
  await seedJackpot(host.page, { prizes: PRIZES });
  // 開いてある端末の控えは入れる前のもの。開き直すホストの準備(サーバーの取り込み)で、入れたレコードを取り込むまで待つ
  await host.page.reload();
  await expect(host.page.locator(".host-view__title")).toBeVisible({ timeout: 60_000 });
  await m.reload();
  await expectJackpotPulled(host.page, request);
  await expectJackpotPulled(m, request);
  await seedQuizzes(host.page, [sampleQuiz("mirror-quiz", 120)]);
  await seedQuizzes(m, [sampleQuiz("mirror-quiz", 120)]);
  // 管理端末はクイズを選ぶので、同じものを入れて読み直す
  await seedQuizzes(admin.page, [sampleQuiz("mirror-quiz", 120)]);
  await admin.page.reload();
  await expectQuizPulled(admin.page, request); // 管理画面が、入れたクイズを取り込むまで待つ
  await adminRpc(request, "sessionHub_setPortalSession", { sessionId, published: true });
  await adminRpc(request, "sessionHub_ensureJackpotPlan", { sessionId, plan: { kakuhenTimings: [1], reservedPrizeIds: [PRIZES[2].id] } });
  const guests = await Promise.all(ids.map((id) => loginByQr(browser, id, keys.get(id)!)));

  await openAdvanced(admin.page);
  await admin.page.getByTestId("event-title").fill("ミラーの抽選会");
  await admin.page.getByRole("button", { name: "イベントを開始" }).click();
  for (const g of guests) await expect(g.page.getByTestId("entry-done")).toContainText("自動でエントリー済み ✓");

  // ---- 画面の追従と、音の解除の案内(どの画面で開き直しても出て、クリックで消える) ----
  await admin.page.getByRole("button", { name: "ジャックポット: 説明" }).click();
  await expect.poll(() => route(host.page)).toBe("/execute/jackpot-description");
  await expect.poll(() => route(m)).toBe("/execute/jackpot-description");
  await m.reload();
  await expect.poll(() => route(m)).toBe("/execute/jackpot-description");
  await expect(m.getByTestId("host-audio-hint")).toBeVisible();
  await m.mouse.click(10, 10);
  await expect(m.getByTestId("host-audio-hint")).toHaveCount(0);
  await expect.poll(() => m.evaluate(() => (window as unknown as { __sound?: { snapshot(): { audio: string } } }).__sound?.snapshot().audio ?? "running")).toBe("running");
  // 副ホストのキー操作は効かない
  await m.keyboard.press("Enter");
  await expect.poll(() => route(m)).toBe("/execute/jackpot-description");

  // ---- 本抽選: 確変・参加者の停止・飛ばして引き直し・主ホストの Enter・副ホストの開き直し ----
  await admin.page.getByRole("button", { name: "ジャックポット: 抽選" }).click();
  await expect.poll(() => route(host.page)).toBe("/execute/jackpot-draw");
  await expect.poll(() => route(m)).toBe("/execute/jackpot-draw");
  await expect(admin.page.getByTestId("jackpot-state")).toContainText("メンバー抽選", { timeout: 60_000 });
  await recordWinners(host.page);
  await recordWinners(m);

  /** 主ホストと副ホストの記録に、同じ当選(例: メンバーのダイアログの名前・景品名)が出るまで待つ。 */
  const bothShow = async (entry: RegExp, what: string) => {
    for (const [label, page] of [["主ホスト", host.page], ["副ホスト", m]] as const) {
      await expect.poll(async () => (await winnersOf(page)).some((w) => entry.test(w)), { message: `${label}に${what}が出る`, timeout: 60_000 }).toBe(true);
    }
  };

  // 1回目(確変): メンバーを止める
  await advanceUntilStop(admin.page, "メンバー");
  await pressStop(admin.page, "メンバー");
  const first = (await serverState(request, sessionId)).draws[0];
  expect(first.isKakuhen).toBe(true);
  await bothShow(new RegExp(`^member-winner-name:${first.memberName} `), "1回目の当選者");

  // 当選者を飛ばして引き直す。副ホストも同じ新しい当選者になる
  await expect(admin.page.getByTestId("skip-winner-button")).toBeEnabled({ timeout: 60_000 });
  await admin.page.getByTestId("skip-winner-button").click();
  await admin.page.getByRole("button", { name: "飛ばして引き直す", exact: true }).click();
  await expect.poll(async () => (await serverState(request, sessionId)).draws[0].memberId, { timeout: 60_000 }).not.toBe(first.memberId);
  const replaced = (await serverState(request, sessionId)).draws[0];
  await advanceUntilStop(admin.page, "メンバー");
  await pressStop(admin.page, "メンバー");
  await bothShow(new RegExp(`^member-winner-name:${replaced.memberName} `), "引き直した当選者");

  // 引き直しのあとは景品の結果(確変の回は演出し直さない)。副ホストにも同じ景品が出る
  for (let i = 0; i < 4 && !(await prizeDialogName(host.page).isVisible()); i++) await pressMain(admin.page, "次へ");
  await expect(prizeDialogName(host.page)).toHaveText(replaced.prizeName, { timeout: 60_000 });
  await expect(prizeDialogName(m)).toHaveText(replaced.prizeName, { timeout: 60_000 });

  // 2回目(通常): 主ホストの Enter(管理端末の指示を通らない進行)でメンバーを回し、止める
  await advanceUntilStop(admin.page, "メンバー");
  const second = (await serverState(request, sessionId)).draws[1];
  expect(second.isKakuhen).toBe(false);
  await host.page.keyboard.press("Enter");
  await bothShow(new RegExp(`^member-winner-name:${second.memberName} `), "2回目の当選者(主ホストの Enter)");

  // 景品の回転中に副ホストを開き直しても、追いついて同じ景品で止まる。停止は当選した参加者のスマホから
  await advanceUntilStop(admin.page, "景品");
  await m.reload();
  await expect.poll(() => route(m)).toBe("/execute/jackpot-draw");
  await recordWinners(m);
  await expect(m.getByTestId("host-audio-hint")).toBeVisible();
  await m.mouse.click(10, 10);
  await expect(m.getByTestId("host-audio-hint")).toHaveCount(0);
  const winnerPhone = guests[ids.indexOf(second.memberId)];
  await openEventTab(winnerPhone.page);
  const phoneStop = winnerPhone.page.getByRole("button", { name: "ルーレットを止める" });
  await expect(phoneStop).toBeVisible({ timeout: 60_000 });
  await phoneStop.click();
  await bothShow(new RegExp(`^prize-winning-name:${second.prizeName}$`), "2回目の景品(参加者の停止)");

  // 副ホストの接続は、主ホストの在席にも参加者の人数にも影響しない
  await expect(admin.page.getByTestId("host-card")).toContainText("ホスト接続中");
  await expect(admin.page.getByTestId("host-card")).toContainText(`参加者 ${ids.length} 人`);
  await expect(admin.page.getByTestId("host-card")).not.toContainText("未適用のコマンド");

  // 3回目(最後の景品)を終了まで
  await advanceUntilStop(admin.page, "メンバー");
  await pressStop(admin.page, "メンバー");
  const third = (await serverState(request, sessionId)).draws[2];
  await bothShow(new RegExp(`^member-winner-name:${third.memberName} `), "3回目の当選者");
  await advanceUntilStop(admin.page, "景品");
  await pressStop(admin.page, "景品");
  await bothShow(new RegExp(`^prize-winning-name:${third.prizeName}$`), "3回目の景品");
  // 主ボタンが終了画面の「結果へ」になるまで進める。主ホストの画面を見て判断すると、終了ダイアログが描かれる前に
  // もう一度押して「結果へ」で画面を離れてしまうので、管理端末の主ボタンの状態で判断する
  for (let i = 0; i < 6; i++) {
    await expect(nextButton(admin.page)).not.toContainText("演出中", { timeout: 60_000 });
    if ((await nextButton(admin.page).innerText()).includes("結果へ")) break;
    await pressMain(admin.page, "次へ");
  }
  await expect(nextButton(admin.page)).toContainText("結果へ", { timeout: 60_000 });
  await expect(host.page.getByTestId("end-dialog")).toBeVisible({ timeout: 60_000 });
  await expect(m.getByTestId("end-dialog")).toBeVisible({ timeout: 60_000 });
  await expect(m.getByTestId("end-dialog")).toHaveAttribute("data-reason", (await host.page.getByTestId("end-dialog").getAttribute("data-reason"))!);

  // 副ホストに出た当選は、どれもサーバーの確定した結果(主ホストと同じ)で、飛ばした人は出ない
  const done = await serverState(request, sessionId);
  const allowedMembers = new Set(done.draws.map((d) => d.memberName));
  const allowedPrizes = new Set([...done.draws.map((d) => d.prizeName), ...PRIZES.map((p) => p.name)]);
  for (const shown of (await winnersOf(m)).filter(Boolean)) {
    const [kind, text] = shown.split(":");
    if (kind === "member-winner-name") expect(allowedMembers).toContain(text.split(" ")[0]);
    else expect(allowedPrizes).toContain(text);
  }

  // 結果の画面: 当選者の一覧が同じ
  await openAdvanced(admin.page);
  await admin.page.getByRole("button", { name: "ジャックポット: 結果" }).click();
  await expect.poll(() => route(m)).toBe("/execute/jackpot-result");
  const winnerList = async (page: Page) => (await page.getByTestId("result-list").innerText()).replace(/\s+/g, " ");
  await expect(host.page.getByTestId("result-list")).toBeVisible();
  const expected = await winnerList(host.page);
  await expect.poll(() => winnerList(m)).toBe(expected);

  // ---- クイズ: 出題・締め切り・正解・順位・賞品 ----
  await openAdvanced(admin.page);
  await admin.page.getByTestId("quiz-select").selectOption("mirror-quiz");
  await admin.page.getByRole("button", { name: "出題", exact: true }).click();
  await expect.poll(() => route(m)).toBe("/execute/quiz/mirror-quiz/play");
  await expectQuizConsole(admin.page, "play");
  await expectQuizStep(admin.page, "answering");
  for (const page of [host.page, m]) await expect(page.getByText("みかんはどれ?")).toBeVisible();
  await pressNext(admin.page); // 受付を締め切る
  await expectQuizStep(admin.page, "closed");
  await pressNext(admin.page); // 正解へ
  await expect.poll(() => route(host.page)).toBe("/execute/quiz/mirror-quiz/answer");
  await expect.poll(() => route(m)).toBe("/execute/quiz/mirror-quiz/answer");
  await expectQuizConsole(admin.page, "answer");
  await pressNext(admin.page); // 順位発表へ
  await expect.poll(() => route(m)).toBe("/execute/quiz/mirror-quiz/result");
  await expectRankingFinished(host.page);
  await expectRankingFinished(m);
  await expectQuizStep(admin.page, "ranking");

  // ロビーへ戻ると、副ホストは副ホストのロビーになる
  await openAdvanced(admin.page);
  await admin.page.getByRole("button", { name: "ロビー" }).click();
  await expect.poll(() => route(m)).toBe(`/session/host/${sessionId}?mirror=1`);
  await expect(m.getByTestId("host-mirror")).toBeVisible();

  expect(hostErrors, "主ホストのダイアログ(エラー)").toEqual([]);
  expect(mirrorErrors, "副ホストのダイアログ・例外").toEqual([]);

  await adminRpc(request, "sessionHub_setPortalSession", { sessionId, published: false });
  for (const d of [admin, host, mirror, ...guests]) await d.context.close();
});

/** 管理端末の主ボタン(クイズの「受付を締め切る」「次へ」)を、押せるようになってから1回押す。 */
async function pressNext(admin: Page): Promise<void> {
  await expect(nextButton(admin)).toBeEnabled({ timeout: 60_000 });
  await nextButton(admin).click();
}
