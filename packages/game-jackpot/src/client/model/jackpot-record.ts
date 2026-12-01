/**
 * ジャックポットのレコード(景品・画面設定と素材の索引)の読み方と書き換え。
 * 依存を持たない純粋関数だけで、画面の保存先とコマンドラインのツールが共用する。
 */
import { putItem, replaceAtVersion, SaveInputError } from "@octopus/sync-engine/put-item";
import { deriveMedia } from "@octopus/table-io";
import { jackpotMediaRefs, prizeMediaNames, screenMediaNames } from "../../server/jackpot-api-contract";
import type { JackpotRecord, MediaInfo, Prize, ScreenSettingRecord } from "../../server/jackpot-api-contract";
import { JACKPOT_SCHEMA_VERSION } from "./schema-migration";
import { normalizePrizeKakuhen } from "./prize/prize-kakuhen";
import type { PrizeFields } from "./prize/prize";

/** レコードの景品と画面設定(素材の索引を除く)。 */
export type JackpotContents = Pick<JackpotRecord, "prizes" | "screens">;

/** 景品も画面設定も無いレコード。 */
export const emptyJackpotRecord = (): JackpotRecord => ({ schemaVersion: JACKPOT_SCHEMA_VERSION, prizes: [], screens: [], media: {} });

/**
 * サーバーのレコードの data を読む。まだ無ければ(null)空のレコード。形が違えば、空と扱わず例外。
 * `kakuhen`(確変対応)が無い景品は、2枚目の素材の有無から補う。
 */
export function decodeJackpotRecord(data: unknown): JackpotRecord {
  if (data === null || data === undefined) return emptyJackpotRecord();
  const record = data as Partial<JackpotRecord>;
  if (!Array.isArray(record.prizes) || !Array.isArray(record.screens)) throw new Error("景品と画面設定のレコードの形式が違います");
  return { schemaVersion: JACKPOT_SCHEMA_VERSION, prizes: record.prizes.map(normalizePrizeKakuhen), screens: record.screens, media: record.media ?? {} };
}

/** 景品と画面設定を `change` で変え、素材の索引を作り直したレコード。参照先の素材が索引にも `added` にも無ければ {@link SaveInputError}。 */
export function changeJackpotRecord(
  record: JackpotRecord,
  change: (current: JackpotContents) => JackpotContents,
  added: ReadonlyMap<string, MediaInfo> = new Map()
): JackpotRecord {
  const { prizes, screens } = change(record);
  const known = new Map([...Object.entries(record.media), ...added]);
  let media: Record<string, MediaInfo>;
  try {
    media = deriveMedia(jackpotMediaRefs({ prizes, screens }), (names) => names, known);
  } catch (e) {
    throw new SaveInputError(`${(e as Error).message}。素材を選び直してください`);
  }
  return { schemaVersion: JACKPOT_SCHEMA_VERSION, prizes, screens, media };
}

/**
 * 景品の保存の前提の単位: 景品1件の内容と、それが参照する素材の中身(名前 → ハッシュ。同じ名前の素材の差し替えも検出する)。
 * 並び順(`order`)は含めない(保存のとき、最新のレコードから決める)。
 */
export interface PrizeItem {
  id: string;
  fields: PrizeFields;
  media: Record<string, string | undefined>;
}

/** 景品1件を、前提の単位にする。 */
export function prizeItemOf(prize: Prize, media: Readonly<Record<string, { hash: string }>>): PrizeItem {
  const { id, order: _order, ...fields } = normalizePrizeKakuhen(prize);
  return { id, fields, media: Object.fromEntries(prizeMediaNames(prize).map((name) => [name, media[name]?.hash])) };
}

/**
 * 最新のレコードの景品1件を、`seen`(画面に表示していた内容。追加なら undefined)から `next`(削除なら undefined)にする。
 * 他の人が同じ景品(か、その素材)を変えていたら `StaleEditError`。ほかの景品と画面設定は最新のまま残る。
 * 追加した景品の並び順は末尾(最大値 + 1)で、置き換えた景品の並び順は変えない。
 */
export function putPrize(
  record: JackpotRecord,
  id: string,
  seen: PrizeItem | undefined,
  next: PrizeFields | undefined,
  added: ReadonlyMap<string, MediaInfo> = new Map()
): JackpotRecord {
  const items = record.prizes.map((p) => prizeItemOf(p, record.media));
  const nextItem = next && prizeItemOf({ ...next, id, order: 0 }, { ...record.media, ...Object.fromEntries(added) });
  if (putItem(items, id, seen, nextItem) === items) return record;
  const change = ({ prizes, screens }: JackpotContents): JackpotContents => {
    if (!nextItem) return { prizes: prizes.filter((p) => p.id !== id), screens };
    const existing = prizes.find((p) => p.id === id);
    const order = existing?.order ?? prizes.reduce((max, p) => Math.max(max, p.order), 0) + 1;
    const prize: Prize = { ...nextItem.fields, id, order };
    return { prizes: existing ? prizes.map((p) => (p.id === id ? prize : p)) : [...prizes, prize], screens };
  };
  return changeJackpotRecord(record, change, added);
}

const settingKey = (s: Pick<ScreenSettingRecord, "screenName" | "settingName">) => `${s.screenName}_${s.settingName}`;

/** 画面設定を反映する(同じ画面名・項目名は置き換え、無ければ末尾に足す)。 */
export function mergeScreenSettings(current: readonly ScreenSettingRecord[], settings: readonly ScreenSettingRecord[]): ScreenSettingRecord[] {
  const byKey = new Map(current.map((s) => [settingKey(s), s] as const));
  for (const s of settings) byKey.set(settingKey(s), s);
  return [...byKey.values()];
}

/** 保存してある画面設定1件の値。無い・JSON でないなら null。 */
export function screenSettingValue(screens: readonly ScreenSettingRecord[], screenName: string, settingName: string): unknown {
  const found = screens.find((s) => s.screenName === screenName && s.settingName === settingName);
  if (!found) return null;
  try {
    return JSON.parse(found.settingValue) as unknown;
  } catch {
    return null;
  }
}

/**
 * 画面設定1件を、最新の値に `update` を当てた値にする(`update` は、前提が崩れていれば例外にする)。
 * `added` は選んだばかりの素材で、この設定が参照するものだけを索引に入れる。
 */
export function putScreenSetting(
  record: JackpotRecord,
  screenName: string,
  settingName: string,
  update: (current: unknown) => unknown,
  added: ReadonlyMap<string, MediaInfo> = new Map()
): JackpotRecord {
  const setting = { screenName, settingName, settingValue: JSON.stringify(update(screenSettingValue(record.screens, screenName, settingName))) };
  return withScreenSettings(record, [setting], added);
}

function withScreenSettings(record: JackpotRecord, settings: readonly ScreenSettingRecord[], added: ReadonlyMap<string, MediaInfo>): JackpotRecord {
  const used = new Set(settings.flatMap(screenMediaNames));
  return changeJackpotRecord(
    record,
    ({ prizes, screens }) => ({ prizes, screens: mergeScreenSettings(screens, settings) }),
    new Map([...added].filter(([name]) => used.has(name)))
  );
}

/** 景品の取込: 景品の全部を置き換える。プレビューで読んだ版のままのときだけ({@link replaceAtVersion})。 */
export const replacePrizes = (
  record: JackpotRecord,
  version: number,
  previewVersion: number,
  next: readonly Prize[],
  added: ReadonlyMap<string, MediaInfo> = new Map()
): JackpotRecord =>
  replaceAtVersion(record, version, previewVersion, (current) =>
    changeJackpotRecord(current, ({ screens }) => ({ prizes: [...next], screens }), added)
  );

/** 画面設定の取込: 渡した画面を置き換える。プレビューで読んだ版のままのときだけ。 */
export const replaceScreenSettings = (
  record: JackpotRecord,
  version: number,
  previewVersion: number,
  settings: readonly ScreenSettingRecord[],
  added: ReadonlyMap<string, MediaInfo> = new Map()
): JackpotRecord => replaceAtVersion(record, version, previewVersion, (current) => withScreenSettings(current, settings, added));
