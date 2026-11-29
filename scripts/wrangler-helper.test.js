import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { npmToolCommand } from "./lib/npm-cli.js";
import { WRANGLER_VERSION, wranglerCommand } from "./lib/wrangler.js";

test("wranglerCommand: wrangler が解決できれば node で直接起動する", () => {
  const [file, prefix] = wranglerCommand((id) => {
    assert.equal(id, "wrangler/package.json");
    return "/x/wrangler/package.json";
  });
  assert.equal(file, process.execPath);
  assert.deepEqual(prefix, [join("/x/wrangler", "bin", "wrangler.js")]);
});

test("wranglerCommand: 依存がインストールされていれば、実在する bin を使う", () => {
  const [file, prefix] = wranglerCommand();
  assert.equal(file, process.execPath);
  assert.ok(existsSync(prefix[0]), prefix[0]);
});

test("wranglerCommand: 解決できなければ、版を固定した npx にフォールバックする", () => {
  const [file, prefix] = wranglerCommand(
    () => {
      throw new Error("not found");
    },
    (tool) => npmToolCommand(tool, { platform: "linux" })
  );
  assert.equal(file, "npx");
  assert.deepEqual(prefix, ["-y", `wrangler@${WRANGLER_VERSION}`]);
});

test("npx で取得する版は package-lock.json と同じ", () => {
  const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
  assert.equal(WRANGLER_VERSION, lock.packages["node_modules/wrangler"].version);
});

test("npmToolCommand: Windows では同梱の npm の CLI を node で起動する", () => {
  const options = { platform: "win32", execPath: join("/n", "node.exe") };
  const cli = join("/n", "node_modules", "npm", "bin", "npx-cli.js");
  assert.deepEqual(npmToolCommand("npx", { ...options, exists: (path) => path === cli }), [options.execPath, [cli]]);
  assert.deepEqual(npmToolCommand("npx", { ...options, exists: () => false }), ["npx", []]);
  assert.deepEqual(npmToolCommand("npm", { platform: "linux" }), ["npm", []]);
});
