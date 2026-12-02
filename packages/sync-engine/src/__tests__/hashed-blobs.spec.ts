import "reflect-metadata";
import { beforeEach, describe, expect, it } from "vitest";
import { LocalStorageService } from "@octopus/client-common/storage/local-storage-service";
import { downloadMissingBlobs, hashBlob, HashedBlobStore } from "../hashed-blobs";
import type { HashedBlobRemote } from "../hashed-blobs";

const blobOf = (text: string) => new Blob([text], { type: "text/plain" });


/** サーバーの代わり。ファイルは hash → Blob、一覧はテキスト1件。 */
function makeServer() {
  const files = new Map<string, Blob>();
  const server = { files, text: null as string | null, puts: [] as string[], gets: [] as string[], existsCalls: 0 };
  const remote: HashedBlobRemote = {
    exists: async (hashes) => {
      server.existsCalls++;
      return hashes.filter((h) => files.has(h));
    },
    put: async (hash, blob) => {
      server.puts.push(hash);
      files.set(hash, blob);
    },
    get: async (hash) => {
      server.gets.push(hash);
      return files.get(hash) ?? null;
    },
  };
  return { server, remote };
}

describe("hashBlob", () => {
  it("同じ内容なら同じ32桁、違えば違う値", async () => {
    expect(await hashBlob(blobOf("a"))).toMatch(/^[0-9a-f]{32}$/);
    expect(await hashBlob(blobOf("a"))).toBe(await hashBlob(blobOf("a")));
    expect(await hashBlob(blobOf("a"))).not.toBe(await hashBlob(blobOf("b")));
  });
});

describe("downloadMissingBlobs / collectGarbage", () => {
  let local: HashedBlobStore;
  beforeEach(async () => {
    await new LocalStorageService("test-blobs", "Blobs").clear();
    local = new HashedBlobStore("test-blobs", "Blobs");
  });

  it("手元に無いものだけを取ってくる。サーバーにも無いものは missing に返す", async () => {
    const { server, remote } = makeServer();
    await local.put("h1", blobOf("h1"));
    server.files.set("h1", blobOf("h1"));
    server.files.set("h2", blobOf("h2"));
    const result = await downloadMissingBlobs(local, remote, ["h1", "h2", "h3"]);
    expect(result).toEqual({ downloaded: 1, missing: ["h3"] });
    expect(server.gets.sort()).toEqual(["h2", "h3"]);
    expect(await local.has("h2")).toBe(true);
  });

  it("get は置いたファイルを返し、無ければ null。clear で全部消える", async () => {
    await local.put("h1", blobOf("one"));
    expect(await local.get("h1")).not.toBeNull();
    expect(await local.get("none")).toBeNull();
    await local.clear();
    expect(await local.has("h1")).toBe(false);
  });

  it("collectGarbage は、参照されていない古いファイルだけを消す(書いたばかりのものは残す)", async () => {
    await local.put("keep", blobOf("1"));
    await local.put("old", blobOf("2"));
    expect(await local.collectGarbage(new Set(["keep"]), 60_000)).toBe(0);
    expect(await local.collectGarbage(new Set(["keep"]), 60_000, Date.now() + 61_000)).toBe(1);
    expect(await local.has("keep")).toBe(true);
    expect(await local.has("old")).toBe(false);
  });
});
