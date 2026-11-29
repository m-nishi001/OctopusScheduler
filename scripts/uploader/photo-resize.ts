/**
 * 顔写真を、ブラウザの Canvas を使わずに整える(`RosterImportDeps.encode` の実装)。
 * JPEG / PNG は、向きを直し、長辺が {@link MAX_PHOTO_EDGE}px を超えるときだけ縮め、透過を白に合成して JPEG にする。
 * 小さい WebP はそのまま送る。同じ入力からは同じ出力になる(写真の ID は中身のハッシュなので、送り直しが起きない)。
 */
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { fitWithin, MAX_PHOTO_EDGE } from "../../packages/accounts/src/client/control/photo/photo-prepare";
import type { EncodedImage } from "../../packages/accounts/src/client/control/photo/photo-prepare";

/** サーバーが受け付ける写真1枚の上限。 */
export const MAX_PHOTO_BYTES = 500 * 1024;
/** JPEG の品質。上限を超えたら、順に下げて書き直す。 */
export const JPEG_QUALITIES: readonly number[] = [85, 75, 65, 50];

/** スマートフォンの高解像度の写真が読める値(jpeg-js の既定は 512MB / 100MP)。 */
const DECODE_LIMITS = { maxMemoryUsageInMB: 2048, maxResolutionInMP: 250 };

/** RGBA の画素の並び。 */
export interface RawImage {
  data: Uint8Array;
  width: number;
  height: number;
}

type PhotoFormat = "jpeg" | "png" | "webp";

const startsWith = (bytes: Uint8Array, at: number, values: readonly number[]): boolean => values.every((v, i) => bytes[at + i] === v);
const ascii = (text: string): number[] => [...text].map((c) => c.charCodeAt(0));

/** 形式を、中身の先頭のバイトで見分ける(ZIP から読んだ画像には、種類も名前も付かない)。 */
export function sniffPhotoFormat(bytes: Uint8Array): PhotoFormat | null {
  if (startsWith(bytes, 0, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith(bytes, 0, ascii("RIFF")) && startsWith(bytes, 8, ascii("WEBP"))) return "webp";
  return null;
}

/** JPEG の EXIF の向き(1〜8)。無い・読めないときは 1。 */
export function jpegOrientation(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff; ) {
      const marker = bytes[at + 1];
      if (marker === 0xda || marker === 0xd9) break;
      const length = view.getUint16(at + 2);
      if (marker === 0xe1 && startsWith(bytes, at + 4, [...ascii("Exif"), 0, 0])) {
        const tiff = at + 10;
        const little = bytes[tiff] === 0x49;
        const ifd = tiff + view.getUint32(tiff + 4, little);
        const count = view.getUint16(ifd, little);
        for (let i = 0; i < count; i++) {
          const entry = ifd + 2 + i * 12;
          if (view.getUint16(entry, little) !== 0x0112) continue;
          const value = view.getUint16(entry + 8, little);
          return value >= 1 && value <= 8 ? value : 1;
        }
        return 1;
      }
      at += 2 + length;
    }
  } catch {
    return 1;
  }
  return 1;
}

/** 向き(EXIF の 2〜8)を画素に反映する。 */
export function applyOrientation(image: RawImage, orientation: number): RawImage {
  if (orientation <= 1 || orientation > 8) return image;
  const { data, width: w, height: h } = image;
  const swapped = orientation >= 5;
  const width = swapped ? h : w;
  const height = swapped ? w : h;
  /** 反映後の (x, y) に来る、元の画素の位置。 */
  const sources: Record<number, (x: number, y: number) => [number, number]> = {
    2: (x, y) => [w - 1 - x, y],
    3: (x, y) => [w - 1 - x, h - 1 - y],
    4: (x, y) => [x, h - 1 - y],
    5: (x, y) => [y, x],
    6: (x, y) => [y, h - 1 - x],
    7: (x, y) => [w - 1 - y, h - 1 - x],
    8: (x, y) => [w - 1 - y, x],
  };
  const source = sources[orientation];
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [sx, sy] = source(x, y);
      const from = (sy * w + sx) * 4;
      out.set(data.subarray(from, from + 4), (y * width + x) * 4);
    }
  }
  return { data: out, width, height };
}

/** 透過を白に合成する(その場で書き換える)。 */
function flattenOnWhite({ data }: RawImage): void {
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (alpha === 255) continue;
    for (let c = 0; c < 3; c++) data[i + c] = Math.round((data[i + c] * alpha + 255 * (255 - alpha)) / 255);
    data[i + 3] = 255;
  }
}

/** 縮小で、出力の1画素にかかる入力の画素と、その割合。 */
function coverage(source: number, target: number): { start: number; weights: number[] }[] {
  const scale = source / target;
  return Array.from({ length: target }, (_, i) => {
    const from = i * scale;
    const to = Math.min(source, (i + 1) * scale);
    const start = Math.floor(from);
    const weights: number[] = [];
    for (let s = start; s < to; s++) weights.push((Math.min(to, s + 1) - Math.max(from, s)) / (to - from));
    return { start, weights };
  });
}

/** 面積平均で縮める(横、縦の順)。 */
export function shrink(image: RawImage, width: number, height: number): RawImage {
  if (image.width === width && image.height === height) return image;
  const columns = coverage(image.width, width);
  const rows = coverage(image.height, height);
  const middle = new Float32Array(width * image.height * 3);
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < width; x++) {
      const { start, weights } = columns[x];
      for (let k = 0; k < weights.length; k++) {
        const from = (y * image.width + start + k) * 4;
        for (let c = 0; c < 3; c++) middle[(y * width + x) * 3 + c] += image.data[from + c] * weights[k];
      }
    }
  }
  const out = new Uint8Array(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) {
    const { start, weights } = rows[y];
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let k = 0; k < weights.length; k++) sum += middle[((start + k) * width + x) * 3 + c] * weights[k];
        out[(y * width + x) * 4 + c] = Math.round(sum);
      }
    }
  }
  return { data: out, width, height };
}

/** 上限に収まる品質で JPEG にする。どの品質でも超えるときは例外。 */
export function encodeJpegWithin(image: RawImage, limit: number = MAX_PHOTO_BYTES): Uint8Array {
  for (const quality of JPEG_QUALITIES) {
    const { data } = jpeg.encode(image, quality);
    if (data.byteLength <= limit) return new Uint8Array(data);
  }
  throw new Error("画像を上限の大きさに収められません");
}

function decode(bytes: Uint8Array, format: "jpeg" | "png"): RawImage {
  if (format === "jpeg") {
    return jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, tolerantDecoding: false, ...DECODE_LIMITS });
  }
  const png = PNG.sync.read(Buffer.from(bytes));
  return { data: new Uint8Array(png.data), width: png.width, height: png.height };
}

/** 写真1枚をアップロード用に整える。使えない形式・壊れた画像は例外。 */
export async function encodePhoto(file: Blob): Promise<EncodedImage> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const format = sniffPhotoFormat(bytes);
  if (!format) throw new Error("この形式は使えません");
  if (format === "webp") {
    if (bytes.byteLength > MAX_PHOTO_BYTES) throw new Error("WebP が大きすぎます");
    return { bytes, mime: "image/webp" };
  }
  const decoded = decode(bytes, format);
  flattenOnWhite(decoded);
  // 向きは縮めたあとに反映する(大きい写真を2枚分持たないため。長辺の長さは向きで変わらない)
  const size = fitWithin(decoded.width, decoded.height, MAX_PHOTO_EDGE);
  const small = shrink(decoded, size.width, size.height);
  const upright = format === "jpeg" ? applyOrientation(small, jpegOrientation(bytes)) : small;
  return { bytes: encodeJpegWithin(upright), mime: "image/jpeg" };
}
