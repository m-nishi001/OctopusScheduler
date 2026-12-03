/** 配布(デプロイ)に必要なファイルの一覧。ビルド・検証・環境構築ウィザード・配布 ZIP が共用する。 */

/** 公開アセットの /tools/ へ、リポジトリのファイルをそのまま(BOM と改行を変えずに)配るもの。{ 配る名前: 元の場所 } */
export const TOOL_SOURCES = Object.freeze({
  "deploy-runner.ps1": "deploy/runner/deploy-runner.ps1",
  "deploy-runner.sh": "deploy/runner/deploy-runner.sh",
  "ensure-node.ps1": "deploy/lib/ensure-node.ps1",
  "ensure-node.sh": "deploy/lib/ensure-node.sh",
  "node-version.txt": "deploy/lib/node-version.txt",
});

/** /tools/ に揃うべきファイル(upload-data.mjs はビルドで作る)。 */
export const TOOL_FILES = Object.freeze(["upload-data.mjs", "sheet-uploader.js", ...Object.keys(TOOL_SOURCES)]);

/** ビルド済みと見なすのに必要なファイル(リポジトリのルートからの相対パス)。 */
export const BUILT_FILES = Object.freeze([
  "dist/cloudflare/worker.js",
  "dist/cloudflare/assets/index.html",
  ...TOOL_FILES.map((name) => `dist/cloudflare/assets/tools/${name}`),
]);
