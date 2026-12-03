/** 内容のハッシュ(中身の変わらないファイルの名前)。依存を持たないので、画面の外(コマンドラインのツール)からも読める。 */

/** Blob の中身(`arrayBuffer` が無い環境では FileReader で読む)。 */
function readBytes(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error("failed to read blob"));
    reader.readAsArrayBuffer(blob);
  });
}

/** Blob の内容のハッシュ(SHA-256 の先頭32桁)。同じ内容なら、いつでも同じ値。 */
export async function hashBlob(blob: Blob): Promise<string> {
  // ハッシュが分かっている(アップロード済みで、中身を持たない)Blob は、読まずにそのハッシュを使う
  const known = (blob as { knownHash?: unknown }).knownHash;
  if (typeof known === "string") return known;
  const digest = await globalThis.crypto.subtle.digest("SHA-256", await readBytes(blob));
  return Array.from(new Uint8Array(digest).slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}
