import "reflect-metadata";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { FixedConcurrencyPolicy, InMemoryKeyValueStorage, createFakeBlobApiClient } from "@octopus/infrastructures/testing";
import { createHashedBlobStore, StorageModule } from "@octopus/infrastructures/compositions";
import { LocalStorageService } from "@octopus/client-common/storage/local-storage-service";
import { StaleEditError, hashBlob } from "@octopus/sync-engine";
import { QuizRepository } from "./quiz-repository";
import { Quiz } from "./quiz";
import { QUIZ_RECORD_FILE, quizRecordHashes } from "../../server/quiz-api-contract";

/** サーバーの実装(ハッシュのファイル置き場と版付きの保存)をそのまま使う、メモリ上のサーバー。 */
function makeServer() {
  const store = createHashedBlobStore(StorageModule.Quiz);
  const deps = { storage: new InMemoryKeyValueStorage() };
  const api = {
    getRecord: async () => store.getVersionedRecord(deps, { fileName: QUIZ_RECORD_FILE }),
    saveRecord: async (a: { baseVersion: number; json: string }) => store.saveVersionedRecord(deps, { fileName: QUIZ_RECORD_FILE, ...a }, quizRecordHashes),
    existsBlobs: async (a: { hashes: string[] }) => store.exists(deps, a),
    putBlob: async (a: { hash: string; dataUrl: string }) => store.put(deps, a),
    getBlob: async (a: { hash: string }) => store.get(deps, a),
  };
  /** サーバーに残っているハッシュのファイルの数。 */
  const blobCount = async () => (await deps.storage.listByPrefix("quiz-game/assets/")).length;
  const data = async () => JSON.parse((await api.getRecord()).json!).data;
  return { api, client: createFakeBlobApiClient(store, deps), blobCount, data };
}

function makeQuiz(overrides: Partial<ConstructorParameters<typeof Quiz>[0]> = {}): Quiz {
  return new Quiz({
    id: "q1",
    title: "Quiz 1",
    question: "What?",
    options: [{ no: 1, text: "A", color: "red", image: null }],
    correctNo: 1,
    timeLimit: 30,
    bgm: null,
    ...overrides,
  } as any);
}

const img = (text: string) => new Blob([text], { type: "image/png" });

/** この端末の控えを消す(別の端末になる)。 */
async function clearLocal() {
  await new LocalStorageService("quiz-game", "QuizData").clear();
  await new LocalStorageService("quiz-game-blobs", "Blobs").clear();
}

describe("QuizRepository(正はサーバー)", () => {
  let server: ReturnType<typeof makeServer>;
  let repo: QuizRepository;
  const open = () => new QuizRepository(server.api as any, server.client, new FixedConcurrencyPolicy(5));
  /** 追加・編集(`seen` は、いま控えに表示されている内容)。 */
  const save = async (quiz: Quiz, target: QuizRepository = repo) => target.saveQuiz(quiz, (await target.getQuizById(quiz.id))?.seen);
  const seenOf = async (id: string, target: QuizRepository = repo) => (await target.getQuizById(id))!.seen!;
  const remove = async (...ids: string[]) => repo.deleteQuizzes(await Promise.all(ids.map((id) => seenOf(id))));
  const titles = async () => (await server.data()).quizzes.map((q: { title: string }) => q.title);

  beforeEach(async () => {
    await clearLocal();
    server = makeServer();
    repo = open();
  });

  it("保存はサーバーに書いてから完了し、読み戻せる。同じ id は置き換わる", async () => {
    await save(makeQuiz({ title: "A" }));
    expect(await titles()).toEqual(["A"]);
    await save(makeQuiz({ title: "B" }));
    await save(makeQuiz({ id: "q2" }));
    expect(await titles()).toEqual(["B", "Quiz 1"]);
    expect((await repo.getAllQuizzes()).map((q) => q.title)).toEqual(["B", "Quiz 1"]);
    expect(await repo.getQuizById("nope")).toBeNull();
  });

  it("保存の通信が失敗したら reject し、控えもサーバーも変わらない", async () => {
    await save(makeQuiz({ title: "A" }));
    vi.spyOn(server.api, "saveRecord").mockRejectedValueOnce(new Error("offline"));
    await expect(save(makeQuiz({ title: "B" }))).rejects.toThrow("offline");
    expect((await repo.getAllQuizzes()).map((q) => q.title)).toEqual(["A"]);
    expect(await titles()).toEqual(["A"]);
  });

  it("控えが空の端末で追加しても、ほかの端末のクイズは残る", async () => {
    await save(makeQuiz({ id: "a", title: "a" }));
    await clearLocal();
    await open().saveQuiz(makeQuiz({ id: "b", title: "b" }), undefined);
    expect(await titles()).toEqual(["a", "b"]);
  });

  it("古い控えの端末が別のクイズを編集しても、両方の変更が残る", async () => {
    await save(makeQuiz({ id: "a", title: "a" }));
    await save(makeQuiz({ id: "b", title: "b" }));
    const seenA = await seenOf("a");
    const seenB = await seenOf("b");
    await repo.saveQuiz(makeQuiz({ id: "a", title: "a2" }), seenA);
    await repo.saveQuiz(makeQuiz({ id: "b", title: "b2" }), seenB);
    expect(await titles()).toEqual(["a2", "b2"]);
  });

  it.each([
    ["編集×編集", "edit", "edit"],
    ["編集×削除", "delete", "edit"],
    ["削除×編集", "edit", "delete"],
  ])("同じクイズの %s は、後の保存を StaleEditError で止め、上書きしない", async (_name, theirs, mine) => {
    await save(makeQuiz({ title: "元" }));
    const seen = await seenOf("q1"); // 画面を開いた時点
    if (theirs === "edit") await repo.saveQuiz(makeQuiz({ title: "他の人" }), seen);
    else await repo.deleteQuizzes([seen]);
    const attempt = mine === "edit" ? repo.saveQuiz(makeQuiz({ title: "自分" }), seen) : repo.deleteQuizzes([seen]);
    await expect(attempt).rejects.toBeInstanceOf(StaleEditError);
    expect(await titles()).toEqual(theirs === "edit" ? ["他の人"] : []);
  });

  it("複数の削除は、1件でも他の人が変えていたら全部やめる", async () => {
    await save(makeQuiz({ id: "a", title: "a" }));
    await save(makeQuiz({ id: "b", title: "b" }));
    const seen = [await seenOf("a"), await seenOf("b")];
    await save(makeQuiz({ id: "b", title: "b2" }));
    await expect(repo.deleteQuizzes(seen)).rejects.toBeInstanceOf(StaleEditError);
    expect(await titles()).toEqual(["a", "b2"]);
  });

  it("表示していた素材が同じ名前で差し替えられていたら、そのクイズの保存は止める", async () => {
    const bgm = (text: string) => new File([text], "bgm.wav", { type: "audio/wav" });
    await save(makeQuiz({ id: "a", bgm: bgm("old") }));
    const seen = await seenOf("a");
    await save(makeQuiz({ id: "b", bgm: bgm("new!") })); // 共有の素材の差し替え
    await expect(repo.saveQuiz(makeQuiz({ id: "a", title: "題の変更", bgm: bgm("old") }), seen)).rejects.toBeInstanceOf(StaleEditError);
    expect((await server.data()).media["bgm.wav"].size).toBe(4);
  });

  it("保存の応答が失われたあとに押し直しても、二重にならない", async () => {
    const original = server.api.saveRecord;
    vi.spyOn(server.api, "saveRecord").mockImplementationOnce(async (a) => {
      await original(a);
      throw new Error("response lost");
    });
    await expect(repo.saveQuiz(makeQuiz(), undefined)).rejects.toThrow("response lost");
    await repo.saveQuiz(makeQuiz(), undefined);
    expect((await server.data()).quizzes).toHaveLength(1);
  });

  it("端末にまだ無いファイルを持つクイズを編集して保存しても、参照は残り、サーバーのファイルは消えない", async () => {
    await save(
      makeQuiz({
        options: [{ no: 1, text: "A", color: "red", image: new File(["one"], "one.png", { type: "image/png" }) }],
        bgm: new File(["bgm"], "bgm.mp3", { type: "audio/mpeg" }),
        settings: { correctBgm: null, prizeImage: new File(["prize"], "prize.png", { type: "image/png" }), prizeName: "", prizeBgm: null, introBgm: null, rankingBgm: null },
      })
    );
    const uploaded = await server.blobCount();
    await new LocalStorageService("quiz-game-blobs", "Blobs").clear(); // ファイルの取得がまだ(失敗し続けている)端末

    const loaded = (await repo.getAllQuizzes())[0];
    expect(loaded.bgm).toBeNull();
    await repo.saveQuiz(new Quiz({ ...loaded, title: "編集後" }), loaded.seen);

    expect((await server.data()).quizzes[0]).toMatchObject({ title: "編集後", bgm: "bgm.mp3", options: [{ image: "one.png" }], settings: { prizeImage: "prize.png" } });
    expect(await server.blobCount()).toBe(uploaded);
  });

  it("画像はハッシュで参照され、ファイルは一覧より先にサーバーへ上がる", async () => {
    await save(makeQuiz({ options: [{ no: 1, text: "A", color: "red", image: img("one") }], bgm: img("bgm") as any }));
    expect(await server.blobCount()).toBe(2);
    const { quizzes, media } = await server.data();
    expect(media[quizzes[0].options[0].image].hash).toMatch(/^[0-9a-f]{32}$/);
  });

  it("削除すると、サーバーの一覧からもファイルからも消え、pull しても戻らない", async () => {
    for (const id of ["a", "b", "c"]) {
      await save(makeQuiz({ id, options: [{ no: 1, text: id, color: "red", image: img(`img-${id}`) }] }));
    }
    expect(await server.blobCount()).toBe(3);
    await remove("a", "b", "c");
    expect(await server.data()).toEqual({ quizzes: [], media: {} });
    expect(await server.blobCount()).toBe(0);
    await repo.pull();
    expect(await repo.getAllQuizzes()).toEqual([]);
  });

  it("別の端末は pull で一覧とファイルを取り込む。削除も次の pull で反映される", async () => {
    await save(makeQuiz({ id: "x", options: [{ no: 1, text: "A", color: "red", image: img("pic") }] }));
    await clearLocal();
    const other = open();
    await other.pull();
    expect((await other.getQuizById("x"))!.options[0].image).not.toBeNull();
    await other.deleteQuizzes([await seenOf("x", other)]);
    await clearLocal();
    const third = open();
    await third.pull();
    expect(await third.getAllQuizzes()).toEqual([]);
    expect(await server.blobCount()).toBe(0);
  });

  it("サーバーにファイルだけが残っていても、クイズは作られない(ファイルから項目を作る道筋が無い)", async () => {
    await server.api.putBlob({ hash: "d".repeat(32), dataUrl: "data:image/png;base64,QUJD" });
    await repo.pull();
    expect(await repo.getAllQuizzes()).toEqual([]);
  });

  it("素材は名前で参照され、10問が同じBGMを使っても索引もサーバーのファイルも1つ", async () => {
    const bgm = () => new File(["bgm"], "bgm.wav", { type: "audio/wav" });
    for (let i = 0; i < 10; i++) await save(makeQuiz({ id: `q${i}`, bgm: bgm() as any }));
    const { media, quizzes } = await repo.readRecord();
    expect(Object.keys(media)).toEqual(["bgm.wav"]);
    expect(media["bgm.wav"]).toMatchObject({ mime: "audio/wav", size: 3 });
    expect(quizzes.every((q) => q.bgm === "bgm.wav")).toBe(true);
    expect(await server.blobCount()).toBe(1);
    expect(((await repo.getAllQuizzes())[0].bgm as File).name).toBe("bgm.wav");
  });

  it("使われなくなった素材は索引から消え、サーバーからも消える", async () => {
    await save(makeQuiz({ id: "a", bgm: new File(["x"], "a.wav") as any }));
    await save(makeQuiz({ id: "b", bgm: new File(["y"], "b.wav") as any }));
    expect(await server.blobCount()).toBe(2);
    await remove("a");
    expect(Object.keys((await repo.readRecord()).media)).toEqual(["b.wav"]);
    expect(await server.blobCount()).toBe(1);
  });

  it("同じ名前で中身が違う素材を保存すると、その名前を使うほかのクイズも新しい中身になる(共有の素材の差し替え)", async () => {
    await save(makeQuiz({ id: "a", bgm: new File(["old"], "bgm.wav") as any }));
    await save(makeQuiz({ id: "b", bgm: new File(["new!"], "bgm.wav") as any }));
    const { media } = await repo.readRecord();
    expect(Object.keys(media)).toEqual(["bgm.wav"]);
    expect(media["bgm.wav"].size).toBe(4);
  });

  it("1つのクイズの中で、同じ名前の別のファイルは保存できない", async () => {
    const options = [
      { no: 1, text: "A", color: "red", image: new File(["1"], "p.png") },
      { no: 2, text: "B", color: "red", image: new File(["2"], "p.png") },
    ];
    await expect(save(makeQuiz({ options } as any))).rejects.toThrow("p.png");
  });

  const wavBlob = (text: string) => new Blob([text], { type: "audio/wav" });
  const importRows = [
    { id: "a", title: "A", question: "?", options: [], correctNo: 1, timeLimit: 30, bgm: "s.wav" },
    { id: "b", title: "B", question: "?", options: [], correctNo: 1, timeLimit: 30, bgm: "s.wav" },
  ];
  const importFiles = async () =>
    new Map(await Promise.all(["s.wav", "unused.wav"].map(async (name) => [name, { blob: wavBlob(name), hash: await hashBlob(wavBlob(name)) }] as const)));

  it("applyImport は使う素材だけを上げて、一覧を1回だけ書く。押し直しても書き直さない", async () => {
    const write = vi.spyOn(server.api, "saveRecord");
    const { version } = await repo.readLatest();
    await repo.applyImport(version, importRows, await importFiles());
    expect(Object.keys((await repo.readRecord()).media)).toEqual(["s.wav"]);
    expect(await server.blobCount()).toBe(1);
    await repo.applyImport(version, importRows, await importFiles());
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("applyImport は、プレビューのあとに他の人が保存していたら中止し、上書きしない", async () => {
    const { version } = await repo.readLatest();
    await save(makeQuiz({ id: "other", title: "他の人" }));
    await expect(repo.applyImport(version, importRows, await importFiles())).rejects.toThrow("プレビューし直して");
    expect(await titles()).toEqual(["他の人"]);
  });

  it("applyImport で、素材が無い名前を参照していれば書かずに例外", async () => {
    const next = [{ id: "a", title: "A", question: "?", options: [], correctNo: 1, timeLimit: 30, bgm: "nope.wav" }];
    await expect(repo.applyImport(0, next, new Map())).rejects.toThrow("nope.wav");
    expect((await server.api.getRecord()).json).toBeNull();
  });

  it("サーバーのレコードが以前の形式なら、空と扱わず、保存も断る", async () => {
    vi.spyOn(server.api, "getRecord").mockResolvedValue({ json: JSON.stringify({ updatedAt: 1, data: { quizzes: [], media: {} } }) });
    const write = vi.spyOn(server.api, "saveRecord");
    await expect(repo.pull()).rejects.toThrow();
    await expect(repo.saveQuiz(makeQuiz(), undefined)).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
  });
});
