import { describe, expect, it } from "vitest";
import { unzipSync, unzlibSync } from "fflate";
import qrcode from "qrcode-generator";
import { buildMemberQrZip, createMemberQrFileNameResolver, memberQrZipFileName, qrPngBytes } from "./login-qr";

const URL_TEXT = `https://app.example/exec#/login?id=alice&key=${"0123456789abcdef".repeat(4)}`;

/** 検算用の CRC32(実装とは別に、表を使わず1ビットずつ計算する)。 */
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** PNG をチャンクに分ける。各チャンクの CRC も確かめる。 */
function chunksOf(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunks: { type: string; data: Uint8Array }[] = [];
  let offset = 8;
  while (offset < png.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...png.subarray(offset + 4, offset + 8));
    expect(view.getUint32(offset + 8 + length)).toBe(crc32(png.subarray(offset + 4, offset + 8 + length)));
    chunks.push({ type, data: png.slice(offset + 8, offset + 8 + length) });
    offset += 12 + length;
  }
  return chunks;
}

function headerOf(png: Uint8Array) {
  const data = chunksOf(png)[0].data;
  const view = new DataView(data.buffer, data.byteOffset);
  return { width: view.getUint32(0), height: view.getUint32(4), rest: [...data.subarray(8)] };
}

describe("qrPngBytes", () => {
  it("PNG シグネチャと IHDR・IDAT・IEND を持つ、1bit グレースケールの正方形", () => {
    const png = qrPngBytes(URL_TEXT);
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(chunksOf(png).map((c) => c.type)).toEqual(["IHDR", "IDAT", "IEND"]);
    const { width, height, rest } = headerOf(png);
    expect(height).toBe(width);
    // ビット深度1・グレースケール・圧縮/フィルタ/インターレースなし
    expect(rest).toEqual([1, 0, 0, 0, 0]);
    expect(Math.abs(width - 512)).toBeLessThanOrEqual(40);
  });

  it.each([URL_TEXT, "a", `${URL_TEXT}${"x".repeat(200)}`])(
    "展開した全画素が、4モジュールの余白つきの QR と一致する: %#",
    (text) => {
      const qr = qrcode(0, "M");
      qr.addData(text);
      qr.make();
      const count = qr.getModuleCount();
      const png = qrPngBytes(text);
      const size = headerOf(png).width;
      const cell = size / (count + 8);
      expect(Number.isInteger(cell)).toBe(true);

      const raw = unzlibSync(chunksOf(png)[1].data);
      const stride = 1 + Math.ceil(size / 8);
      expect(raw.length).toBe(stride * size);
      const wrong: string[] = [];
      for (let y = 0; y < size; y++) {
        expect(raw[y * stride]).toBe(0);
        for (let x = 0; x < size; x++) {
          const white = (raw[y * stride + 1 + (x >> 3)] >> (7 - (x & 7))) & 1;
          const row = Math.floor(y / cell) - 4;
          const col = Math.floor(x / cell) - 4;
          const dark = row >= 0 && row < count && col >= 0 && col < count && qr.isDark(row, col);
          if (white !== (dark ? 0 : 1)) wrong.push(`${x},${y}`);
        }
      }
      expect(wrong).toEqual([]);
    },
  );

  it("同じ文字列からは同じバイト列、違う文字列からは違うバイト列になる", () => {
    expect(qrPngBytes(URL_TEXT)).toEqual(qrPngBytes(URL_TEXT));
    expect(qrPngBytes(`${URL_TEXT}0`)).not.toEqual(qrPngBytes(URL_TEXT));
  });
});

describe("createMemberQrFileNameResolver", () => {
  it("<id>_<name>.png にする", () => {
    expect(createMemberQrFileNameResolver()("u1", "架空 太郎")).toBe("u1_架空 太郎.png");
  });

  it("OSの禁止文字と制御文字を置き換え、前後の空白を除き、空なら unnamed にする", () => {
    const resolve = createMemberQrFileNameResolver();
    expect(resolve("a/b", 'x\\y:z*?"<>|')).toBe("a_b_x_y_z______.png");
    expect(resolve("u2", "  a\u0000b\tc\u007f  ")).toBe("u2_a_b_c_.png");
    expect(resolve("u3", "   ")).toBe("u3_unnamed.png");
  });

  it("重複は _2, _3 を付ける。大文字・小文字だけの違いも重複とする", () => {
    const resolve = createMemberQrFileNameResolver();
    expect(resolve("u", "a_2")).toBe("u_a_2.png");
    expect(resolve("u", "a")).toBe("u_a.png");
    expect(resolve("u", "a")).toBe("u_a_3.png");
    expect(resolve("U", "A")).toBe("U_A_4.png");
  });
});

describe("ZIP", () => {
  it("直下に PNG だけを入れ、中身はその人の URL の QR になる。同じ名前になっても全員分が入る", () => {
    const items = [
      { id: "a/1", name: "花子", url: `${URL_TEXT}1` },
      { id: "a:1", name: "花子", url: `${URL_TEXT}2` },
    ];
    const files = unzipSync(buildMemberQrZip(items));
    expect(Object.keys(files)).toEqual(["a_1_花子.png", "a_1_花子_2.png"]);
    expect([...files["a_1_花子.png"]]).toEqual([...qrPngBytes(items[0].url)]);
    expect([...files["a_1_花子_2.png"]]).toEqual([...qrPngBytes(items[1].url)]);
  });

  it("ZIP 名は member-qr-YYYYMMDD-HHMMSS.zip", () => {
    expect(memberQrZipFileName(new Date(2026, 0, 2, 3, 4, 5))).toBe("member-qr-20260102-030405.zip");
    expect(memberQrZipFileName()).toMatch(/^member-qr-\d{8}-\d{6}\.zip$/);
  });
});
