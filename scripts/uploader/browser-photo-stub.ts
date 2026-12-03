/**
 * ブラウザの直接反映用の `photo-resize.ts` の代わり(pngjs・jpeg-js・Buffer を入れない)。
 * メンバー写真は GAS で変換済みなので、ここでは再変換せず、バイト列をそのまま返す。
 */
import type { EncodedImage } from "../../packages/accounts/src/client/control/photo/photo-prepare";

/** 画像の種類を、先頭のバイトから判別する(判別できなければ null)。 */
export function sniffImageMime(bytes: Uint8Array): string | null {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45) return "image/webp";
  return null;
}

export async function encodePhoto(file: Blob): Promise<EncodedImage> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = sniffImageMime(bytes) ?? file.type;
  if (!mime.startsWith("image/")) throw new Error("画像として読めません");
  return { bytes, mime };
}
