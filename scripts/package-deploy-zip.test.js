// 配布用の軽量 ZIP: 入れるもの・除くもの、そして解凍した状態でウィザードが動くこと。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import { BUILT_FILES } from "./lib/deploy-files.js";
import { NO_GIT_FINGERPRINT, writeDistStamp } from "./lib/dist-stamp.js";
import { collectPackageEntries, isExcluded, PACKAGE_FILES, packageDeployZip } from "./package-deploy-zip.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
let dir;
let source;

const write = (root, path, text = "x\n") => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

/** 実物の配布ファイルと、偽のビルド成果物・混ざってはいけないファイルを持つリポジトリ。 */
before(() => {
  dir = mkdtempSync(join(tmpdir(), "deploy-zip-"));
  source = join(dir, "source");
  for (const path of [...PACKAGE_FILES, "package.json"]) {
    mkdirSync(dirname(join(source, path)), { recursive: true });
    cpSync(join(ROOT, path), join(source, path));
  }
  for (const path of BUILT_FILES) write(source, path);
  writeDistStamp(join(source, "dist"), NO_GIT_FINGERPRINT);
  write(source, "packages/infrastructures/migrations/0001_init.sql");
  for (const path of [
    "dist/gas/server.js",
    "dist/cloudflare/.wrangler/state",
    "dist/cloudflare/node_modules/a.js",
    "dist/cloudflare/.dev.vars",
    "dist/cloudflare/.env.local",
    "wrangler.prod.toml",
    "wrangler.toml",
    ".dev.vars",
    ".env",
    ".tools/node/bin/node",
    "deploy/.tools/upload-data.mjs",
    "deploy/memo.txt",
    "scripts/e2e-local.js",
  ]) {
    write(source, path);
  }
});
after(() => rmSync(dir, { recursive: true, force: true }));

test("除外: 環境固有のファイル・認証情報・取得したツール", () => {
  for (const path of [".git/config", "a/node_modules/x.js", ".wrangler/prod-url", ".tools/node", "wrangler.toml", "wrangler.staging.toml", "a/.dev.vars", ".env", ".env.production", ".clasp.json"]) {
    assert.ok(isExcluded(path), path);
  }
  for (const path of ["wrangler.example.toml", "scripts/lib/wrangler.js", "dist/cloudflare/worker.js", "deploy/lib/ensure-node.sh"]) {
    assert.ok(!isExcluded(path), path);
  }
});

test("入るのは許可したものだけで、package.json は依存の無い ES モジュールの最小構成", () => {
  const entries = collectPackageEntries(source);
  assert.deepEqual(
    Object.keys(entries).sort(),
    [...PACKAGE_FILES, ...BUILT_FILES, "dist/cloudflare/build-info.json", "packages/infrastructures/migrations/0001_init.sql", "package.json"].sort()
  );
  const pkg = JSON.parse(Buffer.from(entries["package.json"]).toString());
  assert.equal(pkg.type, "module");
  assert.deepEqual(Object.keys(pkg), ["name", "version", "private", "type", "engines"]);
});

test("ウィザードと cf-env.js が読み込む・起動するスクリプトがすべて入る", () => {
  const seen = new Set();
  const queue = ["scripts/cf-deploy-wizard.js", "scripts/cf-env.js"];
  while (queue.length > 0) {
    const path = queue.pop();
    if (seen.has(path)) continue;
    seen.add(path);
    const text = readFileSync(join(ROOT, path), "utf8");
    for (const [, specifier] of text.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|^import\s+)"(\.[^"]+)"/gm)) queue.push(posix.join(posix.dirname(path), specifier));
    // 子プロセスで起動するもの
    for (const [, script] of text.matchAll(/join\(ROOT, "(scripts\/[^"]+\.js)"\)/g)) queue.push(script);
  }
  assert.ok(seen.has("scripts/lib/npm-cli.js"));
  assert.deepEqual([...seen].filter((path) => !PACKAGE_FILES.includes(path)), []);
  // Cloudflare の環境にサンプルデータは入れないので、シード用のスクリプトは配らない
  assert.deepEqual(PACKAGE_FILES.filter((path) => /seed-|qr-login-url/.test(path)), []);
});

test("ビルドしていなければ作らない", () => {
  const empty = join(dir, "empty");
  mkdirSync(empty);
  assert.throws(() => packageDeployZip(empty, { fingerprint: null }), /npm run build/);
});

test("git も node_modules も無いフォルダに解凍して、--help と --check-only が動く", () => {
  const { path } = packageDeployZip(source, { fingerprint: null });
  const out = join(dir, "unzipped フォルダ");
  for (const [name, bytes] of Object.entries(unzipSync(new Uint8Array(readFileSync(path))))) {
    mkdirSync(dirname(join(out, name)), { recursive: true });
    writeFileSync(join(out, name), bytes);
  }
  assert.ok(!existsSync(join(out, ".git")));
  const env = { ...process.env, OCTOPUS_FORCE_PORTABLE_NODE: "" };
  const help = execFileSync(process.execPath, ["scripts/cf-deploy-wizard.js", "--help"], { cwd: out, env, encoding: "utf8" });
  assert.match(help, /--check-only/);
  if (process.platform !== "win32") {
    const checked = execFileSync("bash", ["deploy/setup-cloudflare.sh", "--no-pause", "--check-only"], { cwd: out, env, encoding: "utf8" });
    assert.match(checked, /ビルド済みの一式が揃っています/);
  }
  // cf-env.js も依存なしで読み込める
  execFileSync(process.execPath, ["--input-type=module", "-e", 'await import("./scripts/cf-env.js")'], { cwd: out, env });
});
