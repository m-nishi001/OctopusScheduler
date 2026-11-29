#!/usr/bin/env node
/**
 * 共有フォルダで配る、ビルド済みの軽量 ZIP(deploy-bundle/octopus-scheduler-deploy.zip)を作る。事前に `npm run build` が必要。
 *
 * 受け取った PC では解凍して deploy/setup-cloudflare を実行する(git も npm の依存も要らない。中ではビルドできない)。
 * 入れるものは下の許可リストで決める。許可したフォルダの中でも、環境固有のファイルや認証情報は除く。
 */
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync } from "fflate";
import { BUILT_FILES, TOOL_SOURCES } from "./lib/deploy-files.js";
import { assertDistReady, tryCurrentFingerprint } from "./lib/dist-stamp.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const ZIP_PATH = "deploy-bundle/octopus-scheduler-deploy.zip";

/** 中身をすべて入れるフォルダ。 */
export const PACKAGE_DIRS = Object.freeze(["dist/cloudflare", "packages/infrastructures/migrations"]);

/** 1つずつ指定して入れるファイル。scripts/ は、ウィザードと cf-env.js が読み込む・起動するもの(テストで確認する)。 */
export const PACKAGE_FILES = Object.freeze([
  "LICENSE",
  "wrangler.example.toml",
  "deploy/setup-cloudflare.bat",
  "deploy/setup-cloudflare.ps1",
  "deploy/setup-cloudflare.sh",
  ...Object.values(TOOL_SOURCES),
  "scripts/cf-deploy-wizard.js",
  "scripts/cf-env.js",
  "scripts/setup-cloudflare.js",
  "scripts/teardown-cloudflare.js",
  "scripts/seed-session.js",
  "scripts/seed-content.js",
  "scripts/seed-test-data.js",
  "scripts/seed-local-admin.js",
  "scripts/lib/deploy-files.js",
  "scripts/lib/dist-stamp.js",
  "scripts/lib/environments.js",
  "scripts/lib/npm-cli.js",
  "scripts/lib/prompt.js",
  "scripts/lib/qr-login-url.js",
  "scripts/lib/r2-s3.js",
  "scripts/lib/stack-paths.js",
  "scripts/lib/wrangler.js",
]);

/** 配布してはいけないパスか。 */
export function isExcluded(path) {
  const parts = path.split("/");
  const name = parts.at(-1);
  if (parts.some((part) => [".git", "node_modules", ".wrangler", ".tools"].includes(part))) return true;
  if (/^wrangler(\..+)?\.toml$/.test(name) && name !== "wrangler.example.toml") return true;
  return name === ".dev.vars" || name === ".clasp.json" || name.startsWith(".env");
}

function listFiles(root, dir) {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (isExcluded(path)) return [];
    if (entry.isDirectory()) return listFiles(root, path);
    return entry.isFile() ? [path] : [];
  });
}

/** 配布物の package.json。ES モジュールとして読ませるためのもので、依存は持たない。 */
export function renderPackageJson({ name, version, engines }) {
  return `${JSON.stringify({ name, version, private: true, type: "module", engines }, null, 2)}\n`;
}

/** ZIP に入れる { パス: 中身 }。許可したファイルが無ければ例外。 */
export function collectPackageEntries(root) {
  const paths = [...PACKAGE_DIRS.flatMap((dir) => listFiles(root, dir)), ...PACKAGE_FILES].sort();
  const entries = {};
  for (const path of paths) {
    if (!lstatSync(join(root, path)).isFile()) throw new Error(`配布できないファイルです: ${path}`);
    entries[path] = new Uint8Array(readFileSync(join(root, path)));
  }
  entries["package.json"] = strToU8(renderPackageJson(JSON.parse(readFileSync(join(root, "package.json"), "utf8"))));
  return entries;
}

/** root から ZIP を作って書き出し、{ path, files, size } を返す。 */
export function packageDeployZip(root, { fingerprint = tryCurrentFingerprint(root) } = {}) {
  assertDistReady({ distDir: join(root, "dist"), fingerprint });
  const entries = collectPackageEntries(root);
  const missing = BUILT_FILES.filter((path) => !(path in entries));
  if (missing.length > 0) throw new Error(`ビルド成果物がありません(${missing.join(", ")})。npm run build を実行してください。`);
  const zip = zipSync(entries, { level: 9 });
  const path = join(root, ZIP_PATH);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, zip);
  return { path, files: Object.keys(entries).length, size: zip.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { path, files, size } = packageDeployZip(ROOT);
    console.log(`${path} を作りました(${files} ファイル、${(size / 1024 / 1024).toFixed(1)} MB)`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
