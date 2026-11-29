import { join } from "node:path";

/** dev:stack の状態・設定の置き場所(worktree ごと)。 */
export function stackPaths(root) {
  const dir = join(root, ".wrangler", "dev-stack");
  return { dir, config: join(dir, "wrangler.toml"), state: join(dir, "state") };
}
