import { adminRpc, createSession, expect, loginByQr, nextButton, newDevice, openAdvanced, openEventTab, route, seedJackpot, test } from "./fixtures";
import { ackOf, pressMain } from "./helpers/jackpot-console";

/**
 * 5名構成(管理者1 + 参加者4)で、景品がメンバーより多いジャックポットを最後まで通す。
 * 実際の会で見つかった不具合の回帰テスト:
 *   1. 当選者の「あたりました!」が、景品抽選の画面に進んだら自動で閉じる(閉じるボタンを押さなくてよい)
 *   2. 景品抽選の停止ボタンは当選者のスマホにだけ出る(ほかの参加者は止められない)
 *   3. 景品 > メンバー でも、メンバーが尽きたら終了の画面が出て、操作を続けて結果の画面へ進める
 * 参加者は別々のブラウザコンテキスト(= 別々のスマホ)。参加者・セッションは終わったら消す。
 * 進行は時間で刻まない。管理端末の表示はホストより遅れて届くので、一定時間ごとに主ボタンを押すと、
 * 古い表示の「次へ」がホストの次の操作(景品を止める)になり、当選者のスマホに停止ボタンが届く前に止まる。
 * 押すたびにホストが受け付けた印(ack)を待ち、演出が終わった状態を見てから次を決める。
 */

const MEMBERS = 4;
const ids = Array.from({ length: MEMBERS }, (_, i) => `jp-five-${i + 1}`);
const nameOf = (id: string) => `五人${id.slice(-1)}`;
const names = ids.map(nameOf);
const keys = new Map<string, string>();
const sessionIds: string[] = [];
/** メンバー(4人)より多い景品。 */
const PRIZES = Array.from({ length: 10 }, (_, i) => ({ id: `jp-five-p${i + 1}`, name: `景品${i + 1}`, order: i + 1, rank: 3 }));

test.beforeAll(async ({ request }) => {
  for (const id of ids) {
    await adminRpc(request, "accounts_addMember", { id, name: nameOf(id) });
    keys.set(id, (await adminRpc<{ key: string }>(request, "accounts_issueLoginKey", { id })).key);
  }
});

test.afterAll(async ({ request }) => {
  for (const sessionId of sessionIds) await adminRpc(request, "sessionHub_closeSession", { sessionId }).catch(() => undefined);
  for (const id of ids) await adminRpc(request, "accounts_deleteMember", { id });
});

test("管理者+参加者4名・景品10件: 当選表示の自動クローズ、停止は当選者だけ、メンバーが尽きたら終了して結果へ", async ({ browser, request }) => {
  test.setTimeout(420_000);
  const admin = await newDevice(browser, { signedIn: true });
  const { id: sessionId } = await createSession(admin.page, "五人会場");
  sessionIds.push(sessionId);
  const host = await newDevice(browser, { signedIn: true, projector: true });
  host.page.on("dialog", (d) => void d.dismiss());
  await host.page.goto(`/#/session/host/${sessionId}`);
  await expect(host.page.locator(".host-view__title")).toContainText("五人会場");
  await seedJackpot(host.page, { prizes: PRIZES });
  await adminRpc(request, "sessionHub_setPortalSession", { sessionId, published: true });

  // イベントを始め、参加者4人がポータルに入る(抽選の対象は既定の「参加者全員(自動)」。エントリーは要らない)
  await openAdvanced(admin.page);
  await admin.page.getByTestId("event-title").fill("五人の抽選会");
  await admin.page.getByRole("button", { name: "イベントを開始" }).click();
  await expect(admin.page.getByTestId("pool-state")).toContainText("参加者全員(自動)");
  const guests = await Promise.all(ids.map((id) => loginByQr(browser, id, keys.get(id)!)));
  for (const g of guests) await expect(g.page.getByTestId("entry-done")).toContainText("自動でエントリー済み ✓");

  await admin.page.getByRole("button", { name: "ジャックポット: 抽選" }).click();
  await expect.poll(() => route(host.page)).toBe("/execute/jackpot-draw");
  await expect(admin.page.getByTestId("jackpot-state")).toContainText("メンバー抽選", { timeout: 60_000 });
  for (const g of guests) await openEventTab(g.page);

  const stopButton = (i: number) => guests[i].page.getByRole("button", { name: "ルーレットを止める" });
  const overlay = (i: number) => guests[i].page.getByTestId("you-won");
  const winners = new Set<string>();
  const autoClosed = new Set<number>();
  const stoppedByWinner = new Set<number>();
  const violations: string[] = [];
  const overlaySeen = new Set<number>();

  const next = nextButton(admin.page);

  let ended = false;
  for (let step = 0; step < 100 && !ended; step++) {
    // ホストが演出を終えて次の操作を待っている状態(受け付けられた直後の管理端末は「演出中…」か、演出後の状態を見ている)
    await expect(next).toBeEnabled({ timeout: 60_000 });
    await expect(next).not.toContainText("演出中", { timeout: 60_000 });
    const label = (await next.innerText()).trim();
    if (label.startsWith("結果へ")) {
      ended = true;
      break;
    }
    const hint = await admin.page.getByTestId("next-hint").innerText();
    const state = await admin.page.getByTestId("jackpot-state").innerText();
    const now = await admin.page.getByTestId("now").innerText();
    const won = /当選者: (五人\d)/.exec(state);
    const winner = won ? names.indexOf(won[1]) : -1;
    if (won) winners.add(won[1]);

    // 当選の全面表示は、当選者の発表で出て、景品抽選に進んだら、閉じるボタンを押さなくても消える
    // (スマホに届くのを待ってから先へ進める。待たずに進めると、スマホが発表の場面を取らないまま景品抽選になりうる)
    if (winner >= 0 && /メンバー抽選/.test(now)) {
      await expect(overlay(winner), `${names[winner]}: 当選の表示が出ない`).toBeVisible({ timeout: 30_000 });
      overlaySeen.add(winner);
    }
    if (overlaySeen.has(winner) && /景品抽選/.test(now) && !autoClosed.has(winner)) {
      await expect(overlay(winner), `${names[winner]}: 景品抽選に進んでも当選の表示が閉じない`).toBeHidden({ timeout: 30_000 });
      autoClosed.add(winner);
    }

    // 景品抽選の停止は、当選者のスマホから行う(管理端末の主ボタンも「止める」だが、押さない)
    const phoneStops = winner >= 0 && label.startsWith("止める") && hint.includes("景品");
    if (phoneStops) await expect(stopButton(winner), `${names[winner]}: 景品を止められるのに停止ボタンが出ない`).toBeVisible({ timeout: 30_000 });

    // 停止ボタンは、当選者以外には一度も出ない
    for (let i = 0; i < MEMBERS; i++) {
      if (i !== winner && (await stopButton(i).isVisible())) violations.push(`step ${step}: ${names[i]} に停止ボタンが出ている(当選者: ${won?.[1] ?? "なし"})`);
    }

    if (phoneStops) {
      const ack = await ackOf(admin.page);
      await stopButton(winner).click();
      await expect.poll(() => ackOf(admin.page), { message: `${names[winner]}: スマホの停止をホストが受け付けない`, timeout: 30_000 }).toBeGreaterThan(ack);
      stoppedByWinner.add(winner);
    } else {
      await pressMain(admin.page);
    }
  }

  expect(violations, violations.join("\n")).toEqual([]);
  expect(ended, "メンバー4人が全員当選しても、終了の画面が出ない(進行不能)").toBe(true);
  expect(winners.size, "当選者が重複している/足りない").toBe(MEMBERS);
  expect(autoClosed.size, "当選表示の自動クローズを確認できた当選者の数").toBe(MEMBERS);
  expect(stoppedByWinner.size, "当選者のスマホから停止できた人数").toBe(MEMBERS);

  // 終了の理由はメンバー(景品が残っている)。管理端末の主ボタンは「結果へ」になり、押すと結果の画面へ進める
  await expect(host.page.getByTestId("end-dialog")).toHaveAttribute("data-reason", "members");
  await expect(host.page.getByTestId("end-message")).not.toContainText("すべての景品");
  await expect(admin.page.getByTestId("jackpot-state")).toContainText("抽選終了");
  await expect(next).toContainText("結果へ");
  await pressMain(admin.page, "結果へ"); // 終了の画面が出た直後の指示はホストが捨てる(連打で飛ばさない)ので、受け付けられるまで押し直す
  await expect.poll(() => route(host.page), { timeout: 30_000 }).toBe("/execute/jackpot-result");

  for (const d of [admin, host, ...guests]) await d.context.close();
});
