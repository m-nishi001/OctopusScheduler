// 投入するファイルの見つけ方。
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { loadUploader } from "./testing/load.js";

let discoverFiles;
before(async () => {
  ({ discoverFiles } = await loadUploader(["./file-discovery"]));
});

const entries = (...names) => names.map((name) => ({ name, size: 1, mtimeMs: 0, isDirectory: false }));
const namesOf = (d, category) => d.found.get(category)?.map((e) => e.name);

test("決まった名前だけを見つけ、ほかは無視して名前を返す。サブフォルダは数えない", () => {
  const d = discoverFiles([
    ...entries("members.zip", "jackpot-members.csv", "assets.zip", "prizes.zip", "screens.zip", "quizzes.zip", "events.zip"),
    ...entries("members (1).zip", "Members.zip", "assets-0.zip", "assets-01.zip", "constructor", "memo.txt"),
    { name: "deploy", size: 0, mtimeMs: 0, isDirectory: true },
  ]);
  assert.equal(d.found.size, 7);
  assert.equal(d.problems.size, 0);
  assert.deepEqual(d.ignored, ["Members.zip", "assets-0.zip", "assets-01.zip", "constructor", "members (1).zip", "memo.txt"]);
});

test("分割した素材は番号順(10 は 2 の後)", () => {
  const names = Array.from({ length: 10 }, (_, i) => `assets-${10 - i}.zip`);
  const d = discoverFiles(entries(...names));
  assert.equal(d.problems.size, 0);
  assert.deepEqual(namesOf(d, "assets"), [...names].reverse());
});

test("番号の欠けと、assets.zip との併存は assets の問題にする", () => {
  assert.match(discoverFiles(entries("assets-1.zip", "assets-3.zip")).problems.get("assets"), /欠けて/);
  assert.match(discoverFiles(entries("assets-2.zip")).problems.get("assets"), /欠けて/);
  assert.match(discoverFiles(entries("assets.zip", "assets-1.zip")).problems.get("assets"), /両方/);
});
