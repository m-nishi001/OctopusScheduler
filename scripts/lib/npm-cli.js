/**
 * `npm` / `npx` を子プロセスで起動するための [実行ファイル, 先頭引数]。
 *
 * Windows の `npm` / `npx` はバッチファイル(.cmd)で、シェルを使わない execFile / spawn では起動できない。
 * Node.js に同梱の `<node のフォルダ>/node_modules/npm/bin/<名前>-cli.js` を、いま動いている node で直接起動する。
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

export function npmToolCommand(tool, { platform = process.platform, execPath = process.execPath, exists = existsSync } = {}) {
  if (platform === "win32") {
    const cli = join(dirname(execPath), "node_modules", "npm", "bin", `${tool}-cli.js`);
    if (exists(cli)) return [execPath, [cli]];
  }
  return [tool, []];
}
