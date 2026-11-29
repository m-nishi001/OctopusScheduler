/**
 * 受付QRの画像(PNG)と ZIP を作る。ブラウザ内だけで生成し、外部のQR生成サービスには送らない
 * (受付QRのURLにはログインキーが入っているため、第三者に渡してはいけない)。
 * Canvas を使わない純粋な関数で、同じ文字列からは毎回同じバイト列になる。
 */
import qrcode from "qrcode-generator";
import { zlibSync } from "fflate";
import { buildZipOfFiles } from "@octopus/table-io";

/** QRの周りの余白(モジュール数)。QRの規格が求める幅。 */
const QUIET_ZONE = 4;
/** 画像の一辺の目安(px)。にじまないよう、1モジュールは整数pxにする。 */
const TARGET_SIZE = 512;

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** PNG のチャンク(長さ・種類・中身・CRC)。 */
function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** 正方形の白黒画像を、1bit グレースケールの PNG にする。 */
function encodeMonochromePng(size: number, isDark: (x: number, y: number) => boolean): Uint8Array {
  // 各行は、先頭のフィルタ種別(0=なし)に続けて、左の画素を上位ビットに詰める(1=白)。
  const stride = 1 + Math.ceil(size / 8);
  const raw = new Uint8Array(stride * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!isDark(x, y)) raw[y * stride + 1 + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, size);
  view.setUint32(4, size);
  header[8] = 1; // ビット深度。残り(色の種類=グレースケール・圧縮・フィルタ・インターレース)は 0。
  const parts = [
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlibSync(raw)),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  const png = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    png.set(part, offset);
    offset += part.length;
  }
  return png;
}

/** 文字列を、QRコードだけの PNG 画像にする。 */
export function qrPngBytes(text: string): Uint8Array {
  // 型番は内容に合わせて自動選択(0)、誤り訂正は印刷の汚れに強い M。
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const modules = count + QUIET_ZONE * 2;
  const cell = Math.max(1, Math.round(TARGET_SIZE / modules));
  const moduleAt = (pixel: number) => Math.floor(pixel / cell) - QUIET_ZONE;
  return encodeMonochromePng(modules * cell, (x, y) => {
    const row = moduleAt(y);
    const col = moduleAt(x);
    return row >= 0 && row < count && col >= 0 && col < count && qr.isDark(row, col);
  });
}

/** ファイル名に使えない文字(OSの禁止文字と制御文字)を `_` にする。 */
function safeFileNamePart(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f]/g, "_").trim() || "unnamed";
}

/**
 * `<id>_<name>.png` を作る関数。置き換えで同じ名前になる分は `_2`, `_3`… を付ける
 * (大文字・小文字を区別しないファイルシステムで展開しても上書きされないよう、違いが大小だけでも重複とする)。
 */
export function createMemberQrFileNameResolver(): (id: string, name: string) => string {
  const used = new Set<string>();
  return (id, name) => {
    const stem = `${safeFileNamePart(id)}_${safeFileNamePart(name)}`;
    let fileName = `${stem}.png`;
    for (let n = 2; used.has(fileName.toLowerCase()); n++) fileName = `${stem}_${n}.png`;
    used.add(fileName.toLowerCase());
    return fileName;
  };
}

/** 受付QRの PNG をまとめた ZIP(直下に PNG だけ)。 */
export function buildMemberQrZip(items: { id: string; name: string; url: string }[]): Uint8Array {
  const fileNameOf = createMemberQrFileNameResolver();
  return buildZipOfFiles(items.map((item) => [fileNameOf(item.id, item.name), qrPngBytes(item.url)] as const));
}

/** `member-qr-YYYYMMDD-HHMMSS.zip`(端末の時刻)。 */
export function memberQrZipFileName(date: Date = new Date()): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const day = `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}`;
  const time = `${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
  return `member-qr-${day}-${time}.zip`;
}
