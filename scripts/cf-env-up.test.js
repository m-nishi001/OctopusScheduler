// `cf-env.js <env> up` を丸ごと動かし、管理者パスワードの Worker Secret の扱いを確かめる。
// 一時フォルダに scripts/ を写し、wrangler を偽物に差し替える(Cloudflare には接続しない)。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { NO_GIT_FINGERPRINT, writeDistStamp } from "./lib/dist-stamp.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PASSWORD_SECRET = "OCTOPUS_BOOTSTRAP_ADMIN_PASSWORD";
const ID_SECRET = "OCTOPUS_BOOTSTRAP_ADMIN_ID";

/**
 * 偽の wrangler。状態(作ったリソース・Secret・実行したコマンド)を state.json に持つ。
 * state.fail に { "<コマンドの先頭>": { times, message } } を入れると、そのコマンドを失敗させる。
 * `secret list` の出力形式は wrangler 4 の既定(--format json)に合わせる。
 */
const FAKE_WRANGLER = `
const fs = require("node:fs");
const path = require("node:path");
const file = path.join(__dirname, "..", "state.json");
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
const line = args.join(" ");
const save = () => fs.writeFileSync(file, JSON.stringify(state));
const die = (message) => { save(); process.stderr.write(message + "\\n"); process.exit(1); };
state.log.push(line);
for (const [prefix, rule] of Object.entries(state.fail)) {
  if (line.startsWith(prefix) && rule.times > 0) { rule.times--; die(rule.message); }
}
if (line === "d1 list --json") console.log(JSON.stringify(state.d1.map((name) => ({ name, uuid: "uuid-" + name }))));
else if (line.startsWith("d1 create ")) state.d1.push(args[2]);
else if (line === "r2 bucket list") console.log(state.r2.map((name) => "name:  " + name).join("\\n"));
else if (line.startsWith("r2 bucket create ")) state.r2.push(args[3]);
else if (line.startsWith("deploy ")) { state.worker = true; console.log("  https://app.example-sub.workers.dev"); }
else if (line.startsWith("secret list ")) {
  if (!state.worker) die('Worker "x" not found.');
  console.log(state.listOutput ?? JSON.stringify(Object.keys(state.secrets).map((name) => ({ name, type: "secret_text" })), null, "  "));
} else if (line.startsWith("secret put ")) state.secrets[args[2]] = fs.readFileSync(0, "utf8");
save();
`;

const dirs = [];
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** 偽の wrangler と偽のビルド成果物を持つ、使い捨てのフォルダ。 */
function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), "cf-env-up-"));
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
  const stateFile = join(dir, "node_modules/wrangler/state.json");
  writeFileSync(stateFile, JSON.stringify({ d1: [], r2: [], secrets: {}, worker: false, fail: {}, log: [] }));
  const read = () => JSON.parse(readFileSync(stateFile, "utf8"));
  return {
    read,
    change: (patch) => writeFileSync(stateFile, JSON.stringify({ ...read(), ...patch })),
    up(args, vars = {}) {
      const env = { ...process.env, [PASSWORD_SECRET]: "", [ID_SECRET]: "", OCTOPUS_DOMAIN_PROD: "", OCTOPUS_DOMAIN_STAGING: "", ...vars };
      const result = spawnSync(process.execPath, ["scripts/cf-env.js", ...args], { cwd: dir, env, encoding: "utf8", timeout: 60_000 });
      return { code: result.status, output: result.stdout + result.stderr };
    },
  };
}
const puts = (state) => state.log.filter((line) => line.startsWith("secret put "));
const ENVIRONMENT_ARGS = [
  ["prod", "up"],
  ["staging", "up", "--no-seed"],
];

for (const args of ENVIRONMENT_ARGS) {
  const name = args[0];

  test(`${name}: D1/R2 を作ったあとに失敗しても、再実行で管理者パスワードの Secret を登録する`, () => {
    const box = sandbox();
    box.change({ fail: { "deploy ": { times: 1, message: "You need to register a workers.dev subdomain" } } });
    const first = box.up(args, { [PASSWORD_SECRET]: "first-password" });
    assert.notEqual(first.code, 0, first.output);
    assert.equal(box.read().d1.length, 1);
    assert.equal(box.read().r2.length, 1);

    const second = box.up(args, { [PASSWORD_SECRET]: "second-password" });
    assert.equal(second.code, 0, second.output);
    assert.equal(box.read().secrets[PASSWORD_SECRET], "second-password");
  });

  test(`${name}: 登録済みの Secret は上書きしない`, () => {
    const box = sandbox();
    assert.equal(box.up(args, { [PASSWORD_SECRET]: "first-password" }).code, 0);
    const again = box.up(args, { [PASSWORD_SECRET]: "second-password", [ID_SECRET]: "other-admin" });
    assert.equal(again.code, 0, again.output);
    assert.deepEqual(box.read().secrets, { [PASSWORD_SECRET]: "first-password" });
    assert.equal(puts(box.read()).length, 1);
    assert.match(again.output, /変更していません/);
  });
}

test("Secret の有無を確認できなければ、登録せずに案内して止まる", () => {
  for (const broken of [{ fail: { "secret list ": { times: 9, message: "fetch failed" } } }, { listOutput: "unexpected" }, { listOutput: '{"result":[]}' }, { listOutput: '[{"type":"secret_text"}]' }]) {
    const box = sandbox();
    box.change(broken);
    const result = box.up(["prod", "up"], { [PASSWORD_SECRET]: "first-password" });
    assert.equal(result.code, 1, result.output);
    assert.deepEqual(puts(box.read()), []);
    assert.match(result.output, /確認できなかったため、登録していません/);
    assert.match(result.output, /もう一度実行してください/);
    assert.doesNotMatch(result.output, /起動完了/);
  }
});

test("管理者 ID の指定は、パスワードより先に登録する(途中で失敗しても再実行で揃う)", () => {
  const box = sandbox();
  const vars = { [PASSWORD_SECRET]: "first-password", [ID_SECRET]: "owner" };
  box.change({ fail: { [`secret put ${PASSWORD_SECRET}`]: { times: 1, message: "fetch failed" } } });
  assert.notEqual(box.up(["prod", "up"], vars).code, 0);
  assert.equal(box.up(["prod", "up"], vars).code, 0);
  assert.deepEqual(box.read().secrets, { [ID_SECRET]: "owner", [PASSWORD_SECRET]: "first-password" });
});

test("パスワードを自動生成する環境では、登録しなかった値を表示しない", () => {
  const box = sandbox();
  const first = box.up(["staging", "up", "--no-seed"]);
  assert.equal(first.code, 0, first.output);
  assert.ok(first.output.includes(box.read().secrets[PASSWORD_SECRET]));
  const again = box.up(["staging", "up", "--no-seed"]);
  assert.equal(again.code, 0, again.output);
  assert.doesNotMatch(again.output, /今回ランダムに生成/);
});
