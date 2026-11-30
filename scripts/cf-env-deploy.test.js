// `cf-env.js <env> deploy` を丸ごと動かし、管理者パスワードの Worker Secret の扱いを確かめる。
// 一時フォルダに scripts/ を写し、wrangler を偽物に差し替える(Cloudflare には接続しない)。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { NO_GIT_FINGERPRINT, writeDistStamp } from "./lib/dist-stamp.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PASSWORD_SECRET = "OCTOPUS_BOOTSTRAP_ADMIN_PASSWORD";

/** 偽の wrangler が残した記録(起動順)から、今の状態を組み立てる。偽の wrangler の中にも埋め込む。 */
function replay(records) {
  const state = { d1: [], r2: [], secrets: {}, worker: false, log: [], failed: [] };
  for (const record of records) {
    state.log.push(record.line);
    if (record.failed !== undefined) state.failed.push(record.failed);
    if (record.d1) state.d1.push(record.d1);
    if (record.r2) state.r2.push(record.r2);
    if (record.worker) state.worker = true;
    if (record.secret) state.secrets[record.secret[0]] = record.secret[1];
  }
  return state;
}

function readRecords(fs, path, dir) {
  return fs.readdirSync(dir).filter((name) => name.endsWith(".json")).sort().map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")));
}

/**
 * 偽の wrangler。cf-env.js は複数の wrangler を並列に起動するので、1つのファイルを読んで書き戻すことはしない
 * (書きかけを読んだり、ほかのプロセスの更新を消したりする)。1回の起動につき記録を1ファイル、rename で追加し、
 * 状態は記録から組み立てる。config.json はテストだけが、wrangler が動いていない間に書く。
 * config.fail に { "<コマンドの先頭>": { times, message } } を入れると、そのコマンドを失敗させる。
 * config.slow に { command, after } を入れると、command は after の記録が出てから、しばらくして終わる。
 * `secret list` の出力形式は wrangler 4 の既定(--format json)に合わせる。
 */
const FAKE_WRANGLER = `
const fs = require("node:fs");
const path = require("node:path");
${replay}
${readRecords}
const root = path.join(__dirname, "..");
const events = path.join(root, "events");
const config = JSON.parse(fs.readFileSync(path.join(root, "config.json"), "utf8"));
const current = () => replay(readRecords(fs, path, events));
const args = process.argv.slice(2);
const line = args.join(" ");
const record = (effect = {}) => {
  const name = path.join(events, String(process.hrtime.bigint()).padStart(20, "0") + "-" + process.pid);
  fs.writeFileSync(name + ".tmp", JSON.stringify({ line, ...effect }));
  fs.renameSync(name + ".tmp", name + ".json");
};
const die = (message, effect) => { record(effect); process.stderr.write(message + "\\n"); process.exit(1); };
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
if (config.slow && line.startsWith(config.slow.command)) {
  while (!current().log.some((done) => done.startsWith(config.slow.after))) pause(10);
  pause(2000);
}
const state = current();
for (const [prefix, rule] of Object.entries(config.fail)) {
  if (line.startsWith(prefix) && state.failed.filter((done) => done === prefix).length < rule.times) die(rule.message, { failed: prefix });
}
let effect = {};
if (line === "d1 list --json") console.log(JSON.stringify(state.d1.map((name) => ({ name, uuid: "uuid-" + name }))));
else if (line.startsWith("d1 create ")) effect = { d1: args[2] };
else if (line === "r2 bucket list") console.log(state.r2.map((name) => "name:  " + name).join("\\n"));
else if (line.startsWith("r2 bucket create ")) effect = { r2: args[3] };
else if (line.startsWith("deploy ")) { effect = { worker: true }; console.log("  https://app.example-sub.workers.dev"); }
else if (line.startsWith("secret list ")) {
  if (!state.worker) die('Worker "x" not found.');
  console.log(config.listOutput ?? JSON.stringify(Object.keys(state.secrets).map((name) => ({ name, type: "secret_text" })), null, "  "));
} else if (line.startsWith("secret put ")) effect = { secret: [args[2], fs.readFileSync(0, "utf8")] };
record(effect);
`;

const dirs = [];
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** 偽の wrangler と偽のビルド成果物を持つ、使い捨てのフォルダ。 */
function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), "cf-env-deploy-"));
  dirs.push(dir);
  const write = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  cpSync(join(ROOT, "scripts"), join(dir, "scripts"), { recursive: true, filter: (path) => !path.endsWith(".test.js") });
  cpSync(join(ROOT, "wrangler.example.toml"), join(dir, "wrangler.example.toml"));
  write("package.json", '{"type":"module"}');
  write("dist/cloudflare/worker.js", "x");
  write("dist/cloudflare/assets/index.html", "x");
  writeDistStamp(join(dir, "dist"), NO_GIT_FINGERPRINT);
  write("node_modules/wrangler/package.json", '{"name":"wrangler","exports":{"./package.json":"./package.json"}}');
  write("node_modules/wrangler/bin/wrangler.js", FAKE_WRANGLER);
  const fake = join(dir, "node_modules/wrangler");
  mkdirSync(join(fake, "events"));
  const configFile = join(fake, "config.json");
  writeFileSync(configFile, JSON.stringify({ fail: {} }));
  return {
    read: () => replay(readRecords({ readdirSync, readFileSync }, { join }, join(fake, "events"))),
    change: (patch) => writeFileSync(configFile, JSON.stringify({ ...JSON.parse(readFileSync(configFile, "utf8")), ...patch })),
    deploy(name) {
      const env = { ...process.env, OCTOPUS_DOMAIN_DEV: "", OCTOPUS_DOMAIN_PROD: "", OCTOPUS_DOMAIN_STAGING: "" };
      const args = [name, "deploy"];
      const result = spawnSync(process.execPath, ["scripts/cf-env.js", ...args], { cwd: dir, env, encoding: "utf8", timeout: 60_000 });
      return { code: result.status, output: result.stdout + result.stderr };
    },
  };
}
const puts = (state) => state.log.filter((line) => line.startsWith("secret put "));
/** 出力の最後の空でない行。 */
const tail = (output, count) => output.trimEnd().split("\n").slice(-count);

for (const name of ["dev", "staging", "prod"]) {
  test(`${name}: 初回は採番したパスワードを登録し、最後に URL / ID / Password を出す`, () => {
    const box = sandbox();
    const result = box.deploy(name);
    assert.equal(result.code, 0, result.output);
    const password = box.read().secrets[PASSWORD_SECRET];
    assert.match(password, /^[A-Za-z0-9]{20}$/);
    assert.deepEqual(Object.keys(box.read().secrets), [PASSWORD_SECRET]);
    assert.deepEqual(tail(result.output, 4).slice(0, 3), ["URL: https://app.example-sub.workers.dev", "ID: admin", `Password: ${password}`]);
    assert.match(tail(result.output, 1)[0], /再表示されません/);
  });

  test(`${name}: 登録済みの Secret は上書きせず、パスワードを表示しない`, () => {
    const box = sandbox();
    assert.equal(box.deploy(name).code, 0);
    const password = box.read().secrets[PASSWORD_SECRET];
    const again = box.deploy(name);
    assert.equal(again.code, 0, again.output);
    assert.equal(box.read().secrets[PASSWORD_SECRET], password);
    assert.equal(puts(box.read()).length, 1);
    assert.deepEqual(tail(again.output, 3), ["URL: https://app.example-sub.workers.dev", "ID: admin", "Password: (設定済み・変更なし)"]);
    assert.ok(!again.output.includes(password));
  });
}

test("D1/R2 を作ったあとに失敗しても、再実行で管理者パスワードの Secret を登録する", () => {
  const box = sandbox();
  box.change({ fail: { "deploy ": { times: 1, message: "You need to register a workers.dev subdomain" } } });
  const first = box.deploy("prod");
  assert.notEqual(first.code, 0, first.output);
  assert.equal(box.read().d1.length, 1);
  assert.equal(box.read().r2.length, 1);

  const second = box.deploy("prod");
  assert.equal(second.code, 0, second.output);
  assert.ok(second.output.includes(`Password: ${box.read().secrets[PASSWORD_SECRET]}`));
});

test("Secret の登録に失敗したら、登録できなかった値を表示せず、再実行で登録する", () => {
  const box = sandbox();
  box.change({ fail: { [`secret put ${PASSWORD_SECRET}`]: { times: 1, message: "fetch failed" } } });
  const first = box.deploy("prod");
  assert.notEqual(first.code, 0, first.output);
  assert.doesNotMatch(first.output, /Password:/);
  const second = box.deploy("prod");
  assert.equal(second.code, 0, second.output);
  assert.ok(second.output.includes(`Password: ${box.read().secrets[PASSWORD_SECRET]}`));
});

test("並列の処理の1つが失敗しても、ほかの処理が終わるまで終了しない(wrangler を動かしたまま残さない)", () => {
  const box = sandbox();
  box.change({
    fail: { "deploy ": { times: 1, message: "You need to register a workers.dev subdomain" } },
    slow: { command: "d1 migrations apply ", after: "deploy " },
  });
  const result = box.deploy("prod");
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /register a workers\.dev subdomain/);
  assert.ok(box.read().log.some((line) => line.startsWith("d1 migrations apply ")), box.read().log.join("\n"));
});

test("Secret の有無を確認できなければ、登録せずに案内して止まる", () => {
  for (const broken of [{ fail: { "secret list ": { times: 9, message: "fetch failed" } } }, { listOutput: "unexpected" }, { listOutput: '{"result":[]}' }, { listOutput: '[{"type":"secret_text"}]' }]) {
    const box = sandbox();
    box.change(broken);
    const result = box.deploy("prod");
    assert.equal(result.code, 1, result.output);
    assert.deepEqual(puts(box.read()), []);
    assert.match(result.output, /確認できなかったため、登録していません/);
    assert.match(result.output, /もう一度実行してください/);
    assert.doesNotMatch(result.output, /ID: admin/);
  }
});
