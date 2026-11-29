// 顔写真の整え方。テストの画像はすべてコードで作る。
import { test, before } from "node:test";
import assert from "node:assert/strict";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { loadUploader } from "./testing/load.js";
import { bytes, pngBytes } from "./testing/sample-data.js";

let lib;
before(async () => {
  lib = await loadUploader(["./photo-resize"]);
});

const RED = [220, 30, 30];
const BLUE = [30, 30, 220];
const GREEN = [30, 200, 30];
const WHITE = [250, 250, 250];

/** 4つの角(左上・右上・左下・右下)を色分けした画像の JPEG。 */
function quadrants(width, height, orientation, quality = 95) {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const color = [RED, BLUE, GREEN, WHITE][(y < height / 2 ? 0 : 2) + (x < width / 2 ? 0 : 1)];
      data.set([...color, 255], (y * width + x) * 4);
    }
  }
  const encoded = new Uint8Array(jpeg.encode({ data, width, height }, quality).data);
  return orientation ? withExif(encoded, orientation) : encoded;
}

/** 向きだけを持つ EXIF を、SOI の直後に入れる。 */
function withExif(jpegBytes, orientation) {
  const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0];
  const payload = [...Buffer.from("Exif\0\0"), ...tiff];
  return new Uint8Array([...jpegBytes.subarray(0, 2), 0xff, 0xe1, 0, payload.length + 2, ...payload, ...jpegBytes.subarray(2)]);
}

const encode = async (input) => {
  const out = await lib.encodePhoto(new Blob([input]));
  return { ...out, image: out.mime === "image/jpeg" ? jpeg.decode(out.bytes, { useTArray: true }) : null };
};

/** 4つの角の中ほどの色の名前。 */
function corners({ data, width, height }) {
  const nameOf = (x, y) => {
    const at = (Math.floor(y * height) * width + Math.floor(x * width)) * 4;
    const distance = (c) => c.reduce((sum, v, i) => sum + Math.abs(v - data[at + i]), 0);
    return Object.entries({ R: RED, B: BLUE, G: GREEN, W: WHITE }).sort((a, b) => distance(a[1]) - distance(b[1]))[0][0];
  };
  return [nameOf(0.25, 0.25), nameOf(0.75, 0.25), nameOf(0.25, 0.75), nameOf(0.75, 0.75)].join("");
}

test("横長と縦長は、長辺を 512px にして比を保つ。512px 以下は拡大しない", async () => {
  for (const [w, h, ew, eh] of [[1600, 800, 512, 256], [600, 1200, 256, 512], [300, 200, 300, 200], [512, 512, 512, 512]]) {
    const out = await encode(quadrants(w, h));
    assert.equal(out.mime, "image/jpeg");
    assert.deepEqual([out.image.width, out.image.height], [ew, eh]);
    assert.equal(corners(out.image), "RBGW");
  }
});

test("EXIF の向き(回転 3 / 6 / 8 と反転 2)を反映する", async () => {
  const expected = { 2: ["BRWG", 800, 400], 3: ["WGBR", 800, 400], 6: ["GRWB", 400, 800], 8: ["BWRG", 400, 800] };
  for (const [orientation, [layout, width, height]] of Object.entries(expected)) {
    const out = await encode(quadrants(800, 400, Number(orientation)));
    assert.equal(corners(out.image), layout, `向き ${orientation}`);
    assert.deepEqual([out.image.width, out.image.height], [width / 800 * 512, height / 800 * 512], `向き ${orientation}`);
  }
});

test("全部の向きは、2回で元に戻る組み合わせになる", () => {
  const image = { width: 3, height: 2, data: new Uint8Array(Array.from({ length: 24 }, (_, i) => i)) };
  for (const [first, back] of [[2, 2], [3, 3], [4, 4], [5, 5], [6, 8], [7, 7], [8, 6]]) {
    assert.deepEqual(lib.applyOrientation(lib.applyOrientation(image, first), back), image, `向き ${first}`);
  }
});

test("500KB を超える入力は上限に収まる。同じ入力からは同じ出力", async () => {
  const png = new PNG({ width: 900, height: 700 });
  let seed = 1;
  for (let i = 0; i < png.data.length; i++) png.data[i] = i % 4 === 3 ? 255 : (seed = (seed * 48271) % 2147483647) & 255;
  const input = new Uint8Array(PNG.sync.write(png));
  assert.ok(input.length > 500 * 1024);
  const out = await encode(input);
  assert.ok(out.bytes.length <= 500 * 1024);
  assert.deepEqual((await encode(input)).bytes, out.bytes);
});

test("上限を超える間は品質を下げ、どれでも超えればエラー", () => {
  const image = { width: 64, height: 64, data: new Uint8Array(64 * 64 * 4).map((_, i) => (i * 7919) % 251) };
  const sizes = lib.JPEG_QUALITIES.map((q) => jpeg.encode(image, q).data.length);
  assert.equal(lib.encodeJpegWithin(image, sizes[2]).length, sizes[2]);
  assert.throws(() => lib.encodeJpegWithin(image, sizes.at(-1) - 1), /上限/);
});

test("PNG の透過は白に合成する", async () => {
  const { image } = await encode(pngBytes(40, 40, [0, 0, 0, 0]));
  assert.ok(image.data[0] > 250 && image.data[1] > 250 && image.data[2] > 250);
});

test("小さい WebP はそのまま、500KB を超える WebP はエラー", async () => {
  const webp = (size) => {
    const out = new Uint8Array(size);
    out.set(bytes("RIFF"), 0);
    out.set(bytes("WEBP"), 8);
    return out;
  };
  const small = await encode(webp(100));
  assert.equal(small.mime, "image/webp");
  assert.deepEqual(small.bytes, webp(100));
  assert.equal((await encode(webp(500 * 1024))).mime, "image/webp");
  await assert.rejects(encode(webp(500 * 1024 + 1)));
});

test("HEIC・ほかの形式・壊れた画像はエラー", async () => {
  for (const input of [bytes("\0\0\0\x18ftypheic\0\0\0\0mif1heic"), bytes("GIF89a......"), quadrants(100, 100).slice(0, 200), pngBytes(10, 10).slice(0, 30)]) {
    await assert.rejects(lib.encodePhoto(new Blob([input])));
  }
});
