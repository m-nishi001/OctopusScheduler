import { describe, expect, it } from "vitest";
import { zipSync } from "fflate";
import { buildZip, buildZipOfCsvs, buildZipOfFiles, readZip } from "./zip";

const bytes = (...n: number[]) => new Uint8Array(n);

describe("zip", () => {
  it("CSV と素材を書いて読み戻せる", () => {
    const zip = buildZip("items.csv", "ID\r\n", new Map([["a.png", bytes(1, 2)], ["b.mp3", bytes(3)]]));
    const out = readZip(zip);
    expect(new TextDecoder().decode(out.csv!)).toBe("ID\r\n");
    expect([...out.media.keys()]).toEqual(["a.png", "b.mp3"]);
    expect([...out.media.get("a.png")!]).toEqual([1, 2]);
  });

  it("同じファイル名の素材は1回だけ入れる", () => {
    const zip = buildZip("items.csv", "", [["a.png", bytes(1)], ["a.png", bytes(1)], ["b.png", bytes(2)]]);
    expect(Object.keys(zip.length ? readZipNames(zip) : {})).toEqual(["items.csv", "media/a.png", "media/b.png"]);
  });

  it("__MACOSX とドットで始まるファイル、フォルダは無視する", () => {
    const zip = zipSync({
      "x.csv": bytes(65),
      "__MACOSX/._x.csv": bytes(1),
      "media/.DS_Store": bytes(1),
      "media/a.png": bytes(9),
    });
    const out = readZip(zip);
    expect(out.csv).not.toBeNull();
    expect([...out.media.keys()]).toEqual(["a.png"]);
  });

  it("CSV を複数入れた ZIP を読み戻せる(csvs にすべて、csv に最初の1つ)", () => {
    const zip = buildZipOfCsvs([["a.csv", "A\r\n"], ["b.csv", "B\r\n"]], [["x.png", bytes(1)]]);
    const out = readZip(zip);
    expect([...out.csvs.keys()]).toEqual(["a.csv", "b.csv"]);
    expect(new TextDecoder().decode(out.csvs.get("b.csv")!)).toBe("B\r\n");
    expect(new TextDecoder().decode(out.csv!)).toBe("A\r\n");
    expect([...out.media.keys()]).toEqual(["x.png"]);
  });

  it("CSV が無い ZIP は csv が null", () => {
    expect(readZip(zipSync({ "media/a.png": bytes(1) })).csv).toBeNull();
  });
});

import { unzipSync } from "fflate";
function readZipNames(zip: Uint8Array): Record<string, Uint8Array> {
  return unzipSync(zip);
}

describe("buildZipOfFiles", () => {
  it("任意のパスに入れて読み戻せる(日本語のファイル名も)", () => {
    const zip = buildZipOfFiles([["u1_架空 太郎.png", bytes(1, 2, 3)], ["sub/b.bin", bytes(4)]]);
    const out = unzipSync(zip);
    expect(Object.keys(out)).toEqual(["u1_架空 太郎.png", "sub/b.bin"]);
    expect([...out["u1_架空 太郎.png"]]).toEqual([1, 2, 3]);
    expect([...out["sub/b.bin"]]).toEqual([4]);
    // 汎用ビットフラグの11ビット目(ファイル名は UTF-8)が立つ。展開ソフトで文字化けしないため。
    expect(new DataView(zip.buffer, zip.byteOffset).getUint16(6, true) & 0x800).toBe(0x800);
  });

  it("再圧縮しない(無圧縮で格納する)", () => {
    const data = new Uint8Array(1000);
    const zip = buildZipOfFiles([["a.bin", data]]);
    expect(new DataView(zip.buffer, zip.byteOffset).getUint16(8, true)).toBe(0);
    expect(zip.length).toBeGreaterThan(data.length);
  });

  it("同じパスは先のものを残す", () => {
    const out = unzipSync(buildZipOfFiles([["a.png", bytes(1)], ["a.png", bytes(2)]]));
    expect(Object.keys(out)).toEqual(["a.png"]);
    expect([...out["a.png"]]).toEqual([1]);
  });
});
