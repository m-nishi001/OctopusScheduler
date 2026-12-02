import { createHash } from "node:crypto";
import { expect, test as base } from "@playwright/test";
import type { APIRequestContext, Browser, BrowserContext, Page } from "@playwright/test";

export const ADMIN_TOKEN = process.env.E2E_ADMIN_TOKEN ?? "e2e-admin-session-token-0001";
export const ADMIN_ID = process.env.E2E_ADMIN_ID ?? "admin";
export const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? "e2e-password-1234";

/** GAS 実行環境シミュレーター(`npm run e2e -- --target gas`)に対して流しているか。Cloudflare 専用のテストは `test.skip(isGas, "理由")` で外す。 */
export const isGas = process.env.E2E_TARGET === "gas";

export const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 } as const;
export const PROJECTOR = { viewport: { width: 1920, height: 1080 } } as const;

export interface Device {
  context: BrowserContext;
  page: Page;
}

/** 別端末を1つ作る。signedIn なら管理者のセッショントークンを sessionStorage に入れて開始する(ログイン維持の再現)。使ったことのある端末にする。 */
export async function newDevice(
  browser: Browser,
  options: { signedIn?: boolean; mobile?: boolean; projector?: boolean } = {}
): Promise<Device> {
  const context = await browser.newContext({ ...(options.mobile ? PHONE : options.projector ? PROJECTOR : {}) });
  if (options.signedIn) {
    await context.addInitScript((token) => {
      try {
        if (!sessionStorage.getItem("octopus-session-token")) sessionStorage.setItem("octopus-session-token", token);
      } catch {
        // 保存できない環境では未ログインのまま進む
      }
    }, ADMIN_TOKEN);
    await prepareKnownDevice(context);
  }
  const page = await context.newPage();
  // 想定外のエラーを見逃さないため、ページ内の例外とコンソールエラーを集める
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  return { context, page };
}

/**
 * 端末を「このサーバー環境で使っている」状態にする。記録が無い端末は、アプリがログインの確認でデータを消すので、
 * そのままだと、テストが端末へデータを入れる時機で結果が変わる。新しい端末の扱いは client-storage-lifecycle.spec.ts で確かめる。
 * アプリが動かないように、同じオリジンの空のページで記録する。
 */
async function prepareKnownDevice(context: BrowserContext): Promise<void> {
  const page = await context.newPage();
  await page.route("**/__e2e_blank", (r) => r.fulfill({ contentType: "text/html", body: "<!doctype html><title>blank</title>" }));
  await page.goto("/__e2e_blank");
  const { instanceId } = await adminRpc<{ instanceId: string }>(page.request, "accounts_getSession", { token: ADMIN_TOKEN });
  await seedStore(page, META_DB, META_STORE, [{ id: "state", value: { instanceId } }]);
  await page.close();
}

export const errors: string[] = [];

export const test = base.extend({});
export { expect };

/** 管理者のトークンでRPCを呼ぶ(テストの準備・後片付け用)。失敗は例外にする。 */
export async function adminRpc<T = unknown>(request: APIRequestContext, name: string, args: unknown): Promise<T> {
  const res = await request.post("/rpc", { data: { name, args: { __octopusAuth: ADMIN_TOKEN, args } } });
  const json = await res.json();
  if (json.status !== "success") throw new Error(`${name}: ${json.message}`);
  return json.data as T;
}

/** サーバーに保存されている予定イベントとその実行状態(`ScheduleEventRecord`)。 */
export interface ScheduleEventRecordView {
  events: Array<{ id: string; type: string; [field: string]: unknown }>;
  status: Record<string, "running" | "completed">;
}

export const scheduleEventsOnServer = (request: APIRequestContext) => adminRpc<ScheduleEventRecordView>(request, "octopusScheduler_getScheduleEvents", {});

/** 予定イベントはサーバーで全端末が共有するので、テストの前後で空にする(他のテストのイベントと混ざらないように)。 */
export async function resetScheduleEvents(request: APIRequestContext): Promise<void> {
  const { events } = await scheduleEventsOnServer(request);
  if (events.length) await adminRpc(request, "octopusScheduler_deleteScheduleEvents", { ids: events.map((e) => e.id) });
}

/** 管理端末でセッションを作成し、id と名前を返す。 */
export async function createSession(page: Page, label: string, options: { demo?: boolean } = {}): Promise<{ id: string; name: string }> {
  // 同じ wrangler 上で他のテストが作ったセッションと取り違えないよう、名前は毎回ユニークにする。
  const name = `${label}-${Math.random().toString(36).slice(2, 7)}`;
  await page.goto("/#/sessions");
  await page.getByPlaceholder("例: 夏祭りイベント").fill(name);
  if (options.demo) await page.getByLabel("デモ(リハーサル)として作る").check();
  await page.getByRole("button", { name: "セッションを作成" }).click();
  const row = page.locator("tbody tr", { hasText: name }).first();
  await expect(row).toBeVisible();
  // 操作画面へ遷移して id を URL から得る
  await row.getByRole("button", { name: "操作する" }).click();
  await page.waitForURL(/#\/session\/console\/[^/]+$/);
  const id = new URL(page.url()).hash.split("/").pop()!;
  // 操作画面は開いた直後に、クイズの一覧を読み込む(端末に無ければサーバーから同期する)。終わる前に端末へクイズを入れると、
  // あとから届くサーバーの一覧(前のテストのもの)で上書きされるので、読み込みが終わるまで待ってから返す。
  await expect(page.getByTestId("quiz-select").locator("option").first()).not.toHaveText("読み込み中…");
  return { id, name };
}

/** 参加者の受付QRのログインキーを返す(発行済みなら同じキー)。 */
export async function issueLoginKey(request: APIRequestContext, id: string): Promise<string> {
  return (await adminRpc<{ keys: Record<string, string> }>(request, "accounts_issueLoginKeys", { ids: [id] })).keys[id];
}

/** 架空の参加者アカウントを作り、受付QRのログインキーを返す(テストの準備用)。 */
export async function addParticipant(request: APIRequestContext, id: string, name: string): Promise<string> {
  await adminRpc(request, "accounts_addMember", { id, name });
  return issueLoginKey(request, id);
}

/** テスト用の参加者(メンバー)を削除する。 */
export const removeParticipant = (request: APIRequestContext, id: string) => adminRpc(request, "accounts_deleteMember", { id });

/** 受付のQRを読み取った想定で、参加者のスマホとしてログインし、ポータルに接続するまで進める。 */
export async function loginByQr(browser: Browser, id: string, key: string): Promise<Device> {
  const d = await newDevice(browser, { mobile: true });
  await d.page.goto(`/#/login?id=${encodeURIComponent(id)}&key=${encodeURIComponent(key)}`);
  await expect(d.page.getByTestId("home-greeting")).toBeVisible();
  await expect(d.page.getByTestId("portal-conn")).toContainText("接続中");
  return d;
}

/**
 * 参加者のスマホとしてセッションのポータルに入室させる(ジャックポットの既定の対象「参加者全員(自動)」に入る)。
 * 返した端末は、呼び出し側がテストの最後に閉じる。
 */
export async function joinPortalAs(browser: Browser, request: APIRequestContext, sessionId: string, id: string, key: string): Promise<Device> {
  await adminRpc(request, "sessionHub_setPortalSession", { sessionId, published: true });
  return loginByQr(browser, id, key);
}

/** セッションを参加者ポータルに公開する / 取り下げる。 */
export const publishPortal = (request: APIRequestContext, sessionId: string, published = true) =>
  adminRpc(request, "sessionHub_setPortalSession", { sessionId, published });

/** 現在のハッシュルート(例: "/jackpot-opening")。 */
export async function route(page: Page): Promise<string> {
  return page.evaluate(() => location.hash.replace(/^#/, ""));
}

const META_DB = "octopus-app-meta";
const META_STORE = "meta";

/** アプリが記録している、この端末の状態(まだ無ければ null)。 */
export function readDeviceState(page: Page): Promise<{ instanceId: string | null } | null> {
  return readStoreValue(page, META_DB, META_STORE, "state");
}

/** localforage の形式(`{data, updatedAt}`)で保存された値の中身を読む。DB・ストア・キーが無ければ null(DB は作らない)。 */
export function readStoreValue<T>(page: Page, dbName: string, storeName: string, key: string): Promise<T | null> {
  return page.evaluate(
    async ({ dbName, storeName, key }) => {
      const db = await new Promise<IDBDatabase | null>((resolve, reject) => {
        const req = indexedDB.open(dbName);
        let absent = false;
        req.onupgradeneeded = (event) => {
          if (event.oldVersion === 0) {
            absent = true;
            req.transaction?.abort();
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = (event) => {
          event.preventDefault();
          if (absent) resolve(null);
          else reject(req.error);
        };
      });
      if (!db) return null;
      try {
        if (!db.objectStoreNames.contains(storeName)) return null;
        return await new Promise<unknown>((resolve, reject) => {
          const req = db.transaction(storeName, "readonly").objectStore(storeName).get(key);
          req.onsuccess = () => resolve(req.result?.data ?? null);
          req.onerror = () => reject(req.error);
        });
      } finally {
        db.close();
      }
    },
    { dbName, storeName, key }
  ) as Promise<T | null>;
}

/**
 * アプリがローカルDB(localforage = IndexedDB)に持つデータを直接入れる。
 * 形式は {data, updatedAt}。DB/ストアが無ければ作る。
 */
export async function seedStore(
  page: Page,
  dbName: string,
  storeName: string,
  items: Array<{ id: string; value: unknown }>
): Promise<void> {
  // 画面側のアプリが同じ DB を作成・更新している最中だと、ストアの作成と競合して失敗することがある。
  // その場合だけ(NotFoundError / VersionError)、少し待って最初からやり直す。
  for (let attempt = 1; ; attempt++) {
    try {
      await seedStoreOnce(page, dbName, storeName, items);
      return;
    } catch (e) {
      const retryable = /NotFoundError|VersionError|InvalidStateError/.test(String(e));
      if (!retryable || attempt >= 5) throw e;
      await page.waitForTimeout(300 * attempt);
    }
  }
}

async function seedStoreOnce(
  page: Page,
  dbName: string,
  storeName: string,
  items: Array<{ id: string; value: unknown }>
): Promise<void> {
  await page.evaluate(
    async ({ dbName, storeName, items }) => {
      const open = (version?: number, upgrade?: (db: IDBDatabase) => void) =>
        new Promise<IDBDatabase>((resolve, reject) => {
          const req = version === undefined ? indexedDB.open(dbName) : indexedDB.open(dbName, version);
          req.onupgradeneeded = () => upgrade?.(req.result);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      let db = await open();
      if (!db.objectStoreNames.contains(storeName)) {
        const next = db.version + 1;
        db.close();
        db = await open(next, (d) => {
          if (!d.objectStoreNames.contains(storeName)) d.createObjectStore(storeName);
        });
      }
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(storeName, "readwrite");
        const store = tx.objectStore(storeName);
        // ファイルの中身は { $blob: base64, type } で渡す(Blob は page.evaluate で渡せないので、ページの中で作る)
        const revive = (v: unknown) => {
          const b = v as { $blob?: string; type?: string } | null;
          if (!b || typeof b.$blob !== "string") return v;
          const bin = atob(b.$blob);
          const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
          return new Blob([bytes], { type: b.type ?? "" });
        };
        for (const it of items) store.put({ data: revive(it.value), updatedAt: Date.now() }, it.id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { dbName, storeName, items }
  );
}

/**
 * サーバーのファイル置き場に1件上げる(管理者として)。送り方は実行環境ごとに違う(アプリの api-client と同じ)。
 * Cloudflare はバイナリの `PUT /blobs/<module>/<hash>`、GAS は /rpc に base64 のデータURL。
 */
export async function putServerBlob(
  request: APIRequestContext,
  route: { module: string; gasPut: string },
  blob: { hash: string; mime: string; body: Buffer }
): Promise<void> {
  if (isGas) {
    await adminRpc(request, route.gasPut, { hash: blob.hash, dataUrl: `data:${blob.mime};base64,${blob.body.toString("base64")}` });
    return;
  }
  const path = `/blobs/${route.module}/${blob.hash}`;
  const res = await request.put(path, { headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, "Content-Type": blob.mime }, data: blob.body });
  if (res.status() !== 204) throw new Error(`PUT ${path}: ${res.status()} ${await res.text()}`);
}

/** サーバーの版付きのレコード(`{ version, data }`)を読む。まだ無ければ版 0 と `empty`。 */
async function readServerRecord<T>(request: APIRequestContext, getName: string, empty: unknown): Promise<{ version: number; data: T }> {
  const { json } = await adminRpc<{ json: string | null }>(request, getName, {});
  return json ? JSON.parse(json) : { version: 0, data: empty as T };
}

/** サーバーの版付きのレコードを、いまの版を元に入れ替える。 */
async function saveServerRecord(request: APIRequestContext, names: { get: string; save: string }, data: unknown): Promise<void> {
  const { version } = await readServerRecord(request, names.get, null);
  const { result } = await adminRpc<{ result: string }>(request, names.save, { baseVersion: version, json: JSON.stringify(data) });
  if (result !== "saved") throw new Error(`${names.save}: ${result}`);
}

/** サーバーのクイズのレコード。 */
export const readServerQuizRecord = <T = { quizzes: unknown[]; media: Record<string, unknown> }>(request: APIRequestContext) =>
  readServerRecord<T>(request, "quizGame_getRecord", { quizzes: [], media: {} });

/** サーバーの素材の一覧を `change` で入れ替える(参照するファイルは、先に上げておく)。 */
export async function updateServerAssets<T = { id: string; name: string; hash: string }>(request: APIRequestContext, change: (entries: T[]) => T[]): Promise<void> {
  const names = { get: "octopusScheduler_getAssetRecord", save: "octopusScheduler_saveAssetRecord" };
  await saveServerRecord(request, names, change((await readServerRecord<T[]>(request, names.get, [])).data));
}

export const saveServerQuizRecord = (request: APIRequestContext, data: unknown) =>
  saveServerRecord(request, { get: "quizGame_getRecord", save: "quizGame_saveRecord" }, data);

const EMPTY_JACKPOT = { schemaVersion: 2, prizes: [], screens: [], media: {} };

/** サーバーのジャックポットの景品と画面設定のレコード。 */
export const readServerJackpotRecord = <T = { prizes: unknown[]; screens: unknown[]; media: Record<string, unknown> }>(request: APIRequestContext) =>
  readServerRecord<T>(request, "jackpotGame_getRecord", EMPTY_JACKPOT);

export const saveServerJackpotRecord = (request: APIRequestContext, data: unknown) =>
  saveServerRecord(request, { get: "jackpotGame_getRecord", save: "jackpotGame_saveRecord" }, data);

export interface ServerMemberExtra {
  memberId: string;
  weight?: number;
  eligible?: boolean;
}

/** サーバーのメンバーの当選しやすさ・抽選対象。 */
export const readServerMemberExtras = async (request: APIRequestContext): Promise<ServerMemberExtra[]> =>
  (await readServerRecord<{ extras: ServerMemberExtra[] }>(request, "jackpotGame_getMemberExtras", { extras: [] })).data.extras;

export const saveServerMemberExtras = (request: APIRequestContext, extras: ServerMemberExtra[]) =>
  saveServerRecord(request, { get: "jackpotGame_getMemberExtras", save: "jackpotGame_saveMemberExtras" }, { schemaVersion: 1, extras });

/** サーバーに画像を上げて、レコードの素材の索引にする。 */
async function putServerImages(
  request: APIRequestContext,
  route: { module: string; gasPut: string },
  images: ReadonlyArray<{ name: string; mime: string; body: Buffer }>
): Promise<Record<string, { hash: string; mime: string; size: number }>> {
  const media: Record<string, { hash: string; mime: string; size: number }> = {};
  for (const img of images) {
    const hash = createHash("sha256").update(img.body).digest("hex").slice(0, 32);
    media[img.name] = { hash, mime: img.mime, size: img.body.length };
    await putServerBlob(request, route, { hash, mime: img.mime, body: img.body });
  }
  return media;
}

/**
 * サーバーのクイズの一覧を、渡したクイズに入れ替える(正はサーバー。画面は pull して表示する。端末の控えが空の画面を開く前に呼ぶ)。
 * `images` はクイズが名前で参照する画像で、ファイルも上げる。
 */
export async function seedQuizzes(page: Page, quizzes: unknown[], images: Array<{ name: string; mime: string; body: Buffer }> = []): Promise<void> {
  const media = await putServerImages(page.request, { module: "quiz-game", gasPut: "quizGame_putBlob" }, images);
  await saveServerQuizRecord(page.request, { quizzes, media });
}

/**
 * デモ抽選(練習抽選)の画面設定のレコード。画面の流れの確認(デモ抽選そのもの)以外のテストは、説明から本抽選へ直行できるよう OFF にする。
 * 本番の既定は ON(設定が無いときも ON)。
 */
export const demoDrawSetting = (enabled: boolean, rounds = 1) => ({
  screenName: "demo",
  settingName: "demo-screen-settings",
  settingValue: JSON.stringify({ enabled, rounds, bgm: "" }),
});

/**
 * サーバーのジャックポットの景品と画面設定を、素材を持たない景品・画面設定(と渡した画像)に入れ替える。
 * 正はサーバー。画面は、控えが無ければ開くときに取り込み、あれば pull(管理画面の表示・ホストの準備)で取り込むので、その前に呼ぶ。
 * 画面設定にデモ抽選が無ければ、`demoDraw`(既定 false)で入れる。説明から本抽選へ直行する従来の流れのテストを、そのまま動かすため。
 */
export async function seedJackpot(
  page: Page,
  record: { prizes?: unknown[]; screens?: unknown[]; demoDraw?: boolean; images?: Array<{ name: string; mime: string; body: Buffer }> }
): Promise<void> {
  const screens = [...(record.screens ?? [])] as Array<{ settingName?: string }>;
  if (!screens.some((s) => s.settingName === "demo-screen-settings")) screens.push(demoDrawSetting(record.demoDraw ?? false));
  const media = await putServerImages(page.request, { module: "jackpot-game", gasPut: "jackpotGame_putBlob" }, record.images ?? []);
  await saveServerJackpotRecord(page.request, { schemaVersion: 2, prizes: record.prizes ?? [], screens, media });
}

/** この端末の控えが、サーバーのいまのジャックポットのレコードになる(ホストの準備などの pull が届く)まで待つ。 */
export async function expectJackpotPulled(page: Page, request: APIRequestContext): Promise<void> {
  const { version } = await readServerJackpotRecord(request);
  await expect
    .poll(async () => (await readStoreValue<{ version: number }>(page, "jackpot-game", "JackpotData", "record"))?.version ?? 0, { timeout: 60_000 })
    .toBeGreaterThanOrEqual(version);
}

/** この端末の控えのクイズが、サーバーのいまのクイズ(の id)と同じになる(管理画面・ホストの pull が届く)まで待つ。 */
export async function expectQuizPulled(page: Page, request: APIRequestContext): Promise<void> {
  const { data } = await readServerQuizRecord<{ quizzes: Array<{ id: string }> }>(request);
  const ids = data.quizzes.map((q) => q.id).sort();
  await expect
    .poll(
      async () => ((await readStoreValue<{ data: { quizzes: Array<{ id: string }> } }>(page, "quiz-game", "QuizData", "record"))?.data.quizzes ?? []).map((q) => q.id).sort(),
      { timeout: 60_000 }
    )
    .toEqual(ids);
}

/** E2E用のクイズ(正解は2番)。 */
export function sampleQuiz(id: string, timeLimit = 60) {
  return {
    id,
    title: "果物クイズ",
    question: "みかんはどれ?",
    options: [
      { no: 1, text: "りんご", color: "#ef4444", image: null },
      { no: 2, text: "みかん", color: "#f59e0b", image: null },
      { no: 3, text: "ぶどう", color: "#8b5cf6", image: null },
    ],
    correctNo: 2,
    timeLimit,
    bgm: null,
    // 景品が無いクイズでは景品のダイアログが出ないので、名前だけの景品を持たせる
    settings: { correctBgm: null, prizeImage: null, prizeName: "テスト景品", prizeBgm: null, introBgm: null, rankingBgm: null },
  };
}

/** コントロール画面の「詳細な操作」(普段は閉じている)を開く。画面の直接切り替えやイベント名の指定はここにある。 */
/** 参加者ポータルの下タブから「イベント」を開く（クイズ・抽選・エントリーはこのタブに出る）。 */
export async function openEventTab(page: Page): Promise<void> {
  await page.locator(".pp-tabs__item", { hasText: "イベント" }).click();
  await expect(page).toHaveURL(/#\/p\/event$/);
}

/** 管理コンソールの「詳細」(折りたたまれた操作)を開く。すでに開いていれば何もしない。 */
export async function openAdvanced(page: Page): Promise<void> {
  const details = page.getByTestId("advanced");
  if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) await details.locator("summary").click();
}

/** コントロール画面の主ボタン(「次へ」「止める」「受付を締め切る」など。いま押せる操作が1つだけ出る)。 */
export const nextButton = (page: Page) => page.getByTestId("next-button");

/** 確認ダイアログの主操作(「終了する」など)を押す。 */
export async function acceptConfirm(page: Page, label = "終了する"): Promise<void> {
  await page.getByRole("button", { name: label, exact: true }).click();
}
