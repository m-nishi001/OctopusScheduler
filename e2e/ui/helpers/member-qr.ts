import { readFileSync } from "node:fs";
import { unzlibSync } from "fflate";
import qrcode from "qrcode-generator";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { adminRpc, expect } from "../fixtures";

/** `action` を押して始まるダウンロードを受け取る。 */
export async function downloadBy(page: Page, action: Locator): Promise<{ filename: string; bytes: Buffer }> {
  const [download] = await Promise.all([page.waitForEvent("download"), action.click()]);
  return { filename: download.suggestedFilename(), bytes: readFileSync(await download.path()) };
}

/** 受付QRに入るはずのログインURL(アプリの URL は、画面と同じ求め方)。 */
export async function qrLoginUrlOf(page: Page, request: APIRequestContext, id: string, key: string): Promise<string> {
  const webApp = await adminRpc<{ url: string | null }>(request, "sessionHub_getWebAppUrl", {});
  const base = webApp.url ?? (await page.evaluate(() => `${location.origin}${location.pathname}`));
  return `${base.split("#")[0]}#/login?id=${encodeURIComponent(id)}&key=${encodeURIComponent(key)}`;
}

/**
 * PNG(アプリが出力する 1bit グレースケール)の全画素が、`text` の QR(余白4モジュール)と一致することを確かめる。
 * QR の読み取り器は依存に入れていないので、同じ文字列から作ったモジュールと突き合わせる。
 */
export function expectQrPng(png: Buffer, text: string): void {
  expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  const size = png.readUInt32BE(16);
  expect(png.readUInt32BE(20)).toBe(size);
  const idat: Buffer[] = [];
  for (let offset = 8; offset < png.length; offset += 12 + png.readUInt32BE(offset)) {
    if (png.toString("latin1", offset + 4, offset + 8) === "IDAT") idat.push(png.subarray(offset + 8, offset + 8 + png.readUInt32BE(offset)));
  }
  const raw = unzlibSync(Buffer.concat(idat));
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const cell = size / (count + 8);
  const stride = 1 + Math.ceil(size / 8);
  let wrong = Number.isInteger(cell) && raw.length === stride * size ? 0 : 1;
  for (let y = 0; y < size && wrong === 0; y++) {
    for (let x = 0; x < size; x++) {
      const white = (raw[y * stride + 1 + (x >> 3)] >> (7 - (x & 7))) & 1;
      const row = Math.floor(y / cell) - 4;
      const col = Math.floor(x / cell) - 4;
      const dark = row >= 0 && row < count && col >= 0 && col < count && qr.isDark(row, col);
      if (white === (dark ? 1 : 0)) wrong++;
    }
  }
  expect(wrong, "QR と一致しない画素").toBe(0);
}
