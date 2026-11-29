// テストから TypeScript の部品を読むための道具。ビルドと同じ指定で一時ディレクトリへ1つにまとめてから import する。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { uploaderBuildOptions } from "../../build-uploader.mjs";

const UPLOADER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** `scripts/uploader/` からの相対パスの一覧を、1つのモジュールとして読む。 */
export async function loadUploader(modules) {
  const outdir = mkdtempSync(join(tmpdir(), "uploader-test-"));
  const outfile = join(outdir, "bundle.mjs");
  try {
    await build(
      uploaderBuildOptions({
        stdin: { contents: modules.map((m) => `export * from ${JSON.stringify(m)};`).join("\n"), resolveDir: UPLOADER_DIR, loader: "ts" },
        outfile,
      })
    );
    return await import(pathToFileURL(outfile).href);
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
}
