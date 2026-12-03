// ブラウザ用の window.OctopusSheetUploader(sheet-uploader.js)を、偽の fetch と偽の Worker で確かめる。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSheetUploader } from "../build-uploader.mjs";
import { loadUploader } from "./testing/load.js";
import * as sample from "./testing/sample-data.js";

let dir;
let lib;
let code;
before(async () => {
  dir = mkdtempSync(join(tmpdir(), "sheet-uploader-"));
  const { outfile, size } = await buildSheetUploader({ outfile: join(dir, "sheet-uploader.js") });
  assert.ok(size < 500 * 1024);
  code = readFileSync(outfile, "utf8");
  lib = await loadUploader(["./testing/fake-worker"]);
});
after(() => rmSync(dir, { recursive: true, force: true }));

/** 配るファイルそのものを、window 相当のオブジェクトへ読み込む。 */
const load = () => {
  (0, eval)(code);
  return globalThis.OctopusSheetUploader;
};

/** 偽の fetch。呼ばれた (URL, init) を記録し、`reply` で応える。 */
function fakeFetch(reply) {
  const seen = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), init });
    return reply(String(url), init);
  };
  return { seen, restore: () => (globalThis.fetch = original) };
}
const rpcOf = (call) => JSON.parse(call.init.body);
const ok = (data) => new Response(JSON.stringify({ status: "success", data }), { status: 200 });

test("existsBlobs: 500 件ずつ問い合わせ、欠けているハッシュだけを返す", async (t) => {
  const uploader = load();
  const hashes = Array.from({ length: 1200 }, (_, i) => i.toString(16).padStart(32, "0"));
  const f = fakeFetch((_url, init) => ok({ existing: JSON.parse(init.body).args.args.hashes.filter((h) => Number.parseInt(h, 16) % 2 === 0) }));
  t.after(f.restore);
  const missing = await uploader.existsBlobs("https://app.example/", "tok", "jackpot-game", hashes);
  assert.deepEqual(f.seen.map((c) => rpcOf(c).args.args.hashes.length), [500, 500, 200]);
  assert.equal(rpcOf(f.seen[0]).name, "jackpotGame_existsBlobs");
  assert.deepEqual(missing, hashes.filter((h) => Number.parseInt(h, 16) % 2 === 1));
});

test("putBlob: PUT /blobs/<module>/<hash> に Bearer でバイナリのまま送る", async (t) => {
  const uploader = load();
  const f = fakeFetch(() => new Response("", { status: 200 }));
  t.after(f.restore);
  await uploader.putBlob("https://app.example", "tok", "quiz-game", "ab".repeat(16), new Uint8Array([1, 2, 3]), "audio/mpeg");
  const [call] = f.seen;
  assert.equal(call.url, `https://app.example/blobs/quiz-game/${"ab".repeat(16)}`);
  assert.equal(call.init.method, "PUT");
  assert.equal(call.init.headers.Authorization, "Bearer tok");
  assert.equal(call.init.headers["Content-Type"], "audio/mpeg");
  assert.deepEqual([...call.init.body], [1, 2, 3]);
});

test("401 は status === 401 で reject する", async (t) => {
  const uploader = load();
  const f = fakeFetch(() => new Response("no", { status: 401 }));
  t.after(f.restore);
  await assert.rejects(uploader.putBlob("https://app.example", "bad", "quiz-game", "ab".repeat(16), new Uint8Array(1), "audio/mpeg"), (e) => e.status === 401);
  await assert.rejects(uploader.existsBlobs("https://app.example", "bad", "quiz-game", ["ab".repeat(16)]), (e) => e.status === 401 && /401/.test(e.message));
});

test("login: パスワードだけで token を得る", async (t) => {
  const uploader = load();
  const f = fakeFetch(() => ok({ token: "t-1", member: { id: "admin", name: "管理者", isAdmin: true } }));
  t.after(f.restore);
  assert.deepEqual(await uploader.login("https://app.example", "pw"), { token: "t-1" });
  assert.deepEqual(rpcOf(f.seen[0]), { name: "accounts_login", args: { id: "admin", password: "pw" } });
});

test("login: ID かパスワードが違うときも status === 401 で reject する", async (t) => {
  const uploader = load();
  const f = fakeFetch(() => new Response(JSON.stringify({ status: "error", message: "Invalid id or password", retryable: false }), { status: 200 }));
  t.after(f.restore);
  await assert.rejects(uploader.login("https://app.example", "wrong"), (e) => e.status === 401 && /401/.test(e.message));
});

test("importCategories: 決まった順に取り込み、最後に通知を1回だけ送る", async (t) => {
  const uploader = load();
  const worker = await lib.startFakeWorker();
  t.after(() => worker.close());
  worker.setIntercept((call) => (call.name === "sessionHub_notifyDataUpdated" ? { body: JSON.stringify({ status: "success", data: null }) } : undefined));
  // 素材は先に PUT しておく(import には、そのハッシュの目印だけを渡す)
  const hashOf = async (b) => Buffer.from(await crypto.subtle.digest("SHA-256", b)).subarray(0, 16).toString("hex");
  const quizBytes = new TextEncoder().encode("quiz audio");
  const prizeBytes = new TextEncoder().encode("prize image");
  const uploaded = { quiz: await hashOf(quizBytes), prize: await hashOf(prizeBytes) };
  await uploader.putBlob(worker.url, lib.TOKEN, "quiz-game", uploaded.quiz, quizBytes, "audio/mpeg");
  await uploader.putBlob(worker.url, lib.TOKEN, "jackpot-game", uploaded.prize, prizeBytes, "image/png");
  const media = (name, mimeType, sha256) => ({ [name]: { sha256, module: "x", kind: "audio", mimeType, size: 10 } });
  const progress = [];
  const result = await uploader.importCategories(
    worker.url,
    lib.TOKEN,
    {
      categories: [
        { name: "quizzes", csvFiles: [{ name: "quizzes.csv", content: sample.csv(sample.QUIZ_ROWS) }], media: media("quiz.mp3", "audio/mpeg", uploaded.quiz) },
        { name: "prizes", csvFiles: [{ name: "prizes.csv", content: sample.csv(sample.PRIZE_ROWS) }], media: media("prize-a.png", "image/png", uploaded.prize) },
      ],
    },
    (p) => progress.push(p)
  );
  assert.deepEqual(result, { ok: true, updatedCategories: ["prizes", "quizzes"], notified: true });
  const names = worker.calls.map((c) => c.name);
  assert.ok(names.indexOf("jackpotGame_saveRecord") < names.indexOf("quizGame_saveRecord"));
  assert.equal(names.at(-1), "sessionHub_notifyDataUpdated");
  assert.equal(names.filter((n) => n === "sessionHub_notifyDataUpdated").length, 1);
  assert.ok(progress.length > 0);
  assert.deepEqual(worker.callsOf("sessionHub_notifyDataUpdated")[0].args, { categories: ["prizes", "quizzes"] });
  // 保存された参照は、中身なしの目印ではなく、PUT 済みの素材のハッシュ(空の中身のハッシュではない)
  const stored = JSON.stringify(await worker.records.quiz());
  assert.ok(stored.includes(uploaded.quiz));
  assert.ok(!stored.includes("e3b0c44298fc1c149afbf4c8996fb924"));
});

test("メンバー写真: putBlob(accounts) は RPC にデータ URL で送り、名簿はそのハッシュを持つ(再変換しない)", async (t) => {
  const uploader = load();
  const worker = await lib.startFakeWorker();
  t.after(() => worker.close());
  worker.setIntercept((call) => (call.name === "sessionHub_notifyDataUpdated" ? { body: JSON.stringify({ status: "success", data: null }) } : undefined));
  const png = sample.pngBytes(4, 4);
  const full = Buffer.from(await crypto.subtle.digest("SHA-256", png)).subarray(0, 16).toString("hex");
  const photoHash = full.slice(0, 16);
  assert.deepEqual(await uploader.existsBlobs(worker.url, lib.TOKEN, "accounts", [full]), [full]);
  await uploader.putBlob(worker.url, lib.TOKEN, "accounts", full, png, "");
  const [put] = worker.callsOf("accounts_putMemberPhoto");
  assert.equal(put.args.hash, photoHash);
  assert.equal(put.args.dataUrl, `data:image/png;base64,${Buffer.from(png).toString("base64")}`);
  assert.deepEqual(await uploader.existsBlobs(worker.url, lib.TOKEN, "accounts", [full]), []);
  await uploader.importCategories(worker.url, lib.TOKEN, {
    categories: [
      {
        name: "members",
        csvFiles: [{ name: "members.csv", content: sample.csv(sample.MEMBER_ROWS) }],
        media: { "m001.png": { sha256: full, module: "accounts", kind: "photo", mimeType: "image/png" } },
      },
    ],
  });
  assert.equal(worker.state.members.find((m) => m.id === "m001").photo, photoHash);
  assert.equal(worker.callsOf("accounts_putMemberPhoto").length, 1);
});
