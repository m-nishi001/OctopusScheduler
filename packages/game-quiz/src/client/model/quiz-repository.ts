import { readSyncGuard } from "@octopus/client-common/storage/app-indexeddb-manager";
import { inject, injectable } from "tsyringe";
import {
  BLOB_HASH_PATTERN,
  HashedBlobStore,
  SaveInputError,
  ServerRecord,
  VersionedRecordCache,
  hashBlob,
} from "@octopus/sync-engine";
import type { CommitOptions, HashedBlobRemote, UploadProgress } from "@octopus/sync-engine";
import { extensionOfMime } from "@octopus/table-io";
import { IApiClientToken, IConcurrencyPolicyToken } from "@octopus/infrastructures/interfaces";
import type { IApiClient, IConcurrencyPolicy, VersionedRecord } from "@octopus/infrastructures/interfaces";
import { IQuizGameApiToken, QUIZ_BLOB_ROUTE, quizMediaNames, quizRecordHashes } from "../../server/quiz-api-contract";
import type { QuizGameApi, QuizMediaInfo, QuizRecord, QuizRecordEntry } from "../../server/quiz-api-contract";
import { Quiz } from "./quiz";
import type { QuizFileSlot, UnloadedFiles } from "./quiz";
import { decodeQuizRecord, emptyQuizRecord, putQuiz, quizItemOf, replaceQuizzes } from "./quiz-record";
import type { QuizItem } from "./quiz-record";

/** `records:changed` で知らせる、クイズの一覧の種類の名前。 */
export const QUIZ_RECORD_KIND = "quizzes";

/** 保存はサーバーの応答まで待つ(GAS は時間がかかる)。 */
const SAVE_TIMEOUT_MS = 180_000;

/** 取り込む素材1つ: 中身とそのハッシュ(`hashBlob`)。 */
export interface ImportedFile {
  blob: Blob;
  hash: string;
}

type OnProgress = (progress: UploadProgress) => void;

/**
 * クイズの保存先。正はサーバーの「クイズの一覧1件」(版付き)で、この端末(IndexedDB)は pull と保存の成功で更新する控え。
 * 一覧 `data` は `{ quizzes, media }`。画像・音声はクイズからファイル名(素材の名前)で参照し、同じ名前は同じ素材として1つだけ持つ。
 * `media`(名前 → ハッシュなど)は状態として持たず、一覧を書くたびにクイズが参照している名前から作り直す。
 * 保存は常にサーバーの最新に当てる(`putQuiz`)。控えを元に一覧全体を送ることはない。
 * 素材の中身はハッシュを名前にした別の置き場に置く。削除は一覧から外すだけで、サーバーが一覧を書くときに、外れたハッシュのファイルを消す。
 */
@injectable()
export class QuizRepository {
  private readonly blobs = new HashedBlobStore("quiz-game-blobs", "Blobs");
  private readonly record: ServerRecord<QuizRecord>;

  constructor(
    @inject(IQuizGameApiToken) private readonly quizApi: QuizGameApi,
    @inject(IApiClientToken) private readonly apiClient: IApiClient,
    @inject(IConcurrencyPolicyToken) policy: IConcurrencyPolicy
  ) {
    this.record = new ServerRecord<QuizRecord>({
      kind: QUIZ_RECORD_KIND,
      cache: new VersionedRecordCache<QuizRecord>("quiz-game", "QuizData"),
      local: this.blobs,
      remote: {
        record: {
          read: async () => (await this.quizApi.getRecord({})).json,
          save: (args) => this.quizApi.saveRecord(args, { timeout: SAVE_TIMEOUT_MS }),
        },
        blobs: this.blobRemote(),
      },
      decode: decodeQuizRecord,
      hashesOf: (data) => quizRecordHashes(data).filter((h) => BLOB_HASH_PATTERN.test(h)),
      pool: { concurrency: policy.maxConcurrency(QUIZ_RECORD_KIND) },
      ready: async () => {
        if ((await readSyncGuard(QUIZ_RECORD_KIND)).mode === "blocked") {
          throw new Error("この端末の古いデータを消し終えていません。ログインし直してください。");
        }
      },
    });
  }

  /** この端末の控えの一覧(クイズと素材の索引)。まだ受け取っていなければ空。 */
  async readRecord(): Promise<QuizRecord> {
    return (await this.record.cached())?.data ?? emptyQuizRecord();
  }

  /** サーバーの最新の一覧と版(取込のプレビュー用。控えにも反映する)。 */
  readLatest(): Promise<VersionedRecord<QuizRecord>> {
    return this.record.readLatest();
  }

  /** サーバーの一覧と素材を、この端末の控えに取り込む。失敗は例外。 */
  pull(): Promise<void> {
    return this.record.pull();
  }

  /** 素材の中身(ハッシュで引く)。まだ手元に無ければ null。 */
  blobOf(hash: string): Promise<Blob | null> {
    return this.blobs.get(hash);
  }

  async getQuizById(id: string): Promise<Quiz | null> {
    return (await this.getAllQuizzes()).find((q) => q.id === id) ?? null;
  }

  async getAllQuizzes(): Promise<Quiz[]> {
    const { quizzes, media } = await this.readRecord();
    return Promise.all(quizzes.map((entry) => this.fromEntry(entry, media)));
  }

  /**
   * 1件を保存する。`seen` は編集を始めたときに表示していた内容(`Quiz.seen`。追加なら undefined)。
   * 他の人が同じクイズを変えていたら `StaleEditError`。サーバーが保存を確かめるまで完了しない。
   */
  async saveQuiz(quiz: Quiz, seen: QuizItem | undefined, onProgress?: OnProgress): Promise<void> {
    const { entry, staged, files } = await this.toEntry(quiz, seen);
    await this.record.commit((latest) => putQuiz(latest, entry.id, seen, entry, staged), { added: files, onProgress });
  }

  /** 表示していたクイズを消す(一覧の書き込みは1回)。1件でも他の人が変えていたら、全部中止する。 */
  async deleteQuizzes(seen: readonly QuizItem[]): Promise<void> {
    await this.record.commit((latest) => seen.reduce((record, item) => putQuiz(record, item.id, item, undefined), latest));
  }

  /** 取り込みを反映する(`next` が取込後のクイズの全部)。`previewVersion` はプレビューで読んだ版で、変わっていたら中止する。 */
  async applyImport(
    previewVersion: number,
    next: readonly QuizRecordEntry[],
    newFiles: ReadonlyMap<string, ImportedFile>,
    onProgress?: OnProgress
  ): Promise<void> {
    const used = new Set(next.flatMap(quizMediaNames));
    const files = [...newFiles].filter(([name]) => used.has(name));
    const staged = new Map(files.map(([name, f]) => [name, { hash: f.hash, mime: f.blob.type, size: f.blob.size }] as const));
    const options: CommitOptions = { added: new Map(files.map(([, f]) => [f.hash, f.blob])), onProgress };
    await this.record.commit((latest, version) => replaceQuizzes(latest, version, previewVersion, next, staged), options);
  }

  private blobRemote(): HashedBlobRemote {
    return {
      exists: async (hashes) => (await this.quizApi.existsBlobs({ hashes })).existing,
      put: (hash, blob) => this.apiClient.putBlob(QUIZ_BLOB_ROUTE, hash, blob),
      get: (hash) => this.apiClient.getBlob(QUIZ_BLOB_ROUTE, hash),
    };
  }

  /**
   * クイズを一覧の1件にする。ファイルは置き場に入れ、名前(`File` ならそのファイル名)で参照する。
   * 同じクイズの中で、同じ名前の別のファイルがあれば例外。
   */
  private async toEntry(
    q: Quiz,
    seen: QuizItem | undefined
  ): Promise<{ entry: QuizRecordEntry; staged: Map<string, QuizMediaInfo>; files: Map<string, Blob> }> {
    const staged = new Map<string, QuizMediaInfo>();
    const files = new Map<string, Blob>();
    const refOf = async (blob: Blob | null | undefined, unloaded?: string): Promise<string | null> => {
      // 読み込んだときに端末に無かったファイルは、選び直されていなければ参照を残す(一覧から外れていれば残さない)
      if (!blob) return unloaded && seen && unloaded in seen.media ? unloaded : null;
      const hash = await hashBlob(blob);
      const name = blob instanceof File && blob.name ? blob.name : `${hash}${extensionOfMime(blob.type)}`;
      const prev = staged.get(name);
      if (prev && prev.hash !== hash) throw new SaveInputError(`同じ名前「${name}」の別のファイルが、1つのクイズに含まれています`);
      files.set(hash, blob);
      staged.set(name, { hash, mime: blob.type, size: blob.size });
      return name;
    };
    const s = q.settings;
    const entry: QuizRecordEntry = {
      id: q.id,
      title: q.title,
      question: q.question,
      options: await Promise.all(q.options.map(async (o) => ({ no: o.no, text: o.text, color: o.color, image: await refOf(o.image, o.unloadedImage) }))),
      correctNo: q.correctNo,
      timeLimit: q.timeLimit,
      bgm: await refOf(q.bgm, q.unloaded?.bgm),
      settings: s
        ? {
            correctBgm: await refOf(s.correctBgm, q.unloaded?.correctBgm),
            prizeImage: await refOf(s.prizeImage, q.unloaded?.prizeImage),
            prizeName: s.prizeName ?? "",
            prizeBgm: await refOf(s.prizeBgm, q.unloaded?.prizeBgm),
            introBgm: await refOf(s.introBgm, q.unloaded?.introBgm),
            rankingBgm: await refOf(s.rankingBgm, q.unloaded?.rankingBgm),
          }
        : undefined,
    };
    return { entry, staged, files };
  }

  /** まだ手元に無いファイル(取得の途中)は null のまま返す。ファイルは名前を持つ `File` で返す(保存し直しても同じ名前で参照される)。 */
  private async fromEntry(e: QuizRecordEntry, media: Readonly<Record<string, QuizMediaInfo>>): Promise<Quiz> {
    const unloaded: UnloadedFiles = {};
    const blobOf = async (name: string | null | undefined, onMissing?: (name: string) => void): Promise<Blob | null> => {
      const info = name ? media[name] : undefined;
      const blob = info ? await this.blobs.get(info.hash) : null;
      if (info && !blob) onMissing?.(name!);
      return blob ? new File([blob], name!, { type: info!.mime || blob.type }) : null;
    };
    const slot = (key: QuizFileSlot, name: string | null | undefined) => blobOf(name, (missing) => (unloaded[key] = missing));
    const s = e.settings;
    return new Quiz({
      id: e.id,
      title: e.title,
      question: e.question,
      options: await Promise.all(
        e.options.map(async (o) => {
          let unloadedImage: string | undefined;
          const image = await blobOf(o.image, (missing) => (unloadedImage = missing));
          return { no: o.no, text: o.text, color: o.color, image, unloadedImage };
        })
      ),
      correctNo: e.correctNo,
      timeLimit: e.timeLimit,
      bgm: await slot("bgm", e.bgm),
      settings: s
        ? {
            correctBgm: await slot("correctBgm", s.correctBgm),
            prizeImage: await slot("prizeImage", s.prizeImage),
            prizeName: s.prizeName,
            prizeBgm: await slot("prizeBgm", s.prizeBgm),
            introBgm: await slot("introBgm", s.introBgm),
            rankingBgm: await slot("rankingBgm", s.rankingBgm),
          }
        : undefined,
      unloaded,
      seen: quizItemOf(e, media),
    });
  }
}
