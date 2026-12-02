/**
 * 正がサーバーのレコード1件。端末の控え(IndexedDB)は pull と保存の成功でだけ更新し、保存はサーバーの応答まで待つ。
 */
import { eventBus } from "@octopus/client-common/events/event-bus";
import { LocalStorageService } from "@octopus/client-common/storage/local-storage-service";
import type { VersionedRecord } from "@octopus/infrastructures/interfaces";
import { commitRecordChange, decodeRecord } from "./commit-record";
import type { CommitDeps, CommitOptions, RecordRemote } from "./commit-record";
import { downloadMissingBlobs } from "./hashed-blobs";
import type { HashedBlobLocal, HashedBlobRemote } from "./hashed-blobs";
import { mapPool } from "./pool/promise-pool";
import { StaleEditError } from "./put-item";

const RECORD_KEY = "record";
/** 同じデータベースの控えの読み書きを順番に並べるための待ち行列(データベースごと)。 */
const queues = new Map<string, Promise<unknown>>();

/** ファイルを参照しないレコードの、置き場。 */
export const NO_BLOBS: { local: HashedBlobLocal; remote: HashedBlobRemote } = {
  local: { has: async () => true, get: async () => null, put: async () => undefined },
  remote: { exists: async () => [], put: async () => undefined, get: async () => null },
};

/** この端末の控え。版が大きいときだけ書くので、遅れて返った読み込みが、直後の保存を巻き戻さない。 */
export class VersionedRecordCache<T> {
  private opened: LocalStorageService | null = null;

  constructor(
    private readonly dbName: string,
    private readonly storeName: string
  ) {}

  /** 最初に使うときに開く(同じデータベースの複数のストアを同時に初めて開くと、IndexedDB の版の更新が重なるので、順番の中で開く)。 */
  private get storage(): LocalStorageService {
    return (this.opened ??= new LocalStorageService(this.dbName, this.storeName));
  }

  private enqueue<R>(task: () => Promise<R>): Promise<R> {
    const run = (queues.get(this.dbName) ?? Promise.resolve()).then(task, task);
    queues.set(
      this.dbName,
      run.catch(() => undefined)
    );
    return run;
  }

  /** 控え。まだ無い・版の無い以前の形なら null。 */
  private async readNow(): Promise<VersionedRecord<T> | null> {
    const stored = await this.storage.get<Partial<VersionedRecord<T>>>(RECORD_KEY);
    return typeof stored?.version === "number" ? (stored as VersionedRecord<T>) : null;
  }

  read(): Promise<VersionedRecord<T> | null> {
    return this.enqueue(() => this.readNow());
  }

  /** 控えが無いか、版が大きいときだけ書く。書いたら true。 */
  replaceIfNewer(next: VersionedRecord<T>): Promise<boolean> {
    return this.enqueue(async () => {
      const current = await this.readNow();
      if (current && current.version >= next.version) return false;
      await this.storage.save(RECORD_KEY, next);
      return true;
    });
  }
}

export interface ServerRecordOptions<T> extends Omit<CommitDeps<T>, "remote"> {
  /** `records:changed` で知らせる種類の名前。 */
  kind: string;
  cache: VersionedRecordCache<T>;
  local: HashedBlobLocal & { collectGarbage?(referenced: ReadonlySet<string>): Promise<number> };
  remote: { record: RecordRemote; blobs: HashedBlobRemote };
}

/** 版付きのレコード1件と、その端末の控え。読み込みは pull、書き込みは commit だけ。 */
export class ServerRecord<T> {
  private pulling: Promise<void> | null = null;

  constructor(private readonly options: ServerRecordOptions<T>) {}

  /** 端末の控え。一度も受け取っていなければ null。 */
  cached(): Promise<VersionedRecord<T> | null> {
    return this.options.cache.read();
  }

  private changed(): void {
    eventBus.emit("records:changed", { kind: this.options.kind });
  }

  /** サーバーの最新を読んで控えに反映する(ファイルは取らない)。 */
  async readLatest(): Promise<VersionedRecord<T>> {
    const latest = decodeRecord(await this.options.remote.record.read(), this.options.decode);
    if (await this.options.cache.replaceIfNewer(latest)) this.changed();
    return latest;
  }

  /** サーバーを読み、控えと足りないファイルを揃える。同時に呼ばれたら1回にまとめる。失敗は例外。 */
  pull(): Promise<void> {
    this.pulling ??= this.pullOnce().finally(() => {
      this.pulling = null;
    });
    return this.pulling;
  }

  /** 一覧にあって端末に無いファイルを取る。取れたら変更を知らせる。 */
  private async fetchMissing(data: T): Promise<void> {
    const { local, remote, hashesOf, pool } = this.options;
    let got = false;
    try {
      await downloadMissingBlobs(
        {
          has: (h) => local.has(h),
          get: (h) => local.get(h),
          put: async (h, blob) => {
            await local.put(h, blob);
            got = true;
          },
        },
        remote.blobs,
        hashesOf(data),
        pool
      );
    } finally {
      if (got) this.changed();
    }
  }

  private async pullOnce(): Promise<void> {
    const { cache, local, remote, decode, hashesOf, pool } = this.options;
    const latest = decodeRecord(await remote.record.read(), decode);
    // 先にファイルを全部取ってから一覧を置き換える(一覧だけ新しくて画像が無い状態を見せない)。
    // 取得に失敗したら控えは触らず例外を伝える(中途半端な状態を残さない。次の pull で揃う)。
    // 控えが新しくて置き換わらない場合に取ったファイルは、後の掃除(猶予つき)で消えるだけで害は無い。
    let changed = false;
    try {
      await downloadMissingBlobs(
        {
          has: (h) => local.has(h),
          get: (h) => local.get(h),
          put: async (h, blob) => {
            await local.put(h, blob);
            changed = true;
          },
        },
        remote.blobs,
        hashesOf(latest.data),
        pool
      );
      if (await cache.replaceIfNewer(latest)) changed = true;
      await local.collectGarbage?.(new Set(hashesOf((await cache.read())?.data ?? latest.data)));
    } finally {
      // 取得済みのファイルが増えた分は、失敗しても知らせる
      if (changed) this.changed();
    }
  }

  /**
   * 最新のレコードに `change` を当てて保存する。サーバーが保存を確かめるまで完了しない。失敗は例外で、控えは変えない
   * (他の人の変更で中止した {@link StaleEditError} のときだけ、読んだ最新を控えに反映する)。
   */
  async commit(change: (current: T, version: number) => T, options: CommitOptions = {}): Promise<VersionedRecord<T>> {
    let saved: VersionedRecord<T>;
    try {
      saved = await commitRecordChange(this.options, change, options);
    } catch (e) {
      if (e instanceof StaleEditError && e.latest && (await this.options.cache.replaceIfNewer(e.latest as VersionedRecord<T>))) this.changed();
      throw e;
    }
    // ここから先はサーバーに保存済み。端末への反映に失敗しても、保存は成功とする(次の pull で揃う)
    try {
      const used = new Set(this.options.hashesOf(saved.data));
      await mapPool(
        [...(options.added ?? [])].filter(([hash]) => used.has(hash)),
        ([hash, blob]) => this.options.local.put(hash, blob),
        this.options.pool
      );
      if (await this.options.cache.replaceIfNewer(saved)) this.changed();
      // 保存の前に他の端末が足した分は、一覧に入ったがファイルがまだ手元に無い。続けて取る(取れなくても次の pull で揃う)
      await this.fetchMissing((await this.options.cache.read())?.data ?? saved.data);
    } catch (e) {
      console.warn(`[${this.options.kind}] saved on the server, but failed to update this device`, e);
    }
    return saved;
  }
}
