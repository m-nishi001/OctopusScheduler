import { describe, expect, it } from "vitest";
import { putItem, replaceAtVersion, SaveInputError, StaleEditError } from "../put-item";

type Item = { id: string; v: string; extra?: string };
const a: Item = { id: "a", v: "1" };
const b: Item = { id: "b", v: "1" };

describe("putItem(項目ごとの前提の確認)", () => {
  it("追加は末尾に足し、同じ追加を繰り返しても二重にならない", () => {
    const once = putItem([a], "b", undefined, b);
    expect(once).toEqual([a, b]);
    expect(putItem(once, "b", undefined, b)).toBe(once);
  });

  it("最新が見ていたとおりなら置き換える(位置は保つ)。ほかの項目の変化は影響しない", () => {
    const latest = [a, { ...b, v: "他の人" }];
    expect(putItem(latest, "a", { ...a }, { id: "a", v: "2" })).toEqual([{ id: "a", v: "2" }, latest[1]]);
  });

  it("キーの順と undefined の項目の違いは、同じ内容とみなす", () => {
    expect(putItem([a], "a", { v: "1", id: "a", extra: undefined }, { id: "a", v: "2" })).toEqual([{ id: "a", v: "2" }]);
  });

  it("同じ項目を他の人が変えていたら止める(編集×編集、追加×追加)", () => {
    expect(() => putItem([{ id: "a", v: "他の人" }], "a", a, { id: "a", v: "2" })).toThrow(StaleEditError);
    expect(() => putItem([{ id: "a", v: "他の人" }], "a", undefined, a)).toThrow(StaleEditError);
  });

  it("編集×削除、削除×編集も止める。削除は、すでに無ければ成功", () => {
    expect(() => putItem([], "a", a, { id: "a", v: "2" })).toThrow(StaleEditError);
    expect(() => putItem([{ id: "a", v: "他の人" }], "a", a, undefined)).toThrow(StaleEditError);
    expect(putItem([a, b], "a", a, undefined)).toEqual([b]);
    const gone = [b];
    expect(putItem(gone, "a", a, undefined)).toBe(gone);
  });
});

describe("replaceAtVersion(取込: プレビューで読んだ版のままのときだけ)", () => {
  const replace = (next: string[]) => () => next;

  it("版が同じなら適用する", () => {
    expect(replaceAtVersion(["a"], 3, 3, replace(["b"]))).toEqual(["b"]);
  });

  it("版が違っても、内容が変わらない(押し直し)なら、最新をそのまま返す", () => {
    const latest = ["b"];
    expect(replaceAtVersion(latest, 4, 3, replace(["b"]))).toBe(latest);
  });

  it("版が違い、内容が変わるなら止める。適用できない場合も止める", () => {
    expect(() => replaceAtVersion(["a"], 4, 3, replace(["b"]))).toThrow("プレビューし直してください");
    expect(() =>
      replaceAtVersion(["a"], 4, 3, () => {
        throw new Error("broken");
      })
    ).toThrow(StaleEditError);
  });
});

describe("SaveInputError", () => {
  it("利用者が直せる入力の誤り。画面はメッセージをそのまま出す", () => {
    const e = new SaveInputError("名前が空です");
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe("SaveInputError");
    expect(e.message).toBe("名前が空です");
  });
});
