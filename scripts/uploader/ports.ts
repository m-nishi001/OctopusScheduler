/**
 * 7種の取り込み(`preview*Import`)に渡す窓口の、Worker を直接読み書きする実装。画面の repository(IndexedDB)の代わり。
 * 読むときの補正と書き換えの規則は、画面と同じ純粋関数を使う(repository のファイルは読み込まない)。
 * レコードは「足りないファイルを上げる → いまのサーバーの内容を読み直す → 変えて書く」の順で、内容が変わるときだけ書く。
 * クイズは版付きの保存(画面と同じ `commitRecordChange`)。プレビューのあとに他の人が変えていたら失敗にする(もう一度実行すれば安全)。
 */
import { mapPool } from "../../packages/sync-engine/src/pool/promise-pool";
import { hashBlob } from "../../packages/sync-engine/src/hash-blob";
import { parseBlobRecord, stringifyBlobRecord } from "../../packages/sync-engine/src/blob-record-sync-target";
import type { SyncSnapshot } from "../../packages/sync-engine/src/sync-target";
import { mimeOfName } from "../../packages/table-io/src/mime";
import type { ApplyRosterResult, Member } from "../../packages/accounts/src/server/accounts-api-contract";
import type { RosterImportRepository } from "../../packages/accounts/src/client/control/roster-csv/roster-import";
import type { AssetRecordEntry, ScheduleEventRecord } from "../../apps/app-scheduler/src/server/scheduler-api-contract";
import { applyAssetImport } from "../../apps/app-scheduler/src/client/model/asset/asset-list";
import { eventFromJson, eventToJson, reviveAppEvent } from "../../apps/app-scheduler/src/client/model/app-event/app-event-json";
import type { AppEventData } from "../../apps/app-scheduler/src/client/model/app-event/app-event-data";
import type { AssetTableAssets } from "../../apps/app-scheduler/src/client/control/asset-table/asset-table-io";
import type { EventTableEvents } from "../../apps/app-scheduler/src/client/control/event-table/event-table-io";
import { jackpotMediaRefs, prizeMediaNames } from "../../packages/game-jackpot/src/server/jackpot-api-contract";
import type { JackpotRecord, MediaInfo } from "../../packages/game-jackpot/src/server/jackpot-api-contract";
import { asJackpotRecord, changeJackpotRecord, mergeScreenSettings, withPrizeDefaults } from "../../packages/game-jackpot/src/client/model/jackpot-record";
import type { JackpotContents } from "../../packages/game-jackpot/src/client/model/jackpot-record";
import { MEMBER_EXTRA_SCHEMA_VERSION, migrateMemberExtraData } from "../../packages/game-jackpot/src/client/model/schema-migration";
import type { MemberExtraData } from "../../packages/game-jackpot/src/client/model/schema-migration";
import { mergeMemberExtras } from "../../packages/game-jackpot/src/client/model/member/member-extras";
import type { MemberExtrasPort } from "../../packages/game-jackpot/src/client/control/member-table/jackpot-member-table";
import type { PrizeTableRepository } from "../../packages/game-jackpot/src/client/control/prize-table/prize-table-io";
import type { ScreenTableRepository } from "../../packages/game-jackpot/src/client/control/screen-table/screen-table-io";
import type { QuizRecord } from "../../packages/game-quiz/src/server/quiz-api-contract";
import { decodeQuizRecord, replaceQuizzes } from "../../packages/game-quiz/src/client/model/quiz-record";
import { commitRecordChange, decodeRecord } from "../../packages/sync-engine/src/commit-record";
import type { CommitDeps } from "../../packages/sync-engine/src/commit-record";
import { quizMediaNames, quizRecordHashes } from "../../packages/game-quiz/src/server/quiz-api-contract";
import type { SaveRecordResult } from "../../packages/infrastructures/src/interfaces/versioned-record";
import type { QuizTableRepository } from "../../packages/game-quiz/src/client/control/quiz-table/quiz-table-io";
import { MAX_PARALLEL_BLOB_PUTS } from "./remote-client";
import type { RemoteClient } from "./remote-client";

/** `exists*Blobs` / `accounts_existsMemberPhotos` で一度に確かめる件数の上限。 */
export const MAX_HASHES_PER_EXISTS = 500;

const MEMBER_EXTRAS_FILE = "member-extras.json";

/** 保存するレコードの更新日時。端末の同期に負けないよう、いまのサーバーの値より必ず新しくする。 */
export const nextUpdatedAt = (remoteUpdatedAt?: number): number => Math.max(Date.now(), (remoteUpdatedAt ?? 0) + 1);

/** キーの順と undefined の項目を無視して比べるための文字列。 */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v
  );

function chunks<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
}

async function existingInChunks(hashes: string[], ask: (part: string[]) => Promise<{ existing: string[] }>): Promise<string[]> {
  const found: string[] = [];
  for (const part of chunks(hashes, MAX_HASHES_PER_EXISTS)) found.push(...(await ask(part)).existing);
  return found;
}

/** テキストの `{ updatedAt, data }` を読み書きするレコード1件。 */
interface RecordIo {
  read(): Promise<{ json: string | null }>;
  write(json: string): Promise<unknown>;
}

/**
 * 読み直したレコードに `change` を適用し、内容が変わるときだけ書く。
 * `normalize` は読むときの補正。補正だけの違いは、内容の変化と数えない。
 */
async function updateRecord<T>(io: RecordIo, change: (data: T | null) => T, normalize: (data: T) => unknown = (d) => d): Promise<void> {
  const current: SyncSnapshot<T> | null = parseBlobRecord<T>((await io.read()).json);
  const data = change(current?.data ?? null);
  if (current && canonical(normalize(current.data)) === canonical(normalize(data))) return;
  await io.write(stringifyBlobRecord({ data, updatedAt: nextUpdatedAt(current?.updatedAt) }));
}

const readData = async <T>(io: RecordIo): Promise<T | null> => parseBlobRecord<T>((await io.read()).json)?.data ?? null;

/** Worker を直接読み書きする窓口をまとめて作る。 */
export function createRemotePorts(client: RemoteClient) {
  /** サーバーに無いファイルだけを上げる(同じ中身は1回)。 */
  async function uploadBlobs(module: string, existsRpc: string, items: readonly { hash: string; blob: Blob }[]): Promise<void> {
    const byHash = new Map(items.map((i) => [i.hash, i.blob] as const));
    if (byHash.size === 0) return;
    const stored = new Set(await existingInChunks([...byHash.keys()], (hashes) => client.rpc(existsRpc, { hashes })));
    await mapPool(
      [...byHash].filter(([hash]) => !stored.has(hash)),
      ([hash, blob]) => client.putBlob(module, hash, blob),
      { concurrency: MAX_PARALLEL_BLOB_PUTS }
    );
  }

  // ---- 素材と予定イベント ----

  const assetIo: RecordIo = {
    read: () => client.rpc("octopusScheduler_getAssetRecord"),
    write: (json) => client.rpc("octopusScheduler_saveAssetRecord", { json }),
  };
  const asEntries = (data: unknown): AssetRecordEntry[] => (Array.isArray(data) ? (data as AssetRecordEntry[]) : []);

  const assets: AssetTableAssets = {
    readEntries: async () => asEntries(await readData(assetIo)),
    // 書き出しだけが使う
    blobOf: async () => null,
    async applyImport(files, directories = new Map()) {
      if (files.length === 0 && directories.size === 0) return;
      await uploadBlobs("octopus-scheduler", "octopusScheduler_existsAssetBlobs", files);
      const now = new Date().toISOString();
      await updateRecord<AssetRecordEntry[]>(assetIo, (data) => applyAssetImport(asEntries(data), files, directories, now));
    },
    async deleteAssets(ids) {
      const gone = new Set(ids);
      await updateRecord<AssetRecordEntry[]>(assetIo, (data) => asEntries(data).filter((e) => !gone.has(e.id)));
    },
  };

  const events: EventTableEvents = {
    async getScheduleEvents() {
      const record = await client.rpc<ScheduleEventRecord>("octopusScheduler_getScheduleEvents");
      // 読めないイベント(以前の版の種類など)は、画面と同じく除く
      return record.events.flatMap((json): AppEventData[] => {
        try {
          return [reviveAppEvent(eventFromJson(json))];
        } catch {
          return [];
        }
      });
    },
    async applyImport(upserts, deleteIds) {
      if (upserts.length === 0 && deleteIds.length === 0) return;
      await client.rpc("octopusScheduler_importScheduleEvents", { upserts: upserts.map(eventToJson), deleteIds: [...deleteIds] });
    },
  };

  // ---- 名簿 ----

  const roster: RosterImportRepository = {
    // 管理者を守るには `isAdmin` を含む一覧が要る
    listMembers: () => client.rpc<Member[]>("accounts_listAccounts", {}),
    applyRoster: (args) => client.rpc<ApplyRosterResult>("accounts_applyRoster", args),
    existsMemberPhotos: (hashes) => existingInChunks(hashes, (part) => client.rpc("accounts_existsMemberPhotos", { hashes: part })),
    async putMemberPhoto(hash, dataUrl) {
      await client.rpc("accounts_putMemberPhoto", { hash, dataUrl });
    },
  };

  // ---- ジャックポット ----

  const extrasText = async (): Promise<string | null> => (await client.rpc<{ json: string | null }>("jackpotGame_getJson", MEMBER_EXTRAS_FILE)).json;
  const readExtraSnapshot = async () => parseBlobRecord<MemberExtraData>(await extrasText());
  const extrasMap = (data: unknown) => new Map(migrateMemberExtraData(data).data.extras.map((e) => [e.memberId, e] as const));

  const extras: MemberExtrasPort = {
    readExtras: async () => extrasMap((await readExtraSnapshot())?.data),
    async setExtras(rows) {
      const known = new Set((await roster.listMembers()).map((m) => m.id));
      const changes = rows.filter((r) => known.has(r.id));
      if (changes.length === 0) return;
      const current = await readExtraSnapshot();
      const all = extrasMap(current?.data);
      mergeMemberExtras(all, changes);
      const json = stringifyBlobRecord({
        data: { schemaVersion: MEMBER_EXTRA_SCHEMA_VERSION, extras: [...all.values()] },
        updatedAt: nextUpdatedAt(current?.updatedAt),
      });
      await client.rpc("jackpotGame_addJson", { fileName: MEMBER_EXTRAS_FILE, json });
    },
  };

  const jackpotIo: RecordIo = {
    read: () => client.rpc("jackpotGame_getRecord"),
    write: (json) => client.rpc("jackpotGame_saveRecord", { json }),
  };
  const readJackpot = async () => withPrizeDefaults(asJackpotRecord(await readData<JackpotRecord>(jackpotIo)));

  /** 使う素材を上げてから、レコード(景品と画面設定は同じ1件)を読み直して書く。 */
  async function commitJackpot(
    change: (current: JackpotContents) => JackpotContents,
    files: readonly (readonly [string, { blob: Blob; hash: string }])[]
  ): Promise<void> {
    await uploadBlobs("jackpot-game", "jackpotGame_existsBlobs", files.map(([, f]) => f));
    const added = new Map<string, MediaInfo>(
      files.map(([name, f]) => [name, { hash: f.hash, mime: f.blob.type || mimeOfName(name), size: f.blob.size }] as const)
    );
    await updateRecord<JackpotRecord>(
      jackpotIo,
      (data) => changeJackpotRecord(asJackpotRecord(data), change, added),
      (data) => withPrizeDefaults(asJackpotRecord(data))
    );
  }

  const prizes: PrizeTableRepository = {
    readRecord: readJackpot,
    blobOf: async () => null,
    async applyPrizeImport(next, newFiles) {
      const used = new Set(next.flatMap(prizeMediaNames));
      await commitJackpot((c) => ({ ...c, prizes: [...next] }), [...newFiles].filter(([name]) => used.has(name)));
    },
  };

  const screens: ScreenTableRepository = {
    readRecord: readJackpot,
    blobOf: async () => null,
    async updateScreenSettings(settings, files = new Map()) {
      const used = new Set(jackpotMediaRefs({ prizes: [], screens: [...settings] }).flat());
      const staged = await mapPool(
        [...files].filter(([name]) => used.has(name)),
        async ([name, blob]) => [name, { blob, hash: await hashBlob(blob) }] as const
      );
      await commitJackpot((c) => ({ ...c, screens: mergeScreenSettings(c.screens, settings) }), staged);
    },
  };

  // ---- クイズ ----

  // 保存の本体は画面と同じ(版を添えて保存し、衝突したら最新に当て直す)
  const quizDeps: CommitDeps<QuizRecord> = {
    remote: {
      record: {
        read: async () => (await client.rpc<{ json: string | null }>("quizGame_getRecord", {})).json,
        save: (args) => client.rpc<SaveRecordResult>("quizGame_saveRecord", args),
      },
      blobs: {
        exists: async (hashes) => (await client.rpc<{ existing: string[] }>("quizGame_existsBlobs", { hashes })).existing,
        put: (hash, blob) => client.putBlob("quiz-game", hash, blob),
      },
    },
    decode: decodeQuizRecord,
    hashesOf: quizRecordHashes,
    pool: { concurrency: MAX_PARALLEL_BLOB_PUTS },
  };
  const readQuizzes = async () => decodeRecord(await quizDeps.remote.record.read(), decodeQuizRecord);

  const quizzes: QuizTableRepository = {
    readRecord: async () => (await readQuizzes()).data,
    readLatest: readQuizzes,
    blobOf: async () => null,
    async applyImport(previewVersion, next, newFiles) {
      const used = new Set(next.flatMap(quizMediaNames));
      const files = [...newFiles].filter(([name]) => used.has(name));
      const added = new Map(files.map(([name, f]) => [name, { hash: f.hash, mime: f.blob.type, size: f.blob.size }] as const));
      await commitRecordChange(quizDeps, (data, version) => replaceQuizzes(data, version, previewVersion, next, added), {
        added: new Map(files.map(([, f]) => [f.hash, f.blob])),
      });
    },
  };

  return { assets, events, roster, extras, prizes, screens, quizzes };
}

export type RemotePorts = ReturnType<typeof createRemotePorts>;
