// 配るファイルそのもの(upload-data.mjs)の確認: 混入検査・大きさ・node_modules の無い場所で動くこと。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildUploader, findForbiddenPackages, MAX_BUNDLE_BYTES } from "../build-uploader.mjs";
import { loadUploader } from "./testing/load.js";
import { sampleFiles, writeFiles } from "./testing/sample-data.js";

let dir;
let built;
before(async () => {
  dir = mkdtempSync(join(tmpdir(), "uploader-dist-"));
  built = await buildUploader({ outfile: join(dir, "upload-data.mjs") });
});
after(() => rmSync(dir, { recursive: true, force: true }));

/** 同じプロセスの偽の Worker が応えられるように、非同期で実行する。 */
const run = (args, env = {}) =>
  new Promise((resolve) => {
    execFile(process.execPath, ["upload-data.mjs", ...args], { cwd: dir, env: { ...process.env, ...env }, timeout: 120_000 }, (error, stdout, stderr) =>
      resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr })
    );
  });

test("混入検査: 出力に入る許可外のパッケージだけを挙げる", () => {
  const metafile = {
    outputs: {
      "out.mjs": {
        inputs: {
          "node_modules/fflate/esm/index.mjs": { bytesInOutput: 10 },
          "node_modules/vue/index.js": { bytesInOutput: 10 },
          "packages/x/node_modules/@vue/shared/index.js": { bytesInOutput: 1 },
          "node_modules/tsyringe/index.js": { bytesInOutput: 0 },
          "packages/table-io/src/zip.ts": { bytesInOutput: 10 },
        },
      },
    },
  };
  assert.deepEqual(findForbiddenPackages(metafile), ["@vue/shared", "vue"]);
});

test("上限より小さく、node_modules の無いフォルダで --help が動く", async () => {
  assert.ok(built.size < MAX_BUNDLE_BYTES);
  const help = await run(["--help"]);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /--mode <upsert\|replace>/);
});

test("まとめた1ファイルで、7種を端から端まで投入できる", async (t) => {
  const lib = await loadUploader(["./testing/fake-worker", "../../packages/table-io/src/zip"]);
  const worker = await lib.startFakeWorker();
  t.after(() => worker.close());
  const data = join(dir, "data");
  mkdirSync(data);
  writeFiles(data, sampleFiles(lib.buildZip, lib.buildZipOfCsvs));
  const result = await run(["--url", worker.url, "--dir", data, "--yes"], {
    OCTOPUS_ADMIN_ID: lib.ADMIN_ID,
    OCTOPUS_ADMIN_PASSWORD: lib.ADMIN_PASSWORD,
  });
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /すべて完了しました/);
});
