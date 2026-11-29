// deploy/lib/ensure-node.sh を、ローカルの HTTP サーバーに置いた偽の配布物で動かす(外部には接続しない)。
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { arch, platform, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../deploy/lib/ensure-node.sh", import.meta.url));
const VERSION = readFileSync(new URL("../deploy/lib/node-version.txt", import.meta.url), "utf8").trim();
const NAME = `node-v${VERSION}-${platform() === "darwin" ? "darwin" : "linux"}-${arch() === "arm64" ? "arm64" : "x64"}`;
const ARCHIVE = `${NAME}.tar.gz`;
const skip = platform() === "win32" ? "Windows では ensure-node.ps1 を使う" : false;

let dir;
let server;
let base;
let archive;
let sums;
let requests;
let redirect;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "ensure node "));
  mkdirSync(join(dir, "dist-src", NAME, "bin"), { recursive: true });
  writeFileSync(join(dir, "dist-src", NAME, "bin", "node"), `#!/bin/sh\necho v${VERSION}\n`);
  chmodSync(join(dir, "dist-src", NAME, "bin", "node"), 0o755);
  execFileSync("tar", ["-czf", join(dir, ARCHIVE), "-C", join(dir, "dist-src"), NAME]);
  archive = readFileSync(join(dir, ARCHIVE));
  server = createServer((request, response) => {
    requests.push(request.url);
    if (redirect) return void response.writeHead(302, { location: `${base}/elsewhere` }).end();
    if (request.url === `/v${VERSION}/SHASUMS256.txt`) return void response.end(sums);
    if (request.url === `/v${VERSION}/${ARCHIVE}`) return void response.end(archive);
    response.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  requests = [];
  redirect = false;
  const hash = createHash("sha256").update(archive).digest("hex");
  // 似た名前の行は使わない(ファイル名の完全一致)
  sums = `${"0".repeat(64)}  ${ARCHIVE}.sig\n${hash}  ${ARCHIVE}\n`;
});

/** 同じプロセスの偽サーバーが応えられるように、非同期で実行する。 */
const ensureNode = (tools, env = {}) =>
  new Promise((resolve) => {
    execFile(
      "bash",
      ["-c", '. "$1" && ensure_node "$2"', "bash", SCRIPT, tools],
      { env: { ...process.env, OCTOPUS_FORCE_PORTABLE_NODE: "1", OCTOPUS_NODE_DIST_BASE: base, ...env }, timeout: 60_000 },
      (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr })
    );
  });
const toolsDir = (name) => join(dir, name, "tools");
/** 失敗したら、取得済みと見なされるものも、取りかけのファイルも残さない。 */
const assertNothingInstalled = (tools) => assert.deepEqual(existsSync(tools) ? readdirSync(tools) : [], []);

test("取得して照合し、node の絶対パスを1行だけ返す。2回目は取得しない", { skip }, async () => {
  const tools = toolsDir("success");
  const first = await ensureNode(tools);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(first.stdout, `${join(tools, "node", "bin", "node")}\n`);
  assert.match(first.stderr, /取得しています/);
  assert.deepEqual(readdirSync(tools), ["node"]);

  requests = [];
  const second = await ensureNode(tools);
  assert.equal(second.stdout, first.stdout);
  assert.deepEqual(requests, []);
});

test("SHA256 が一致しなければ失敗して何も残さない", { skip }, async () => {
  const tools = toolsDir("mismatch");
  sums = `${"0".repeat(64)}  ${ARCHIVE}\n`;
  const result = await ensureNode(tools);
  assert.notEqual(result.code, 0);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /一致しません/);
  assertNothingInstalled(tools);
});

test("SHASUMS256.txt に行が無ければ失敗して何も残さない", { skip }, async () => {
  const tools = toolsDir("no-line");
  sums = `${"0".repeat(64)}  ${ARCHIVE}.sig\n`;
  const result = await ensureNode(tools);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /行がありません/);
  assertNothingInstalled(tools);
});

test("リダイレクトは追わない", { skip }, async () => {
  redirect = true;
  const result = await ensureNode(toolsDir("redirect"));
  assert.notEqual(result.code, 0);
  assert.equal(requests.length, 1);
});

test("取得元は https か、このパソコン上の http だけ", { skip }, async () => {
  for (const bad of ["http://example.com/dist", "http://localhost.example.com/dist", "http://user@127.0.0.1/dist", "ftp://localhost/dist"]) {
    const result = await ensureNode(toolsDir("bad-base"), { OCTOPUS_NODE_DIST_BASE: bad });
    assert.notEqual(result.code, 0, bad);
    assert.match(result.stderr, /https の URL/, bad);
  }
});

test("システムの node が必要な版以上なら、それを使う", { skip }, async () => {
  const result = await ensureNode(toolsDir("system"), { OCTOPUS_FORCE_PORTABLE_NODE: "", PATH: `${join(dir, "dist-src", NAME, "bin")}:${process.env.PATH}` });
  assert.equal(result.stdout, `${join(dir, "dist-src", NAME, "bin", "node")}\n`);
  assert.deepEqual(requests, []);
});
