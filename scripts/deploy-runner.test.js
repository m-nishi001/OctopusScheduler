// deploy/runner/deploy-runner.sh を、偽の /tools/ を配るローカルサーバーで動かす(外部には接続しない)。
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const RUNNER = fileURLToPath(new URL("../deploy/runner/deploy-runner.sh", import.meta.url));
const skip = platform() === "win32" ? "Windows では deploy-runner.ps1 を使う" : false;
const real = (path) => readFileSync(new URL(`../deploy/lib/${path}`, import.meta.url));
/** 受け取った引数を表示して、決まった終了コードで終わる偽のアップローダー。 */
const FAKE_UPLOADER = "console.log(JSON.stringify(process.argv.slice(2)));\nprocess.exitCode = 7;\n";

let dir;
let server;
let url;
let requests;
let served;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "deploy runner "));
  server = createServer((request, response) => {
    requests.push(request.url);
    const body = served[request.url];
    if (body === undefined) return void response.writeHead(404).end("not found");
    if (typeof body === "object" && body.location) return void response.writeHead(302, { location: body.location }).end();
    response.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  requests = [];
  served = {
    "/tools/ensure-node.sh": real("ensure-node.sh"),
    "/tools/node-version.txt": real("node-version.txt"),
    "/tools/upload-data.mjs": FAKE_UPLOADER,
  };
});

const run = (args, env) =>
  new Promise((resolve) => {
    execFile("bash", [RUNNER, ...args], { env: { ...process.env, ...env }, timeout: 60_000 }, (error, stdout, stderr) =>
      resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr })
    );
  });
const folders = (name) => {
  const data = join(dir, name, "出力 フォルダ");
  const deploy = join(data, "deploy");
  mkdirSync(deploy, { recursive: true });
  return { OCTOPUS_APP_URL: url, OCTOPUS_DEPLOY_DIR: deploy, OCTOPUS_DATA_DIR: data };
};

test("tools を取得してアップローダーを起動し、引数を末尾に渡して終了コードを返す", { skip }, async () => {
  const env = folders("ok");
  mkdirSync(join(env.OCTOPUS_DEPLOY_DIR, ".tools"));
  writeFileSync(join(env.OCTOPUS_DEPLOY_DIR, ".tools", "upload-data.mjs"), "古い内容"); // 毎回上書きする
  const result = await run(["--yes", "--only", "members,quizzes", "a b"], env);
  assert.equal(result.code, 7, result.stdout + result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [
    "--url",
    url,
    "--dir",
    env.OCTOPUS_DATA_DIR,
    "--config",
    join(env.OCTOPUS_DEPLOY_DIR, "config.json"),
    "--yes",
    "--only",
    "members,quizzes",
    "a b",
  ]);
  assert.deepEqual(requests, ["/tools/ensure-node.sh", "/tools/node-version.txt", "/tools/upload-data.mjs"]);
});

test("引数が無くても動く", { skip }, async () => {
  const result = await run([], folders("no-args"));
  assert.equal(result.code, 7, result.stderr);
  assert.equal(JSON.parse(result.stdout).length, 6);
});

test("使えない URL は、何も取得せずに拒否する", { skip }, async () => {
  const bad = [
    "http://example.com",
    "http://localhost.example.com",
    "http://user@localhost",
    "https://user@app.example.com",
    "ftp://localhost",
    "app.example.com",
    "https://",
    "http://127.0.0.1.example.com:80",
  ];
  for (const appUrl of bad) {
    const result = await run([], { ...folders("bad"), OCTOPUS_APP_URL: appUrl });
    assert.equal(result.code, 1, appUrl);
    assert.match(result.stderr, /アプリの URL が使えません/, appUrl);
  }
  assert.deepEqual(requests, []);
});

test("取得の失敗とリダイレクトは、日本語で表示して終了コード 1", { skip }, async () => {
  for (const broken of [undefined, { location: "/elsewhere" }]) {
    requests = [];
    served["/tools/upload-data.mjs"] = broken;
    const result = await run([], folders("missing"));
    assert.equal(result.code, 1);
    assert.match(result.stderr, /upload-data\.mjs を取得できませんでした/);
    assert.ok(!requests.includes("/elsewhere"));
  }
});

test("必要な環境変数が無ければ終了コード 1", { skip }, async () => {
  const result = await run([], { ...folders("no-env"), OCTOPUS_DATA_DIR: "" });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /OCTOPUS_DATA_DIR/);
});
