/**
 * 7種それぞれの取り込み。画面と同じ `preview*Import` を、Worker を直接読み書きする窓口({@link createRemotePorts})で動かす。
 * 種類ごとの違い(分割された素材の結合・空の ID の検査・顔写真の事前検査)はここに置く。
 */
import { parseTable, parseCsv, decodeCsvBytes, normalizeHeader, stringifyCsv } from "../../packages/table-io/src/csv";
import type { HeadersSource } from "../../packages/table-io/src/csv";
import { readImportFiles } from "../../packages/table-io/src/import-files";
import { readZip } from "../../packages/table-io/src/zip";
import { mimeOfName } from "../../packages/table-io/src/mime";
import type { ImportMode, PlanRow } from "../../packages/table-io/src/table";
import { previewRosterImport } from "../../packages/accounts/src/client/control/roster-csv/roster-import";
import { ADMIN_ROSTER_TABLE, photoFileKey } from "../../packages/accounts/src/client/control/roster-csv/roster-table";
import type { RosterImportStats, RosterImportDeps } from "../../packages/accounts/src/client/control/roster-csv/roster-import";
import type { EncodedImage } from "../../packages/accounts/src/client/control/photo/photo-prepare";
import { previewAssetImport } from "../../apps/app-scheduler/src/client/control/asset-table/asset-table-io";
import { ASSET_CSV_NAME } from "../../apps/app-scheduler/src/client/control/asset-table/asset-table";
import { previewEventImport } from "../../apps/app-scheduler/src/client/control/event-table/event-table-io";
import { eventAdapter, eventAssets } from "../../apps/app-scheduler/src/client/control/event-table/event-table";
import { JACKPOT_MEMBER_HEADERS, jackpotMemberTable } from "../../packages/game-jackpot/src/client/control/member-table/jackpot-member-table";
import { previewPrizeImport } from "../../packages/game-jackpot/src/client/control/prize-table/prize-table-io";
import { PRIZE_HEADERS, PRIZE_RETIRED_HEADERS } from "../../packages/game-jackpot/src/client/control/prize-table/prize-table";
import { previewScreenImport } from "../../packages/game-jackpot/src/client/control/screen-table/screen-table-io";
import { previewQuizImport } from "../../packages/game-quiz/src/client/control/quiz-table/quiz-table-io";
import { quizHeadersFromNames } from "../../packages/game-quiz/src/client/control/quiz-table/quiz-table";
import type { Category } from "./file-discovery";
import { encodePhoto } from "./photo-resize";
import type { RemotePorts } from "./ports";

const MAX_LISTED_ERRORS = 20;

export interface ImportContext {
  ports: RemotePorts;
  /** ログインしたメンバーの ID(置き換えでも削除しない)。 */
  currentUserId: string;
  mode: ImportMode;
  /** 途中経過の表示。 */
  progress: (message: string) => void;
  /** CSV と一緒に渡す素材(ブラウザの直接反映では、アップロード済みの素材を中身なしで渡す)。 */
  media?: readonly File[];
}

/** 取り込んだ結果の1行の要約と、補足。 */
export interface ImportResult {
  summary: string;
  details: string[];
}

function failList(messages: readonly string[]): never {
  const rest = messages.length - MAX_LISTED_ERRORS;
  throw new Error([...messages.slice(0, MAX_LISTED_ERRORS), ...(rest > 0 ? [`ほか ${rest} 件`] : [])].join("\n"));
}

const rowErrors = (rows: readonly { line: number | null; label: string; status: string; message?: string }[]): string[] =>
  rows
    .filter((r) => r.status === "error")
    .map((r) => `${r.line === null ? "" : `${r.line} 行目 `}${r.label}: ${r.message ?? "エラー"}`);

type TablePreview =
  | { ok: false; errors: string[] }
  | {
      ok: true;
      rows: readonly Pick<PlanRow, "line" | "label" | "status" | "message">[] | readonly { line: number | null; label: string; status: string; message?: string }[];
      counts: { error: number };
      apply(onProgress: (message: string) => void): Promise<ImportResult>;
    };

/** 計画にエラーが無ければ取り込む。エラーの行が1つでもあれば、何も書かない。 */
async function applyPreview(preview: TablePreview, progress: ImportContext["progress"]): Promise<ImportResult> {
  if (!preview.ok) failList(preview.errors);
  if (preview.counts.error > 0) failList(rowErrors(preview.rows));
  const { summary, details } = await preview.apply(progress);
  return { summary, details };
}

/** ID の列を持つ表の行(ファイルを読めないときは null。理由は取り込みの計画が説明する)。 */
async function parsedRows(file: File, headers: HeadersSource, retired?: Readonly<Record<string, string>>) {
  const read = await readImportFiles(file, []);
  if (!read.ok) return null;
  const parsed = parseTable(read.value.csv, headers, { retired });
  return parsed.ok ? parsed.rows : null;
}

/** 空の ID は実行のたびに新しい ID が付いて、同じ内容が増えていくので、取り込まない。 */
async function requireIds(file: File, headers: HeadersSource, retired?: Readonly<Record<string, string>>): Promise<void> {
  const empty = (await parsedRows(file, headers, retired))?.filter((r) => !r.cells.id) ?? [];
  if (empty.length > 0) failList(empty.map((r) => `${r.line} 行目: ID が空です(シートで出力し直してください)`));
}

const EVENT_HEADERS = eventAdapter(eventAssets([])).headers;

const ID_TABLES: Partial<Record<Category, { headers: HeadersSource; retired?: Readonly<Record<string, string>> }>> = {
  events: { headers: EVENT_HEADERS },
  members: { headers: ADMIN_ROSTER_TABLE.headers },
  "jackpot-members": { headers: JACKPOT_MEMBER_HEADERS },
  prizes: { headers: PRIZE_HEADERS, retired: PRIZE_RETIRED_HEADERS },
  quizzes: { headers: quizHeadersFromNames },
};

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, i) => byte === b[i]);

/**
 * 分割された素材の ZIP を、1回の取り込みの入力にまとめる(`replace` で、ほかの分割分の素材が消えないように)。
 * CSV は見出しを1回だけ残して行をつなぎ、素材は名前で1つにする。
 */
export async function mergeAssetParts(parts: readonly File[]): Promise<{ table: File; media: File[] }> {
  if (parts.length === 1) return { table: parts[0], media: [] };
  let header: string[] | null = null;
  const rows: string[][] = [];
  const media = new Map<string, Uint8Array>();
  for (const part of parts) {
    let zipped: ReturnType<typeof readZip>;
    try {
      zipped = readZip(new Uint8Array(await part.arrayBuffer()));
    } catch {
      throw new Error(`${part.name}: ZIP を開けません`);
    }
    if (!zipped.csv) throw new Error(`${part.name}: ZIP の中に CSV が見つかりません`);
    const [head, ...body] = parseCsv(decodeCsvBytes(zipped.csv));
    if (!head) throw new Error(`${part.name}: CSV にデータがありません`);
    header ??= head.cells;
    if (JSON.stringify(head.cells.map(normalizeHeader)) !== JSON.stringify(header.map(normalizeHeader))) {
      throw new Error(`${part.name}: CSV の見出しが ${parts[0].name} と違います。シートで出力し直してください`);
    }
    rows.push(...body.map((r) => r.cells));
    for (const [name, bytes] of zipped.media) {
      const before = media.get(name);
      if (before && !sameBytes(before, bytes)) throw new Error(`同じ名前で中身の違う素材があります: ${name}。シートで出力し直してください`);
      media.set(name, bytes);
    }
  }
  return {
    table: new File([stringifyCsv([header!, ...rows])], ASSET_CSV_NAME),
    media: [...media].map(([name, bytes]) => new File([bytes as BlobPart], name, { type: mimeOfName(name) })),
  };
}

/** 同じ中身の写真は1回だけ整える(事前の検査と本番で2回通るため)。 */
function cachedEncoder(): (file: Blob) => Promise<EncodedImage> {
  const cache = new Map<string, Promise<EncodedImage>>();
  return async (file) => {
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    const key = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    let result = cache.get(key);
    if (!result) cache.set(key, (result = encodePhoto(file)));
    return result;
  };
}

/** 整えられなかった写真の説明。原因(encodePhoto の例外)の後ろに、直し方を1文で続ける。 */
const photoProblem = (err: unknown): string => {
  const cause = err instanceof Error ? err.message.replace(/[。.\s]+$/, "") : "";
  return `${cause || "この形式は使えません"}。JPEG に置き換えて、シートで出力し直してください`;
};

const rosterSummary = (s: RosterImportStats): string =>
  `追加 ${s.added} / 更新 ${s.updated} / 変更なし ${s.unchanged} / 削除 ${s.deleted}`;

async function importMembers(file: File, context: ImportContext): Promise<ImportResult> {
  const encode = cachedEncoder();
  const deps: RosterImportDeps = { repo: context.ports.roster, currentUserId: context.currentUserId, idRequired: true, encode };
  const preview = await previewRosterImport({ table: file, media: context.media ?? [], mode: context.mode }, deps, ADMIN_ROSTER_TABLE);
  if (!preview.ok) failList(preview.errors);
  if (!preview.plan.ok) failList(rowErrors(preview.plan.rows));

  // 取り込みの本体は、整えられない写真の行を飛ばすだけなので、書く前にすべて確かめる
  const zipped = /\.zip$/i.test(file.name) ? readZip(new Uint8Array(await file.arrayBuffer())) : { media: new Map<string, Uint8Array>() };
  const images = new Map([...zipped.media].map(([name, bytes]) => [photoFileKey(name), { name, bytes }] as const));
  for (const f of context.media ?? []) images.set(photoFileKey(f.name), { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
  const wanted = [...new Set(preview.plan.upserts.flatMap((m) => (m.photoFile ? [m.photoFile] : [])))];
  const unusable: string[] = [];
  for (const key of wanted) {
    const image = images.get(key);
    if (!image) continue;
    try {
      await encode(new Blob([image.bytes as BlobPart]));
    } catch (err) {
      unusable.push(`${image.name}: ${photoProblem(err)}`);
    }
  }
  if (unusable.length > 0) throw new Error(unusable.join("\n"));

  const stats = await preview.apply(context.progress);
  if (stats.failedRows > 0) throw new Error(`写真を用意できず、${stats.failedRows} 件を取り込めませんでした`);
  return { summary: rosterSummary(stats), details: [`写真: 送信 ${stats.uploaded} / 送信済み ${stats.alreadyOnServer}`] };
}

async function importJackpotMembers(file: File, context: ImportContext): Promise<ImportResult> {
  // この表には削除から守る仕組みが無いので、`replace` でも必ず `upsert`
  const preview = await previewRosterImport(
    { table: file, media: [], mode: "upsert" },
    { repo: context.ports.roster, currentUserId: context.currentUserId, idRequired: true },
    jackpotMemberTable(context.ports.extras)
  );
  if (!preview.ok) failList(preview.errors);
  if (!preview.plan.ok) failList(rowErrors(preview.plan.rows));
  context.progress("名簿と抽選の設定を更新しています");
  // 写真の列が無い表なので、名簿の取り込みの途中経過(写真の縮小と送信)は出さない
  return { summary: rosterSummary(await preview.apply()), details: [] };
}

/** 1種類を取り込む。失敗は例外。`files` は、分割された素材だけが2つ以上になる。 */
export async function importCategory(category: Category, files: readonly File[], context: ImportContext): Promise<ImportResult> {
  const [file] = files;
  const idTable = ID_TABLES[category];
  if (idTable) await requireIds(file, idTable.headers, idTable.retired);
  const { ports, mode, progress } = context;
  switch (category) {
    case "assets": {
      const input = await mergeAssetParts(files);
      return applyPreview(await previewAssetImport({ ...input, media: [...input.media, ...(context.media ?? [])], mode }, { assets: ports.assets, events: ports.events }), progress);
    }
    case "events":
      return applyPreview(
        await previewEventImport({ table: file, media: context.media ?? [], mode }, { assets: ports.assets, events: ports.events }),
        progress
      );
    case "members":
      return importMembers(file, context);
    case "jackpot-members":
      return importJackpotMembers(file, context);
    case "prizes":
      return applyPreview(await previewPrizeImport({ table: file, media: context.media ?? [], mode }, { repo: ports.prizes }), progress);
    case "screens":
      return applyPreview(await previewScreenImport({ table: file, media: context.media ?? [], mode }, { repo: ports.screens }), progress);
    case "quizzes":
      return applyPreview(await previewQuizImport({ table: file, media: context.media ?? [], mode }, { repo: ports.quizzes }), progress);
  }
}

/** `replace` で削除が起きる種類。 */
export const DELETING_CATEGORIES: readonly Category[] = ["assets", "events", "members", "prizes", "quizzes"];

/** `replace` で削除される件数(いまのサーバーの内容のうち、ファイルに無いもの)。ファイルを読めないときは null。 */
export async function countReplaceDeletes(category: Category, files: readonly File[], context: ImportContext): Promise<number | null> {
  const { ports, currentUserId } = context;
  const missing = (current: readonly string[], rows: readonly { cells: Record<string, string> }[] | null): number | null => {
    if (!rows) return null;
    const listed = new Set(rows.map((r) => r.cells.id));
    return current.filter((key) => !listed.has(key)).length;
  };
  if (category === "assets") {
    let rows: { cells: Record<string, string> }[] | null = null;
    try {
      const input = await mergeAssetParts(files);
      rows = await parsedRows(input.table, [{ key: "id", label: "名前", aliases: ["name", "ファイル名", "素材名"], required: true }]);
    } catch {
      return null;
    }
    const used = new Set(
      (await ports.events.getScheduleEvents()).flatMap((e) =>
        e.type === "AudioEvent" ? [e.audioId] : e.type === "ScreenEvent" && e.spec.kind !== "slideshow" ? [e.spec.id] : []
      )
    );
    return missing((await ports.assets.readEntries()).filter((e) => !used.has(e.id)).map((e) => e.name), rows);
  }
  const idTable = ID_TABLES[category];
  if (!idTable) return null;
  const rows = await parsedRows(files[0], idTable.headers, idTable.retired);
  switch (category) {
    case "events":
      return missing((await ports.events.getScheduleEvents()).map((e) => e.id), rows);
    case "members":
      return missing((await ports.roster.listMembers()).filter((m) => !m.isAdmin && m.id !== currentUserId).map((m) => m.id), rows);
    case "prizes":
      return missing((await ports.prizes.readRecord()).prizes.map((p) => p.id), rows);
    case "quizzes":
      return missing((await ports.quizzes.readRecord()).quizzes.map((q) => q.id), rows);
    default:
      return null;
  }
}
