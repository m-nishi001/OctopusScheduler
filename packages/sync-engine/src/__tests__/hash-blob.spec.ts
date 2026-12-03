import { describe, expect, it } from "vitest";
import { hashBlob } from "../hash-blob";

describe("hashBlob", () => {
  it("同じ内容なら同じ32桁、違う内容なら違う値", async () => {
    const a = await hashBlob(new Blob(["abc"]));
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(await hashBlob(new Blob(["abc"]))).toBe(a);
    expect(await hashBlob(new Blob(["abd"]))).not.toBe(a);
  });

  it("arrayBuffer が無い環境(FileReader で読む)でも、同じ値になる", async () => {
    const plain = await hashBlob(new Blob(["abc"]));
    const legacy = new Blob(["abc"]);
    Object.defineProperty(legacy, "arrayBuffer", { value: undefined });
    expect(await hashBlob(legacy)).toBe(plain);
  });

  it("FileReader が読めなければ、その理由で失敗する", async () => {
    const broken = new Blob(["abc"]);
    Object.defineProperty(broken, "arrayBuffer", { value: undefined });
    const original = globalThis.FileReader;
    class FailingReader {
      error = new Error("read failed");
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsArrayBuffer() {
        queueMicrotask(() => this.onerror?.());
      }
    }
    globalThis.FileReader = FailingReader as unknown as typeof FileReader;
    try {
      await expect(hashBlob(broken)).rejects.toThrow("read failed");
    } finally {
      globalThis.FileReader = original;
    }
  });

  it("knownHash を持つ(中身のない)Blob は、読まずにそのハッシュを返す", async () => {
    const stub = Object.assign(new Blob([]), { knownHash: "cd".repeat(16) });
    expect(await hashBlob(stub)).toBe("cd".repeat(16));
    expect(await hashBlob(new Blob([]))).not.toBe("cd".repeat(16));
  });
});
