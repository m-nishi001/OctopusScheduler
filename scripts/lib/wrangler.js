/**
 * wrangler の呼び出し口(スクリプト共通)。
 *
 * `npx -y wrangler@<版>` は呼ぶたびにパッケージ解決から始まり遅い。ルートの devDependency に wrangler が
 * 入っているので、そのバイナリを node で直接起動する。解決できないとき(単体で配布された場合など)だけ npx に戻す。
 */
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { npmToolCommand } from "./npm-cli.js";

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);

/** 依存が無いときに npx で取得する版。package-lock.json の wrangler と同じにする(テストで確認する)。 */
export const WRANGLER_VERSION = "4.149.0";

/** [実行ファイル, 先頭引数] を返す。wrangler が見つかれば `node <wrangler.js>`、無ければ `npx -y wrangler@<版>`。 */
export function wranglerCommand(resolve = (id) => require.resolve(id), npm = npmToolCommand) {
  try {
    // bin/wrangler.js は package.json の exports に無く直接は解決できないので、公開されている package.json の位置からたどる
    return [process.execPath, [join(dirname(resolve("wrangler/package.json")), "bin", "wrangler.js")]];
  } catch {
    const [file, prefix] = npm("npx");
    return [file, [...prefix, "-y", `wrangler@${WRANGLER_VERSION}`]];
  }
}

/** wrangler を同期実行して標準出力を返す。 */
export function runWrangler(args, options = {}) {
  const [file, prefix] = wranglerCommand();
  return execFileSync(file, [...prefix, ...args], { encoding: "utf8", ...options });
}

/** wrangler を非同期実行して標準出力を返す(独立した処理を並列に流すため)。失敗時は stdout/stderr 付きの例外。 */
export async function runWranglerAsync(args, options = {}) {
  const [file, prefix] = wranglerCommand();
  const { stdout } = await execFileAsync(file, [...prefix, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
  return stdout;
}
