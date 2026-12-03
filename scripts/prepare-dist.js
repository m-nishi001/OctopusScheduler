// distディレクトリ集約用スクリプト
//
// GAS向け: サーバ（packages/infrastructures、GASバンドル）の dist と、
// クライアント（apps/app-scheduler、dist/gas）の dist を dist/ 直下へフラットに
// 集約し、clasp の rootDir である dist/gas/ にも配置する。appsscript.json も
// dist 直下と dist/gas/ にコピーする。
//
// 注意: GAS プロジェクトには実行に必要なファイルだけを置きたいので、
// 拡張子ホワイトリスト方式でコピーする。以前は全ファイルをコピーしていたため、
// TypeScript のビルドキャッシュ（*.tsbuildinfo, 103KB）が本番へ混入していた。
//
// Cloudflare向け: packages/infrastructures/dist/cloudflare/worker.js を
// dist/cloudflare/worker.js へ、apps/app-scheduler の dist/cloudflare を
// dist/cloudflare/assets へ、それぞれディレクトリ構造を保ったままコピーする。
// GASと異なりESモジュールがそのまま実行対象になるため、ESM検出によるスキップは
// 行わない。wrangler.toml はリポジトリルートに置く運用のため、ここではコピーしない
// (wrangler は `main`/`[assets] directory` でこの dist/cloudflare を参照する)。

import {
  existsSync,
  mkdirSync,
  readdirSync,
  lstatSync,
  copyFileSync,
  rmSync,
  readFileSync,
  statSync,
} from "fs";
import { resolve, join, dirname, relative } from "path";
import { fileURLToPath } from "url";
import { NO_GIT_FINGERPRINT, tryCurrentFingerprint, writeDistStamp } from "./lib/dist-stamp.js";
import { buildSheetUploader, buildUploader } from "./build-uploader.mjs";
import { TOOL_SOURCES } from "./lib/deploy-files.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const rootDir = resolve(__dirname, "..");
const distDir = join(rootDir, "dist");
// GAS specific output directory (for clasp rootDir)
const gasDistDir = join(distDir, "gas");
const cloudflareDistDir = join(distDir, "cloudflare");

/** サーバのビルド成果物のルート(GAS用の server.js、Cloudflare用の cloudflare/worker.js を含む) */
const INFRA_DIST = join(rootDir, "packages", "infrastructures", "dist");
/** クライアント(app-scheduler)のビルド成果物のルート(gas/・cloudflare/ を含む) */
const CLIENT_DIST_ROOT = join(rootDir, "apps", "app-scheduler", "dist");

/** dist に置いてよい拡張子（ホワイトリスト、GAS向け） */
const ALLOWED_EXTENSIONS = new Set([".js", ".html", ".json", ".css"]);

/** GAS では実行できない ES モジュール出力かどうかを判定する。 */
function isMaybeEsm(fullPath, relPath) {
  if (!/\.(js|mjs|cjs)$/i.test(relPath)) return false;
  try {
    const content = readFileSync(fullPath, "utf8");
    // 行頭の import/export を検出する。GAS(V8) は ES モジュールを解釈できないため
    // これらが含まれるバンドルは配布しない。
    return /(^|\n)\s*(export\s+|import\s+|export\s*\*)/m.test(content);
  } catch (e) {
    console.warn(`Warning: failed to read ${fullPath}: ${e.message}`);
    return false;
  }
}

function walkFiles(dir, callback, baseDir = dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    if (lstatSync(fullPath).isDirectory()) {
      walkFiles(fullPath, callback, baseDir);
    } else {
      callback(fullPath, relative(baseDir, fullPath));
    }
  }
}

/** 1 ディレクトリの dist を dist/ と dist/gas/ へフラットコピーする(GAS向け)。 */
function collectGasDist(srcDistDir, label) {
  if (!existsSync(srcDistDir)) {
    console.warn(`Warning: ${label} の dist が存在しません: ${srcDistDir}`);
    return 0;
  }

  let copied = 0;
  walkFiles(srcDistDir, (fullPath, relPath) => {
    // 型定義は GAS では不要
    if (/\.d\.ts$/i.test(relPath)) return;
    const ext = relPath.slice(relPath.lastIndexOf(".")).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      console.log(`Skipping (not whitelisted): ${label}/${relPath}`);
      return;
    }
    // Apps Script が解釈できない ES モジュール出力(Cloudflare向けバンドル等)は配布しない
    if (isMaybeEsm(fullPath, relPath)) {
      console.log(`Skipping ESM file: ${label}/${relPath}`);
      return;
    }

    const fileName = relPath.split(/[\\/]/).pop();
    copyFileSync(fullPath, join(distDir, fileName));
    copyFileSync(fullPath, join(gasDistDir, fileName));
    copied++;
    console.log(`  ${label}: ${fileName} (${statSync(fullPath).size} bytes)`);
  });
  return copied;
}

/** ディレクトリ構造を保ったまま dist/cloudflare 配下へコピーする(Cloudflare向け)。 */
function collectCloudflareDist(srcDistDir, destSubDir, label) {
  if (!existsSync(srcDistDir)) {
    console.warn(`Warning: ${label} の dist が存在しません: ${srcDistDir}`);
    return 0;
  }

  let copied = 0;
  walkFiles(srcDistDir, (fullPath, relPath) => {
    if (/\.d\.ts$|\.map$/i.test(relPath)) return;
    const destPath = join(cloudflareDistDir, destSubDir, relPath);
    mkdirSync(dirname(destPath), { recursive: true });
    copyFileSync(fullPath, destPath);
    copied++;
    console.log(`  ${label}: ${relPath} (${statSync(fullPath).size} bytes)`);
  });
  return copied;
}

// ビルド結果が「どのソースのものか」を最後に刻印するため、先にソースの指紋を取っておく(詳細は lib/dist-stamp.js)
const sourceFingerprint = tryCurrentFingerprint(rootDir);

// distディレクトリを初期化
if (existsSync(distDir)) {
  rmSync(distDir, { recursive: true, force: true });
}
mkdirSync(gasDistDir, { recursive: true });
mkdirSync(cloudflareDistDir, { recursive: true });

// --- GAS ---
const gasServerCount = collectGasDist(INFRA_DIST, "server");
const gasClientCount = collectGasDist(join(CLIENT_DIST_ROOT, "gas"), "app-scheduler");

// appsscript.jsonをdist直下とdist/gasにコピー
const appsscriptJson = join(rootDir, "appsscript.json");
if (existsSync(appsscriptJson)) {
  copyFileSync(appsscriptJson, join(distDir, "appsscript.json"));
  copyFileSync(appsscriptJson, join(gasDistDir, "appsscript.json"));
}

console.log(
  `dist直下へフラットに成果物を集約しました。 (server: ${gasServerCount} files, client: ${gasClientCount} files)`
);

// --- Cloudflare ---
const cloudflareWorkerCount = collectCloudflareDist(join(INFRA_DIST, "cloudflare"), ".", "worker");
const cloudflareAssetsCount = collectCloudflareDist(
  join(CLIENT_DIST_ROOT, "cloudflare"),
  "assets",
  "app-scheduler"
);

// 公開アセットの /tools/ で配る、データアップローダー(dist/ を消したあとに作る必要がある)
const uploader = await buildUploader();
console.log(`  tools: upload-data.mjs (${uploader.size} bytes)`);
const sheetUploader = await buildSheetUploader();
console.log(`  tools: sheet-uploader.js (${sheetUploader.size} bytes)`);

// データ投入の起動に使うスクリプト。BOM と改行を変えないよう、バイト列のままコピーする
for (const [name, source] of Object.entries(TOOL_SOURCES)) {
  copyFileSync(join(rootDir, source), join(cloudflareDistDir, "assets", "tools", name));
  console.log(`  tools: ${name}`);
}

console.log(
  `dist/cloudflare に成果物を集約しました。 (worker: ${cloudflareWorkerCount} files, assets: ${cloudflareAssetsCount} files)`
);

// --- 刻印 ---
// dist/cloudflare/build-info.json(assets/ の外なので公開されない)。deploy:<env> / dev:stack がこれで古い dist を弾く。
writeDistStamp(distDir, sourceFingerprint ?? NO_GIT_FINGERPRINT);
if (sourceFingerprint) {
  console.log(`ビルド記録を書きました。 (${sourceFingerprint.sha.slice(0, 8)}${sourceFingerprint.diffHash ? ", 未コミット変更あり" : ""})`);
} else {
  console.warn("Warning: git 情報なしのため鮮度刻印を省略しました");
}
