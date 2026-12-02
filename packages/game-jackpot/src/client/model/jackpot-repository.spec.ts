import "reflect-metadata";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { StaleEditError, hashBlob } from "@octopus/sync-engine";
import { installMediaTestEnv } from "../testing/media-test-utils";
import { clearJackpotDevice, makeJackpotServer } from "../testing/jackpot-server";
import type { JackpotRepository } from "./jackpot-repository";
import { jackpotRecordHashes } from "../../server/jackpot-api-contract";
import type { PrizeFields } from "./prize/prize";

installMediaTestEnv();

const fields = (name: string, extra: Partial<PrizeFields> = {}): PrizeFields => ({ name, kakuhen: false, ...extra });
const png = (text: string) => new File([text], "ignored.png", { type: "image/png" });
const mp3 = (text: string) => new Blob([text], { type: "audio/mpeg" });
const files = (entries: Record<string, Blob>) => new Map(Object.entries(entries));

describe("JackpotRepository(正はサーバー)", () => {
  let server: ReturnType<typeof makeJackpotServer>;
  let repo: JackpotRepository;
  const seenOf = async (id: string, target: JackpotRepository = repo) => (await target.getPrizeRows()).find((p) => p.id === id)!.seen;
  const add = (id: string, extra: Partial<PrizeFields> = {}, added?: Map<string, Blob>, target: JackpotRepository = repo) =>
    target.savePrize(id, fields(id, extra), undefined, added);
  const saveScreen = (name: string, value: object, added?: Map<string, Blob>, target: JackpotRepository = repo) =>
    target.saveScreenSetting(name, `${name}-settings`, () => value, added);
  const names = async () => (await server.data()).prizes.map((p: { name: string }) => p.name);
  const screenNames = async () => (await server.data()).screens.map((s: { screenName: string }) => s.screenName);

  beforeEach(async () => {
    await clearJackpotDevice();
    server = makeJackpotServer();
    repo = server.open();
  });

  it("景品の保存はサーバーに書いてから完了し、order は最新から決まる。画面設定と同じ1件のレコードに入る", async () => {
    await add("p1");
    await add("p2");
    await saveScreen("demo", { bgm: "" });
    expect((await server.data()).prizes.map((p: { id: string; order: number }) => [p.id, p.order])).toEqual([["p1", 1], ["p2", 2]]);
    expect(await screenNames()).toEqual(["demo"]);
    expect((await repo.getScreenSettingsByType("demo")).map((s) => s.settingName)).toEqual(["demo-settings"]);
    await repo.savePrize("p1", fields("A2"), await seenOf("p1"));
    expect((await server.data()).prizes.map((p: { name: string; order: number }) => [p.name, p.order])).toEqual([["A2", 1], ["p2", 2]]);
  });

  it("応答が返るまで保存は完了せず、失敗したら reject して控えもサーバーも変わらない", async () => {
    await add("p1");
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const original = server.api.saveRecord;
    server.api.saveRecord = async (a) => {
      await held;
      return original(a);
    };
    let done = false;
    const saving = add("p2").then(() => (done = true));
    await new Promise((r) => setTimeout(r, 0));
    expect(done).toBe(false);
    release();
    await saving;
    server.api.saveRecord = async () => {
      throw new Error("offline");
    };
    await expect(add("p3")).rejects.toThrow("offline");
    expect((await repo.getPrizes()).map((p) => p.id)).toEqual(["p1", "p2"]);
    expect(await names()).toEqual(["p1", "p2"]);
  });

  it("控えが空の端末で景品を追加・画面設定を保存しても、ほかの端末の景品と画面設定は残る", async () => {
    await add("a", { image: "a.png" }, files({ "a.png": png("a") }));
    await saveScreen("demo", { bgm: "" });
    await clearJackpotDevice();
    await add("b", {}, undefined, server.open());
    await clearJackpotDevice();
    await saveScreen("result", { resultBgm: "" }, undefined, server.open());
    expect(await names()).toEqual(["a", "b"]);
    expect(await screenNames()).toEqual(["demo", "result"]);
    expect(await server.blobCount()).toBe(1);
  });

  it("古い控えから別の景品を編集しても、両方の変更が残る", async () => {
    await add("a");
    await add("b");
    const seenA = await seenOf("a");
    const seenB = await seenOf("b");
    await repo.savePrize("a", fields("a2"), seenA);
    await repo.savePrize("b", fields("b2"), seenB);
    expect(await names()).toEqual(["a2", "b2"]);
  });

  it.each([
    ["編集×編集", "edit", "edit"],
    ["編集×削除", "delete", "edit"],
    ["削除×編集", "edit", "delete"],
  ])("同じ景品の %s は、後の保存を StaleEditError で止め、上書きしない", async (_name, theirs, mine) => {
    await add("p1");
    const seen = await seenOf("p1");
    if (theirs === "edit") await repo.savePrize("p1", fields("他の人"), seen);
    else await repo.deletePrizes([seen]);
    const attempt = mine === "edit" ? repo.savePrize("p1", fields("自分"), seen) : repo.deletePrizes([seen]);
    await expect(attempt).rejects.toBeInstanceOf(StaleEditError);
    expect(await names()).toEqual(theirs === "edit" ? ["他の人"] : []);
  });

  it("参照する素材が同じ名前で差し替えられた景品の編集は止める", async () => {
    await add("p1", { image: "a.png" }, files({ "a.png": png("old") }));
    const seen = await seenOf("p1");
    await saveScreen("demo", { bgm: "", items: [{ image: "a.png" }] }, files({ "a.png": png("new!!") }));
    await expect(repo.savePrize("p1", fields("改名", { image: "a.png" }), seen)).rejects.toBeInstanceOf(StaleEditError);
    expect(await names()).toEqual(["p1"]);
  });

  it("複数削除は、1件でも他の人が変えていたら全部中止する", async () => {
    await add("a");
    await add("b");
    const seen = [await seenOf("a"), await seenOf("b")];
    await repo.savePrize("b", fields("b2"), seen[1]);
    await expect(repo.deletePrizes(seen)).rejects.toBeInstanceOf(StaleEditError);
    expect(await names()).toEqual(["a", "b2"]);
  });

  it("応答が失われたあとの押し直し(追加・編集・削除)は、二重にならず成功する", async () => {
    const original = server.api.saveRecord;
    const loseResponse = () => {
      server.api.saveRecord = async (a) => {
        await original(a);
        server.api.saveRecord = original;
        throw new Error("timeout");
      };
    };
    loseResponse();
    await expect(add("p1")).rejects.toThrow("timeout");
    await add("p1");
    expect(await names()).toEqual(["p1"]);
    const seen = await seenOf("p1");
    loseResponse();
    await expect(repo.savePrize("p1", fields("A"), seen)).rejects.toThrow("timeout");
    await repo.savePrize("p1", fields("A"), seen);
    const seen2 = await seenOf("p1");
    loseResponse();
    await expect(repo.deletePrizes([seen2])).rejects.toThrow("timeout");
    await repo.deletePrizes([seen2]);
    expect(await names()).toEqual([]);
  });

  it("画面設定の保存は、最新の値に当てる(別の画面・景品の変更は残る)", async () => {
    await saveScreen("demo", { bgm: "", rounds: 1 });
    await clearJackpotDevice();
    const other = server.open();
    await add("x", {}, undefined, other);
    const seenByChange: unknown[] = [];
    await other.saveScreenSetting("demo", "demo-settings", (current) => {
      seenByChange.push(current);
      return { ...(current as object), rounds: 2 };
    });
    expect(seenByChange).toEqual([{ bgm: "", rounds: 1 }]);
    expect(await names()).toEqual(["x"]);
  });

  it("読むだけではサーバーに何も書かない(版の無い・空のレコードでも)", async () => {
    const save = vi.spyOn(server.api, "saveRecord");
    expect(await repo.readRecord()).toMatchObject({ schemaVersion: 2, prizes: [] });
    await repo.getPrizeRows();
    await repo.pull();
    expect(save).not.toHaveBeenCalled();
  });

  it("控えが無い端末は、読むときにサーバーから取り込む。取り込めなければ空", async () => {
    await add("p1", { image: "a.png" }, files({ "a.png": png("one") }));
    await clearJackpotDevice();
    const other = server.open();
    expect((await other.getPrizes()).map((p) => p.id)).toEqual(["p1"]);
    expect(await other.blobOf("a.png")).not.toBeNull();
    await clearJackpotDevice();
    server.api.getRecord = async () => {
      throw new Error("offline");
    };
    expect(await server.open().getPrizes()).toEqual([]);
  });

  it("壊れた形のレコードは、空と扱わず保存も拒否する", async () => {
    await server.api.saveRecord({ baseVersion: 0, json: JSON.stringify([{ id: "old" }]) });
    await expect(add("p1")).rejects.toThrow("形式");
    expect(jackpotRecordHashes([{ id: "old", hash: "e".repeat(32) }])).toEqual([]);
  });

  it("素材は名前で参照され、同じ名前は1つ。景品と画面設定が参照しなくなるとサーバーのファイルも消える", async () => {
    await add("p1", { image: "a.png", bgm1: "shared.mp3" }, files({ "a.png": png("one"), "shared.mp3": mp3("s"), "unused.mp3": mp3("u") }));
    await saveScreen("demo", { bgm: "shared.mp3" });
    const { media } = await repo.readRecord();
    expect(Object.keys(media).sort()).toEqual(["a.png", "shared.mp3"]);
    expect(media["a.png"]).toMatchObject({ mime: "image/png", size: 3, hash: await hashBlob(png("one")) });
    expect(await server.blobCount()).toBe(2);
    await repo.deletePrizes([await seenOf("p1")]);
    expect(await server.blobCount()).toBe(1);
    expect(await repo.blobOf("shared.mp3")).not.toBeNull();
    await saveScreen("demo", { bgm: "" });
    expect(await server.blobCount()).toBe(0);
  });

  it("参照先の素材が無い保存は、理由を出して何も書かない", async () => {
    await add("p1");
    await expect(add("p2", { image: "missing.png" })).rejects.toMatchObject({ name: "SaveInputError", message: expect.stringContaining("missing.png") });
    await expect(saveScreen("demo", { bgm: "missing.mp3" })).rejects.toThrow("missing.mp3");
    expect(await names()).toEqual(["p1"]);
    expect(await screenNames()).toEqual([]);
  });

  describe("取込は、プレビューで読んだ版のままのときだけ", () => {
    it("景品の取込は景品を置き換え、画面設定は残る。同じ取込の押し直しは成功する", async () => {
      await add("old", { image: "gone.png" }, files({ "gone.png": png("g") }));
      await saveScreen("demo", { bgm: "" });
      const { version } = await repo.readLatest();
      const next = [{ id: "n1", name: "n1", order: 1, kakuhen: false, image: "new.png" }];
      const newFiles = new Map([["new.png", { blob: png("new"), hash: await hashBlob(png("new")) }]]);
      await repo.applyPrizeImport(version, next, newFiles);
      await repo.applyPrizeImport(version, next, newFiles);
      expect(await names()).toEqual(["n1"]);
      expect(await screenNames()).toEqual(["demo"]);
      expect(await server.blobCount()).toBe(1);
    });

    it("プレビューのあとに他の人が変えたら、景品も画面設定も中止する", async () => {
      await add("a");
      const { version } = await repo.readLatest();
      await add("b");
      await expect(repo.applyPrizeImport(version, [], new Map())).rejects.toThrow("プレビューし直してください");
      await expect(repo.importScreenSettings(version, [{ screenName: "demo", settingName: "demo-settings", settingValue: "{}" }])).rejects.toBeInstanceOf(StaleEditError);
      expect(await names()).toEqual(["a", "b"]);
      expect(await screenNames()).toEqual([]);
    });
  });
});
