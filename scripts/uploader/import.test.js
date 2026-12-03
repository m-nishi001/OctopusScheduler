// 7種の取り込みを、偽の Worker に対して CLI の入口から通しで確かめる。
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadUploader } from "./testing/load.js";
import * as sample from "./testing/sample-data.js";

let lib;
before(async () => {
  lib = await loadUploader(["./cli", "./testing/fake-worker", "../../packages/table-io/src/zip"]);
});

/** 偽の Worker と、7種のファイルを置いたフォルダを用意する。 */
async function setup(t, overrides) {
  const worker = await lib.startFakeWorker();
  const dir = mkdtempSync(join(tmpdir(), "uploader-data-"));
  t.after(async () => {
    await worker.close();
    rmSync(dir, { recursive: true, force: true });
  });
  sample.writeFiles(dir, sample.sampleFiles(lib.buildZip, lib.buildZipOfCsvs, overrides));
  return { worker, dir };
}

/** CLI を実行する。時計は偽物で、待ちは実時間を使わない。`answers` を渡すと対話の入力になる。 */
async function runCli(worker, dir, { args = ["--yes"], env, answers, interactive = false } = {}) {
  const lines = [];
  const questions = [];
  const sleeps = [];
  let clock = 1_000_000;
  const code = await lib.runCli(["--url", worker.url, "--dir", dir, ...args], {
    env: env ?? { OCTOPUS_ADMIN_ID: lib.ADMIN_ID, OCTOPUS_ADMIN_PASSWORD: lib.ADMIN_PASSWORD },
    print: (line) => lines.push(line),
    prompter: {
      interactive,
      ask: async (question) => {
        questions.push(question);
        return answers?.shift() ?? null;
      },
      close() {},
    },
    client: {
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
    },
  });
  return { code, out: lines.join("\n"), questions, sleeps };
}

const WRITES = /^(PUT \/blobs\/|accounts_applyRoster|accounts_putMemberPhoto|octopusScheduler_(save|import)|jackpotGame_save|quizGame_save)/;

const resultLine = (out, category) => out.slice(out.indexOf("結果:")).split("\n").find((l) => l.startsWith(`  ${category} `)) ?? "";

test("7種が決まった順に入り、2回目は Blob も写真もレコードも送り直さない", async (t) => {
  const { worker, dir } = await setup(t);
  const first = await runCli(worker, dir);
  assert.equal(first.code, 0, first.out);
  for (const category of ["assets", "events", "members", "jackpot-members", "prizes", "screens", "quizzes"]) {
    assert.match(resultLine(first.out, category), /成功/, first.out);
  }

  const assets = await worker.records.assets();
  assert.deepEqual(assets.data.map((a) => a.name).sort(), ["slide.png", "theme.mp3"]);
  assert.equal(assets.data.find((a) => a.name === "slide.png").directoryId, "octopus-scheduler/assets/photos");
  assert.deepEqual(worker.state.schedule.events.map((e) => e.id), ["ev-1", "ev-2"]);
  assert.equal(worker.state.schedule.events[0].audioId, assets.data.find((a) => a.name === "theme.mp3").id);
  assert.match(worker.state.members.find((m) => m.id === "m001").photo, /^[0-9a-f]{16}$/);
  const extras = await worker.records.extras();
  assert.deepEqual(extras.data.extras.find((e) => e.memberId === "m001"), { memberId: "m001", weight: 8, eligible: true });
  assert.equal(extras.data.extras.find((e) => e.memberId === "m002").eligible, false);
  const jackpot = await worker.records.jackpot();
  assert.deepEqual(jackpot.data.prizes.map((p) => p.id), ["p1", "p2"]);
  assert.equal(jackpot.data.screens[0].settingName, "opening-screen-settings");
  assert.deepEqual(Object.keys(jackpot.data.media).sort(), ["opening.mp3", "prize-a.png"]);
  const quiz = await worker.records.quiz();
  assert.equal(quiz.data.quizzes[0].correctNo, 2);
  assert.deepEqual(Object.keys(quiz.data.media), ["quiz.mp3"]);
  assert.equal(worker.callsOf(/^PUT \/blobs\//).length, 5);
  assert.equal(worker.callsOf("accounts_putMemberPhoto").length, 1);
  assert.equal(worker.callsOf("sessionHub_notifyDataUpdated").length, 1);
  assert.deepEqual(worker.callsOf("sessionHub_notifyDataUpdated")[0].args, { categories: ["assets", "events", "members", "prizes", "screens", "quizzes"] });

  const before = { assets, jackpot, quiz, extras };
  worker.calls.length = 0;
  const second = await runCli(worker, dir);
  assert.equal(second.code, 0, second.out);
  assert.equal(worker.callsOf(/^PUT \/blobs\//).length, 0);
  assert.equal(worker.callsOf("accounts_putMemberPhoto").length, 0);
  // 内容が変わらないレコードは書かない(名簿は、縮めた写真の行が「更新」になるので除く)
  assert.deepEqual(worker.callsOf(WRITES).map((c) => c.name).filter((n) => n !== "accounts_applyRoster"), []);
  assert.deepEqual(
    { assets: await worker.records.assets(), jackpot: await worker.records.jackpot(), quiz: await worker.records.quiz(), extras: await worker.records.extras() },
    before
  );
  assert.equal(worker.state.members.length, 3);
});

test("失敗した種類があっても残りは続け、終了コードは 1。失敗した種類は何も書かない", async (t) => {
  const { worker, dir } = await setup(t, { prizes: [["ID", "名前", "景品ランク"], ["p1", "架空の景品", "9"]] });
  writeFileSync(join(dir, "events.zip"), "壊れたファイル");
  unlinkSync(join(dir, "screens.zip"));
  writeFileSync(join(dir, "quizzes (1).zip"), "x");
  const result = await runCli(worker, dir);
  assert.equal(result.code, 1);
  assert.match(resultLine(result.out, "events"), /失敗/);
  assert.match(resultLine(result.out, "prizes"), /失敗.*景品ランク/);
  assert.match(resultLine(result.out, "screens"), /スキップ（ファイルなし）/);
  assert.match(resultLine(result.out, "quizzes"), /成功/);
  assert.match(result.out, /対象外のため無視します: quizzes \(1\)\.zip/);
  assert.match(result.out, /成功した分は繰り返しても重複しません/);
  assert.equal(worker.callsOf("jackpotGame_saveRecord").length, 0);
});

test("ID が空の行があれば、その種類はエラーで何も書かない", async (t) => {
  const blankId = (rows, index = 1) => rows.map((r, i) => (i === index ? ["", ...r.slice(1)] : r));
  const { worker, dir } = await setup(t, {
    events: blankId(sample.EVENT_ROWS),
    members: blankId(sample.MEMBER_ROWS, 3),
    jackpotMembers: blankId(sample.JACKPOT_MEMBER_ROWS),
    prizes: blankId(sample.PRIZE_ROWS, 2),
    quizzes: blankId(sample.QUIZ_ROWS),
  });
  const result = await runCli(worker, dir);
  assert.equal(result.code, 1);
  for (const category of ["events", "members", "jackpot-members", "prizes", "quizzes"]) {
    assert.match(resultLine(result.out, category), /失敗.*行目: ID が空です/, result.out);
  }
  for (const name of ["octopusScheduler_importScheduleEvents", "accounts_applyRoster", "accounts_putMemberPhoto", "jackpotGame_saveMemberExtras", "quizGame_saveRecord"]) {
    assert.equal(worker.callsOf(name).length, 0, name);
  }
});

test("整えられない写真があれば、ファイル名を示して members は何も書かない", async (t) => {
  const { worker, dir } = await setup(t);
  writeFileSync(
    join(dir, "members.zip"),
    lib.buildZip("members.csv", sample.csv([["ID", "名前", "写真"], ["m001", "架空 一郎", "m001.heic"], ["m002", "架空 二郎", "m002.png"]]), [
      ["m001.heic", sample.bytes("\0\0\0\x18ftypheic....")],
      ["m002.png", sample.pngBytes(8, 8)],
    ])
  );
  const result = await runCli(worker, dir, { args: ["--yes", "--only", "members"] });
  assert.equal(result.code, 1);
  assert.match(result.out, /m001\.heic: この形式は使えません。JPEG に置き換えて、シートで出力し直してください/);
  assert.deepEqual(worker.callsOf(WRITES), []);
  assert.match(resultLine(result.out, "assets"), /--only の対象外/);
});

test("整えられない写真は、原因ごとに「ファイル名: 原因。JPEG に置き換えて…」の1行になる", async (t) => {
  const { worker, dir } = await setup(t);
  const bigWebp = new Uint8Array(500 * 1024 + 1);
  bigWebp.set(sample.bytes("RIFF"), 0);
  bigWebp.set(sample.bytes("WEBP"), 8);
  writeFileSync(
    join(dir, "members.zip"),
    lib.buildZip("members.csv", sample.csv([["ID", "名前", "写真"], ["m001", "架空 一郎", "m001.webp"], ["m002", "架空 二郎", "m002.jpg"]]), [
      ["m001.webp", bigWebp],
      ["m002.jpg", Uint8Array.from([0xff, 0xd8, 0xff])],
    ])
  );
  const result = await runCli(worker, dir, { args: ["--yes", "--only", "members"] });
  assert.equal(result.code, 1);
  assert.match(result.out, /m001\.webp: WebP が大きすぎます。JPEG に置き換えて、シートで出力し直してください/);
  assert.match(result.out, /m002\.jpg: [^\n:]+。JPEG に置き換えて、シートで出力し直してください/);
  assert.doesNotMatch(result.out, /m00\d\.(webp|jpg): この形式は使えません/);
  assert.deepEqual(worker.callsOf(WRITES), []);
});

test("写真の送信が失敗したら members は失敗になり、名簿は書かない", async (t) => {
  const { worker, dir } = await setup(t);
  worker.setIntercept((c) => (c.name === "accounts_putMemberPhoto" ? { status: 400, body: "{}" } : undefined));
  const result = await runCli(worker, dir, { args: ["--yes", "--only", "members"] });
  assert.equal(result.code, 1);
  assert.equal(worker.callsOf("accounts_applyRoster").length, 0);
});

test("拡張設定の保存だけが失敗しても、再実行で反映される", async (t) => {
  const { worker, dir } = await setup(t);
  worker.setIntercept((c) => (c.name === "jackpotGame_saveMemberExtras" ? { status: 400, body: "{}" } : undefined));
  const args = ["--yes", "--only", "members,jackpot-members"];
  const first = await runCli(worker, dir, { args });
  assert.equal(first.code, 1);
  assert.match(resultLine(first.out, "jackpot-members"), /失敗/);
  assert.equal(await worker.records.extras(), null);

  worker.setIntercept(() => undefined);
  const second = await runCli(worker, dir, { args });
  assert.equal(second.code, 0, second.out);
  assert.equal((await worker.records.extras()).data.extras.find((e) => e.memberId === "m001").weight, 8);
});

test("429 は Retry-After だけ待って続ける(実時間は待たない)", async (t) => {
  const { worker, dir } = await setup(t);
  let rejected = false;
  worker.setIntercept((c) => {
    if (rejected || !c.name.startsWith("PUT /blobs/")) return undefined;
    rejected = true;
    return { status: 429, headers: { "Retry-After": "7" } };
  });
  const result = await runCli(worker, dir);
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /アクセスが集中したため、7 秒待ってから続けます（1\/5 回目）/);
  assert.ok(result.sleeps.includes(7000), String(result.sleeps));
});

test("認証エラーは送り直さない: 環境変数では1回で終了する", async (t) => {
  const { worker, dir } = await setup(t);
  const result = await runCli(worker, dir, { env: { OCTOPUS_ADMIN_ID: "admin", OCTOPUS_ADMIN_PASSWORD: "wrong-password" }, interactive: true });
  assert.equal(result.code, 1);
  assert.equal(worker.callsOf("accounts_login").length, 1);
  assert.deepEqual(result.sleeps, []);
  assert.doesNotMatch(result.out, /wrong-password/);
});

test("認証エラー: 対話入力は入力し直しを2回まで(合計3回)。端末でなければ1回", async (t) => {
  const { worker, dir } = await setup(t);
  const typed = ["admin", "bad-1", "admin", "bad-2", "admin", "bad-3", "admin", "bad-4"];
  const interactive = await runCli(worker, dir, { env: {}, answers: [...typed], interactive: true });
  assert.equal(interactive.code, 1);
  assert.equal(worker.callsOf("accounts_login").length, 3);

  worker.calls.length = 0;
  worker.state.loginFailures = 0;
  const piped = await runCli(worker, dir, { env: {}, answers: [...typed], interactive: false });
  assert.equal(piped.code, 1);
  assert.equal(worker.callsOf("accounts_login").length, 1);
});

test("認証エラー: ロック中はすぐ終了して、待つように案内する", async (t) => {
  const { worker, dir } = await setup(t);
  worker.state.loginFailures = 5;
  const result = await runCli(worker, dir, { env: {}, answers: ["admin", "any-password", "admin", "any-password"], interactive: true });
  assert.equal(result.code, 1);
  assert.equal(worker.callsOf("accounts_login").length, 1);
  assert.match(result.out, /15 分ほど待ってから実行してください/);
});

test("投入の途中の認証エラーは、残りの種類を中止して終了コード 1", async (t) => {
  const { worker, dir } = await setup(t);
  worker.setIntercept((c) =>
    c.name === "octopusScheduler_getScheduleEvents"
      ? { body: JSON.stringify({ status: "error", message: "Unauthorized", retryable: false }) }
      : undefined
  );
  const result = await runCli(worker, dir);
  assert.equal(result.code, 1);
  assert.match(resultLine(result.out, "assets"), /失敗/);
  for (const category of ["events", "members", "jackpot-members", "prizes", "screens", "quizzes"]) {
    assert.match(resultLine(result.out, category), /認証エラーのため中止/, result.out);
  }
  assert.equal(worker.callsOf("octopusScheduler_getScheduleEvents").length, 1);
  assert.deepEqual(worker.callsOf(WRITES), []);
});

test("replace: 削除の件数を示して確認し、分割した素材は結合する。管理者は残り、jackpot-members は upsert のまま", async (t) => {
  const { worker, dir } = await setup(t);
  assert.equal((await runCli(worker, dir)).code, 0);
  worker.state.members.push({ id: "gone", name: "架空 三郎" }, { id: "admin2", name: "架空 管理者", isAdmin: true });

  unlinkSync(join(dir, "assets.zip"));
  const part = (rows, media) => lib.buildZip("assets.csv", sample.csv([sample.ASSET_ROWS[0], ...rows]), media);
  writeFileSync(join(dir, "assets-1.zip"), part([sample.ASSET_ROWS[1]], [["theme.mp3", sample.bytes("fake theme audio")]]));
  writeFileSync(join(dir, "assets-2.zip"), part([sample.ASSET_ROWS[2]], [["slide.png", sample.pngBytes(4, 4)]]));
  writeFileSync(join(dir, "jackpot-members.csv"), sample.csv([["ID", "当選しやすさ"], ["m001", "3"]]));

  const cancelled = await runCli(worker, dir, { args: ["--mode", "replace"], answers: ["n"] });
  assert.equal(cancelled.code, 1);
  assert.match(cancelled.out, /members では人が削除されます/);
  assert.match(cancelled.out, /members: 1 件を削除/);
  assert.match(cancelled.out, /assets: 0 件を削除/);
  assert.equal(worker.state.members.length, 5);

  const result = await runCli(worker, dir, { args: ["--mode", "replace"], answers: [""] });
  assert.equal(result.code, 0, result.out);
  assert.deepEqual(worker.state.members.map((m) => m.id).sort(), ["admin", "admin2", "m001", "m002"]);
  assert.equal((await worker.records.assets()).data.length, 2);
});

test("分割した素材の番号が欠けていれば assets は失敗。ファイルが1つも無ければ終了コード 1", async (t) => {
  const { worker, dir } = await setup(t);
  unlinkSync(join(dir, "assets.zip"));
  writeFileSync(join(dir, "assets-2.zip"), "x");
  const result = await runCli(worker, dir, { args: ["--yes", "--only", "assets"] });
  assert.equal(result.code, 1);
  assert.match(resultLine(result.out, "assets"), /番号が欠けています/);

  const empty = mkdtempSync(join(tmpdir(), "uploader-empty-"));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  worker.calls.length = 0;
  const none = await runCli(worker, empty);
  assert.equal(none.code, 1);
  assert.equal(worker.calls.length, 0);
});

test("config.json の appUrl と mode を読み、引数が優先する。http の外部 URL には何も送らない", async (t) => {
  const { worker, dir } = await setup(t);
  const config = join(dir, "config.json");
  writeFileSync(config, "\ufeff" + JSON.stringify({ appUrl: "http://localhost.example.com", mode: "replace" }));
  const lines = [];
  const code = await lib.runCli(["--config", config, "--dir", dir, "--yes"], { env: {}, print: (l) => lines.push(l), prompter: { interactive: false, ask: async () => null, close() {} } });
  assert.equal(code, 1);
  assert.match(lines.join("\n"), /http:\/\/localhost と http:\/\/127\.0\.0\.1 だけ/);

  const result = await runCli(worker, dir, { args: ["--config", config, "--mode", "upsert", "--yes", "--only", "assets"] });
  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /モード: upsert/);
});

/** ログアウトは1回だけ、ログインで受け取ったトークンを渡して、最後に呼ぶ。 */
function assertLoggedOut(worker) {
  const logouts = worker.callsOf("accounts_logout");
  assert.equal(logouts.length, 1);
  assert.deepEqual(logouts[0].args, { token: lib.TOKEN });
  assert.equal(worker.calls.at(-1), logouts[0]);
}

test("ログインできた実行は、成功でも失敗でも、最後にログアウトする", async (t) => {
  const { worker, dir } = await setup(t);
  assert.equal((await runCli(worker, dir)).code, 0);
  assertLoggedOut(worker);

  worker.calls.length = 0;
  writeFileSync(join(dir, "events.zip"), "壊れたファイル");
  assert.equal((await runCli(worker, dir)).code, 1);
  assertLoggedOut(worker);
});

test("確認でのキャンセル・管理者でない・途中の例外・認証エラーの中止でも、ログアウトする", async (t) => {
  const { worker, dir } = await setup(t);
  const cancelled = await runCli(worker, dir, { args: [], answers: ["n"] });
  assert.match(cancelled.out, /中止しました/);
  assertLoggedOut(worker);

  worker.calls.length = 0;
  worker.state.members.push({ id: "viewer", name: "架空 閲覧者" });
  const viewer = await runCli(worker, dir, { env: { OCTOPUS_ADMIN_ID: "viewer", OCTOPUS_ADMIN_PASSWORD: lib.ADMIN_PASSWORD } });
  assert.equal(viewer.code, 1);
  assert.match(viewer.out, /管理者のアカウント/);
  assertLoggedOut(worker);

  // replace の削除の件数を数える途中の失敗は、実行全体の例外になる
  worker.calls.length = 0;
  worker.setIntercept((c) => (c.name === "octopusScheduler_getScheduleEvents" ? { status: 400, body: "{}" } : undefined));
  const thrown = await runCli(worker, dir, { args: ["--yes", "--mode", "replace"] });
  assert.equal(thrown.code, 1);
  assert.match(thrown.out, /エラー: octopusScheduler_getScheduleEvents/);
  assertLoggedOut(worker);

  worker.calls.length = 0;
  worker.setIntercept((c) => (c.name === "octopusScheduler_getAssetRecord" ? { status: 401 } : undefined));
  const rejected = await runCli(worker, dir);
  assert.equal(rejected.code, 1);
  assert.match(rejected.out, /認証エラーのため、残りの投入を中止しました/);
  assertLoggedOut(worker);
});

test("ログアウトの失敗は、結果と終了コードを変えず、待たない", async (t) => {
  const { worker, dir } = await setup(t);
  const replies = [
    { status: 500 },
    { status: 429, headers: { "Retry-After": "60" } },
    { status: 401 },
    { body: JSON.stringify({ status: "error", message: "Unauthorized", retryable: false }) },
  ];
  for (const reply of replies) {
    worker.calls.length = 0;
    worker.setIntercept((c) => (c.name === "accounts_logout" ? reply : undefined));
    const result = await runCli(worker, dir, { args: ["--yes", "--only", "assets"] });
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /すべて完了しました$/);
    assert.deepEqual(result.sleeps, []);
    assertLoggedOut(worker);
  }
});

test("ログインできなかった実行は、ログアウトを呼ばない", async (t) => {
  const { worker, dir } = await setup(t);
  await runCli(worker, dir, { env: { OCTOPUS_ADMIN_ID: "admin", OCTOPUS_ADMIN_PASSWORD: "wrong-password" } });
  assert.equal(worker.callsOf("accounts_logout").length, 0);
});
