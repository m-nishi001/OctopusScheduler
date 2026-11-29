// 起動スクリプト(deploy/)の文字コード・改行・構文。Windows でだけ壊れる間違いを Linux の CI で見つける。
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TOOL_SOURCES } from "./lib/deploy-files.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const walk = (dir) =>
  readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
const files = walk("deploy");
const withExtension = (extension) => files.filter((path) => path.endsWith(extension));
const read = (path) => readFileSync(join(ROOT, path));
const hasPwsh = !spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).error;

test("/tools/ で配る元のファイルがある", () => {
  for (const source of Object.values(TOOL_SOURCES)) assert.ok(existsSync(join(ROOT, source)), source);
});

test(".ps1 は UTF-8 の BOM 付き(Windows PowerShell 5.1 は BOM が無いと日本語を読み違える)", () => {
  assert.ok(withExtension(".ps1").length >= 3);
  for (const path of withExtension(".ps1")) {
    const bytes = read(path);
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], path);
    assert.notEqual(bytes.indexOf("﻿", 3), 3, `${path}: BOM が二重です`);
  }
});

test(".bat は ASCII のみで、PowerShell 版を呼ぶ", () => {
  for (const path of withExtension(".bat")) {
    assert.ok(read(path).every((byte) => byte < 128), path);
  }
  const bat = read("deploy/setup-cloudflare.bat").toString();
  assert.match(bat, /^chcp 65001 >nul\r?$/m);
  assert.match(bat, /powershell\.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-cloudflare\.ps1" %\*/);
});

test(".sh は LF 改行で、bash の構文検査を通る", () => {
  assert.ok(withExtension(".sh").length >= 3);
  for (const path of withExtension(".sh")) {
    assert.ok(!read(path).includes("\r"), path);
    execFileSync("bash", ["-n", join(ROOT, path)]);
  }
});

test(".ps1 は PowerShell の構文検査を通る", { skip: hasPwsh ? false : "pwsh が無いのでスキップ" }, () => {
  const script =
    "$errors = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:TARGET, [ref]$null, [ref]$errors); if ($errors) { $errors | Out-String; exit 1 }";
  for (const path of withExtension(".ps1")) {
    const result = spawnSync("pwsh", ["-NoProfile", "-Command", script], { env: { ...process.env, TARGET: join(ROOT, path) }, encoding: "utf8" });
    assert.equal(result.status, 0, `${path}\n${result.stdout}${result.stderr}`);
  }
});

test("利用者の引数を受け取る runner は param() を書かない", () => {
  const runner = read("deploy/runner/deploy-runner.ps1").toString();
  assert.doesNotMatch(runner, /^param\s*\(/m);
  assert.match(runner, /@userArgs/);
});

test("取得する Node.js の版は1か所で、必要な版以上", () => {
  const version = read("deploy/lib/node-version.txt").toString().trim();
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const [major, minor] = version.split(".").map(Number);
  assert.ok(major > 22 || (major === 22 && minor >= 12), version);
  for (const path of [...withExtension(".sh"), ...withExtension(".ps1")]) assert.ok(!read(path).toString().includes(version), path);
});
