// データアップローダー(scripts/uploader/cli.ts)を、実行時に node_modules の要らない1つの ESM ファイルにまとめる。
// 画面の取り込みと同じコードを束ねるので、画面用の依存(vue など)が紛れ込んでいないかを毎回確かめる。
import { statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const UPLOADER_OUTFILE = join(ROOT, "dist", "cloudflare", "assets", "tools", "upload-data.mjs");

/** バンドルに入ってよい外部パッケージ。 */
export const ALLOWED_PACKAGES = Object.freeze(["fflate", "jpeg-js", "pngjs"]);
/** バンドルの大きさの上限(バイト)。 */
export const MAX_BUNDLE_BYTES = 500 * 1024;

/** esbuild の指定(テストが同じ指定でソースを束ねるためにも使う)。 */
export function uploaderBuildOptions(overrides = {}) {
  return {
    absWorkingDir: ROOT,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    tsconfig: join(ROOT, "scripts", "uploader", "tsconfig.json"),
    // pngjs(CommonJS)が Node の標準モジュールを require するので、ESM に require を用意する
    banner: { js: 'import { createRequire as __createRequire } from "node:module";\nconst require = __createRequire(import.meta.url);' },
    logLevel: "warning",
    ...overrides,
  };
}

/** 出力に1バイトでも入る、node_modules のパッケージのうち、許可していないもの。 */
export function findForbiddenPackages(metafile) {
  const found = new Set();
  for (const output of Object.values(metafile.outputs)) {
    for (const [input, { bytesInOutput }] of Object.entries(output.inputs)) {
      const at = input.lastIndexOf("node_modules/");
      if (bytesInOutput <= 0 || at < 0) continue;
      const [first, second] = input.slice(at + "node_modules/".length).split("/");
      const name = first.startsWith("@") ? `${first}/${second}` : first;
      if (!ALLOWED_PACKAGES.includes(name)) found.add(name);
    }
  }
  return [...found].sort();
}

/** `upload-data.mjs` を作る。許可していないパッケージが入るか、大きすぎれば例外。 */
export async function buildUploader({ outfile = UPLOADER_OUTFILE } = {}) {
  const result = await build(uploaderBuildOptions({ entryPoints: ["scripts/uploader/cli.ts"], outfile, minify: true, metafile: true }));
  const forbidden = findForbiddenPackages(result.metafile);
  if (forbidden.length > 0) {
    throw new Error(`upload-data.mjs に入れてはいけないパッケージが混ざりました: ${forbidden.join(", ")}(直接 import に直してください)`);
  }
  const { size } = statSync(outfile);
  if (size >= MAX_BUNDLE_BYTES) throw new Error(`upload-data.mjs が大きすぎます: ${size} バイト(上限 ${MAX_BUNDLE_BYTES} 未満)`);
  return { outfile, size };
}

export const SHEET_UPLOADER_OUTFILE = join(ROOT, "dist", "cloudflare", "assets", "tools", "sheet-uploader.js");

/** スプレッドシートのパネルが読み込む、ブラウザ用の `window.OctopusSheetUploader`(IIFE 1ファイル)。dist/gas/ には出さない。 */
export async function buildSheetUploader({ outfile = SHEET_UPLOADER_OUTFILE } = {}) {
  const noPhotoResize = {
    name: "no-photo-resize",
    setup(b) {
      // メンバー写真は GAS で変換済みなので、ブラウザには変換器(pngjs・jpeg-js・Buffer)を入れない
      b.onResolve({ filter: /\/photo-resize$/ }, () => ({ path: join(ROOT, "scripts", "uploader", "browser-photo-stub.ts") }));
    },
  };
  const result = await build({
    absWorkingDir: ROOT,
    entryPoints: ["scripts/uploader/browser-entry.ts"],
    outfile,
    bundle: true,
    platform: "browser",
    format: "iife",
    target: "es2022",
    tsconfig: join(ROOT, "scripts", "uploader", "tsconfig.json"),
    plugins: [noPhotoResize],
    minify: true,
    metafile: true,
    logLevel: "warning",
  });
  const forbidden = findForbiddenPackages(result.metafile).concat(
    Object.values(result.metafile.outputs).flatMap((o) => Object.keys(o.inputs).filter((i) => /node_modules\/(pngjs|jpeg-js)\//.test(i)))
  );
  if (forbidden.length > 0) throw new Error(`sheet-uploader.js に入れてはいけないものが混ざりました: ${forbidden.join(", ")}`);
  return { outfile, size: statSync(outfile).size };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { outfile, size } = await buildUploader();
  console.log(`${outfile} (${size} bytes)`);
  const sheet = await buildSheetUploader();
  console.log(`${sheet.outfile} (${sheet.size} bytes)`);
}
