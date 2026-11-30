import { describe, expect, it } from "vitest";
import { CloudflareKeyValueStorage } from "../cloudflare-key-value-storage";
import { runWithRequestEnv } from "../request-context";
import type { CloudflareEnv } from "../env";

/** `list` だけを持つ最小の R2 フェイク。本物と同じく、1回の応答は最大 `pageSize` 件で、続きはカーソルで返す。 */
function createFakeBucket(keys: string[], pageSize = 1000) {
  const sorted = [...keys].sort();
  return {
    async list({ prefix = "", cursor }: { prefix?: string; cursor?: string }) {
      const matched = sorted.filter((key) => key.startsWith(prefix));
      const start = cursor ? Number(cursor) : 0;
      const end = start + pageSize;
      const objects = matched.slice(start, end).map((key) => ({ key, size: 1, uploaded: new Date(0) }));
      return end < matched.length ? { objects, truncated: true, cursor: String(end) } : { objects, truncated: false };
    },
  };
}

function listByPrefix(bucket: ReturnType<typeof createFakeBucket>, prefix: string) {
  const env = { BUCKET: bucket } as unknown as CloudflareEnv;
  return runWithRequestEnv(env, () => new CloudflareKeyValueStorage().listByPrefix(prefix));
}

describe("CloudflareKeyValueStorage.listByPrefix", () => {
  it("1000件を超えても、続きを読んで全部返す", async () => {
    const keys = Array.from({ length: 2500 }, (_, i) => `assets/${String(i).padStart(4, "0")}`);
    const items = await listByPrefix(createFakeBucket([...keys, "other/0000"]), "assets/");
    expect(items.map((item) => item.key)).toEqual(keys);
  });

  it("該当が無ければ空の一覧を返す", async () => {
    expect(await listByPrefix(createFakeBucket(["other/0000"]), "assets/")).toEqual([]);
  });
});
