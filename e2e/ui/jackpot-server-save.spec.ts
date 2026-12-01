import { adminRpc, expect, newDevice, readServerJackpotRecord, readServerMemberExtras, saveServerJackpotRecord, saveServerMemberExtras, seedJackpot, test } from "./fixtures";
import type { Device } from "./fixtures";
import type { APIRequestContext, Page, Route } from "@playwright/test";

/**
 * ジャックポットの景品・画面設定・当選しやすさの保存はサーバーが正。画面はサーバーの応答まで待ち、他の人が同じ項目を変えていたら
 * 上書きせずに知らせる。待つのはすべて、要求の保留・解放と、画面とサーバーの状態(固定の時間は待たない)。
 */

const stamp = Date.now();
const MEMBER = { id: `jp-save-${stamp}`, name: `保存の確認${stamp}` };

let originalRecord: unknown;
test.beforeAll(async ({ request }) => {
  originalRecord = (await readServerJackpotRecord(request)).data;
  await adminRpc(request, "accounts_addMember", MEMBER);
});
test.afterAll(async ({ request }) => {
  const record = originalRecord as { media?: Record<string, unknown> };
  await saveServerJackpotRecord(request, Object.keys(record.media ?? {}).length ? { schemaVersion: 2, prizes: [], screens: [], media: {} } : record);
  await saveServerMemberExtras(request, (await readServerMemberExtras(request)).filter((e) => e.memberId !== MEMBER.id));
  await adminRpc(request, "accounts_deleteMember", { id: MEMBER.id }).catch(() => undefined);
});

const prize = (id: string, name: string, order: number) => ({ id, name, order, rank: 3, animation: "roulette", kakuhen: false });
const serverNames = async (request: APIRequestContext) =>
  (await readServerJackpotRecord<{ prizes: Array<{ name: string }> }>(request)).data.prizes.map((p) => p.name);
/** サーバーに保存されている本抽選の画面設定。 */
async function serverDraw(request: APIRequestContext): Promise<{ memberStopSec?: number; prizeStopSec?: number }> {
  const { data } = await readServerJackpotRecord<{ screens: Array<{ settingName: string; settingValue: string }> }>(request);
  const found = data.screens.find((s) => s.settingName === "main-screen-settings");
  return found ? JSON.parse(found.settingValue) : {};
}

const row = (page: Page, name: string) => page.getByRole("row").filter({ has: page.getByText(name, { exact: true }) });
async function openPrizes(device: Device, ...names: string[]): Promise<void> {
  await device.page.goto("/#/execute/jackpot-admin/prizes");
  for (const name of names) await expect(row(device.page, name)).toBeVisible();
}
const editDialog = (page: Page) => page.getByRole("dialog", { name: "景品詳細" });
async function openEditor(page: Page, name: string): Promise<void> {
  await row(page, name).getByRole("button", { name: "詳細" }).click();
  await expect(editDialog(page).getByPlaceholder("景品名")).toHaveValue(name);
}
const nameInput = (page: Page) => editDialog(page).getByPlaceholder("景品名");
const pressSave = (page: Page) => editDialog(page).getByRole("button", { name: "保存", exact: true }).click();
const includes = (route: Route, rpc: string) => (route.request().postData() ?? "").includes(rpc);

const DRAW_PAGE = "/#/execute/jackpot-admin/screens/draw";
/** 本抽選の画面設定を開き、サーバーの内容(停止秒)が出るまで待つ。 */
async function openDraw(device: Device, memberSec: number, prizeSec: number): Promise<void> {
  await device.page.goto(DRAW_PAGE);
  await expect(device.page.getByTestId("member-stop-sec")).toHaveValue(String(memberSec));
  await expect(device.page.getByTestId("prize-stop-sec")).toHaveValue(String(prizeSec));
}
const saveDraw = (page: Page) => page.getByRole("button", { name: "保存", exact: true }).click();
const drawSetting = (memberStopSec: number, prizeStopSec: number) => ({
  screenName: "main",
  settingName: "main-screen-settings",
  settingValue: JSON.stringify({ memberLotteryBgms: [], memberResultBgms: [], prizeLotteryBgms: [], kakuhenMode: "auto", kakuhenFixedTimings: [], memberStopSec, prizeStopSec, participantStop: true }),
});

test("景品の保存はサーバーの応答まで画面を覆ってダイアログを残し、応答のあと閉じる。直後に再読み込みしても残る", async ({ browser, request }) => {
  const d = await newDevice(browser, { signedIn: true });
  try {
    await seedJackpot(d.page, { prizes: [prize("hold-1", "保存前の景品", 1)] });
    await openPrizes(d, "保存前の景品");
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let held = false;
    await d.page.route("**/rpc", async (route) => {
      if (includes(route, "jackpotGame_saveRecord")) {
        held = true;
        await released;
      }
      await route.continue();
    });
    await openEditor(d.page, "保存前の景品");
    await nameInput(d.page).fill("保存後の景品");
    await pressSave(d.page);
    await expect.poll(() => held).toBe(true);
    await expect(d.page.getByText("サーバーに保存しています")).toBeVisible();
    await expect(editDialog(d.page)).toBeVisible();
    expect(await serverNames(request)).toEqual(["保存前の景品"]);
    release();
    await expect(editDialog(d.page)).toBeHidden();
    expect(await serverNames(request)).toEqual(["保存後の景品"]);
    await d.page.reload();
    await expect(row(d.page, "保存後の景品")).toBeVisible();
  } finally {
    await d.context.close();
  }
});

test("2台が別の景品を編集すると両方残る。同じ景品の2台目は「他の人が更新しました」で上書きせず、最新を読み込める", async ({ browser, request }) => {
  const a = await newDevice(browser, { signedIn: true });
  const b = await newDevice(browser, { signedIn: true });
  try {
    await seedJackpot(a.page, { prizes: [prize("two-1", "一番の景品", 1), prize("two-2", "二番の景品", 2)] });
    await openPrizes(a, "一番の景品", "二番の景品");
    await openPrizes(b, "一番の景品", "二番の景品");

    // 別の景品: b は a の変更を知らない控えのまま保存する
    await openEditor(a.page, "一番の景品");
    await openEditor(b.page, "二番の景品");
    await nameInput(a.page).fill("一番(a)");
    await nameInput(b.page).fill("二番(b)");
    await pressSave(a.page);
    await expect(editDialog(a.page)).toBeHidden();
    await pressSave(b.page);
    await expect(editDialog(b.page)).toBeHidden();
    expect(await serverNames(request)).toEqual(["一番(a)", "二番(b)"]);
    await expect(row(b.page, "一番(a)")).toBeVisible();

    // 同じ景品
    await a.page.reload();
    await openPrizes(a, "一番(a)", "二番(b)");
    await openEditor(a.page, "一番(a)");
    await openEditor(b.page, "一番(a)");
    await nameInput(a.page).fill("先の保存");
    await nameInput(b.page).fill("後の保存");
    await pressSave(a.page);
    await expect(editDialog(a.page)).toBeHidden();
    await pressSave(b.page);
    const notice = b.page.getByTestId("prize-save-error");
    await expect(notice).toContainText("他の人が更新しました。上書きはしていません");
    await expect(notice).toBeInViewport();
    await expect(nameInput(b.page)).toHaveValue("後の保存");
    expect(await serverNames(request)).toEqual(["先の保存", "二番(b)"]);

    await notice.getByRole("button", { name: "最新を読み込む" }).click();
    await expect(b.page.getByText("入力は破棄されます。続けますか?")).toBeVisible();
    await b.page.getByRole("button", { name: "破棄して読み込む" }).click();
    await expect(nameInput(b.page)).toHaveValue("先の保存");
    await nameInput(b.page).fill("読み込んでから保存");
    await pressSave(b.page);
    await expect(editDialog(b.page)).toBeHidden();
    expect(await serverNames(request)).toEqual(["読み込んでから保存", "二番(b)"]);
  } finally {
    await a.context.close();
    await b.context.close();
  }
});

test("景品の保存に失敗したら入力を残して理由を出し、もう一度保存すると1件だけ届く(追加の押し直しは二重にならない)", async ({ browser, request }) => {
  const d = await newDevice(browser, { signedIn: true });
  try {
    await seedJackpot(d.page, { prizes: [] });
    await d.page.goto("/#/execute/jackpot-admin/prizes");
    // 1回目は、サーバーに届いたのに応答が失われる
    let lost = false;
    await d.page.route("**/rpc", async (route) => {
      if (!lost && includes(route, "jackpotGame_saveRecord")) {
        lost = true;
        await route.fetch();
        await route.abort();
        return;
      }
      await route.continue();
    });
    await d.page.getByRole("button", { name: "追加", exact: true }).click();
    const dialog = d.page.getByRole("dialog", { name: "新しい景品を追加" });
    await dialog.getByPlaceholder("景品名").fill("応答が失われる景品");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    // 通信の再試行で届く場合と、失敗として表示する場合がある。表示した場合は押し直す
    const notice = d.page.getByTestId("prize-save-error");
    await expect.poll(async () => (await dialog.isHidden()) || (await notice.isVisible()), { timeout: 60_000 }).toBe(true);
    if (await notice.isVisible()) {
      await expect(dialog.getByPlaceholder("景品名")).toHaveValue("応答が失われる景品");
      await dialog.getByRole("button", { name: "保存", exact: true }).click();
    }
    await expect(dialog).toBeHidden();
    expect(await serverNames(request)).toEqual(["応答が失われる景品"]);
  } finally {
    await d.context.close();
  }
});

test("画面設定: 2台が別の項目を保存すると両方残る。同じ項目の2台目は上書きせず入力を残し、最新を読み込める", async ({ browser, request }) => {
  const a = await newDevice(browser, { signedIn: true });
  const b = await newDevice(browser, { signedIn: true });
  try {
    await seedJackpot(a.page, { screens: [drawSetting(3, 4)] });
    await openDraw(a, 3, 4);
    await openDraw(b, 3, 4);

    await a.page.getByTestId("member-stop-sec").fill("6");
    await b.page.getByTestId("prize-stop-sec").fill("8");
    await saveDraw(a.page);
    await expect(a.page.getByText("保存しました")).toBeVisible();
    await saveDraw(b.page);
    await expect(b.page.getByText("保存しました")).toBeVisible();
    expect(await serverDraw(request)).toMatchObject({ memberStopSec: 6, prizeStopSec: 8 });
    await expect(b.page.getByTestId("member-stop-sec")).toHaveValue("6");

    // 同じ項目
    await a.page.reload();
    await openDraw(a, 6, 8);
    await a.page.getByTestId("prize-stop-sec").fill("10");
    await b.page.getByTestId("prize-stop-sec").fill("12");
    await saveDraw(a.page);
    await expect(a.page.getByText("保存しました")).toBeVisible();
    await saveDraw(b.page);
    const notice = b.page.getByTestId("screen-save-error");
    await expect(notice).toContainText("他の人が更新しました。上書きはしていません");
    await expect(b.page.getByTestId("prize-stop-sec")).toHaveValue("12");
    expect((await serverDraw(request)).prizeStopSec).toBe(10);

    await notice.getByRole("button", { name: "最新を読み込む" }).click();
    await expect(b.page.getByText("入力は破棄されます。続けますか?")).toBeVisible();
    await b.page.getByRole("button", { name: "破棄して読み込む" }).click();
    await expect(b.page.getByTestId("prize-stop-sec")).toHaveValue("10");
    await expect(notice).toBeHidden();
  } finally {
    await a.context.close();
    await b.context.close();
  }
});

test("画面設定: 読み込みが終わる前に入力した値は失われず、保存に失敗しても入力が残り、もう一度保存すると届く", async ({ browser, request }) => {
  const d = await newDevice(browser, { signedIn: true });
  try {
    await seedJackpot(d.page, { screens: [drawSetting(3, 4)] });
    // この端末の控えの読み出しを止めて、読み込み前の状態を作る(読み出しの完了通知を、解放されるまで遅らせる)
    await d.page.addInitScript(() => {
      const w = window as unknown as { __readGate: Promise<void> | null; __readRelease: () => void; __readHeld: number };
      w.__readHeld = 0;
      w.__readGate = new Promise<void>((resolve) => {
        w.__readRelease = () => { w.__readGate = null; resolve(); };
      });
      const desc = Object.getOwnPropertyDescriptor(IDBRequest.prototype, "onsuccess")!;
      Object.defineProperty(IDBRequest.prototype, "onsuccess", {
        configurable: true,
        get() { return desc.get!.call(this); },
        set(handler: ((this: IDBRequest, ev: Event) => unknown) | null) {
          const gate = w.__readGate;
          // 画面設定のレコードの読み出しだけを止める(ログインの確認が読む端末の状態などは止めない)
          if (handler && gate && this.source instanceof IDBObjectStore && this.source.name === "JackpotData") {
            desc.set!.call(this, function (this: IDBRequest, ev: Event) {
              w.__readHeld += 1;
              void gate.then(() => handler.call(this, ev));
            });
          } else desc.set!.call(this, handler);
        },
      });
    });
    await d.page.goto(DRAW_PAGE);
    const sec = d.page.getByTestId("prize-stop-sec");
    await expect(sec, "読み込み前は入力欄を操作できる(無効にしない)").toBeEnabled();
    await expect.poll(() => d.page.evaluate(() => (window as unknown as { __readHeld: number }).__readHeld)).toBeGreaterThan(0);
    await sec.fill("9");
    await d.page.evaluate(() => (window as unknown as { __readRelease: () => void }).__readRelease());
    await expect(d.page.getByTestId("member-stop-sec")).toHaveValue("3");
    await expect(sec, "読み込みが終わっても、入力した値のまま").toHaveValue("9");

    const failing = async (route: Route) => (includes(route, "jackpotGame_saveRecord") ? route.abort() : route.continue());
    await d.page.route("**/rpc", failing);
    await saveDraw(d.page);
    await expect(d.page.getByTestId("screen-save-error")).toContainText("保存できませんでした。通信を確認して、もう一度保存してください", { timeout: 30_000 });
    await expect(sec).toHaveValue("9");
    expect((await serverDraw(request)).prizeStopSec).toBe(4);
    await d.page.unroute("**/rpc", failing);
    await saveDraw(d.page);
    await expect(d.page.getByText("保存しました")).toBeVisible();
    expect((await serverDraw(request)).prizeStopSec).toBe(9);
  } finally {
    await d.context.close();
  }
});

test("当選しやすさ: 開いている間に他の人が同じ項目を変えたら、上書きせずに知らせる", async ({ browser, request }) => {
  const d = await newDevice(browser, { signedIn: true });
  try {
    await saveServerMemberExtras(request, [{ memberId: MEMBER.id, weight: 3 }]);
    await d.page.goto("/#/execute/jackpot-admin/members");
    const memberRow = row(d.page, MEMBER.name);
    await expect(memberRow.getByRole("cell", { name: "3", exact: true })).toBeVisible();
    await memberRow.getByRole("button", { name: "詳細" }).click();
    const dialog = d.page.getByRole("dialog", { name: "メンバー詳細" });
    await dialog.getByTestId("member-weight").fill("9");
    await saveServerMemberExtras(request, [{ memberId: MEMBER.id, weight: 7 }]); // 他の端末の保存
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(d.page.getByTestId("member-save-error")).toContainText("他の人が更新しました。上書きはしていません");
    await expect(dialog.getByTestId("member-weight")).toHaveValue("9");
    expect((await readServerMemberExtras(request)).find((e) => e.memberId === MEMBER.id)?.weight).toBe(7);
    await d.page.getByTestId("member-save-error").getByRole("button", { name: "最新を読み込む" }).click();
    await d.page.getByRole("button", { name: "破棄して読み込む" }).click();
    await expect(dialog.getByTestId("member-weight")).toHaveValue("7");
  } finally {
    await d.context.close();
  }
});
