/**
 * ジャックポットのレコード(景品・画面設定と素材の索引)の読み方と書き換え。
 * 依存を持たない純粋関数だけで、画面の保存先とコマンドラインのツールが共用する。
 */
import { deriveMedia } from "@octopus/table-io";
import { jackpotMediaRefs } from "../../server/jackpot-api-contract";
import type { JackpotRecord, MediaInfo, ScreenSettingRecord } from "../../server/jackpot-api-contract";
import { JACKPOT_SCHEMA_VERSION, migrateJackpotRecord } from "./schema-migration";
import { normalizePrizeKakuhen } from "./prize/prize-kakuhen";

/** レコードの景品と画面設定(素材の索引を除く)。 */
export type JackpotContents = Pick<JackpotRecord, "prizes" | "screens">;

const emptyRecord = (): JackpotRecord => ({ schemaVersion: JACKPOT_SCHEMA_VERSION, prizes: [], screens: [], media: {} });

/**
 * 端末やサーバーに残っているレコードの形が違っても(以前の形式など)、空のレコードとして扱う。
 * 古い版のレコードは、現在の版に移行して返す(景品ランクを既定値に戻す)。
 */
export const asMigratedRecord = (data: Partial<JackpotRecord> | null | undefined): { record: JackpotRecord; changed: boolean } =>
  data && Array.isArray(data.prizes) && Array.isArray(data.screens)
    ? migrateJackpotRecord({ schemaVersion: data.schemaVersion, prizes: data.prizes, screens: data.screens, media: data.media ?? {} })
    : { record: emptyRecord(), changed: false };

/** {@link asMigratedRecord} のレコードだけを取る。 */
export const asJackpotRecord = (data: Partial<JackpotRecord> | null | undefined): JackpotRecord => asMigratedRecord(data).record;

/** 読むときの非破壊の補完: 景品の `kakuhen`(確変対応)が無い古いデータには、2枚目の素材の有無から補う。 */
export const withPrizeDefaults = (record: JackpotRecord): JackpotRecord => ({ ...record, prizes: record.prizes.map(normalizePrizeKakuhen) });

/** 景品と画面設定を `change` で変え、素材の索引を作り直したレコードの中身。参照先の素材が索引にも `added` にも無ければ例外。 */
export function changeJackpotRecord(
  record: JackpotRecord,
  change: (current: JackpotContents) => JackpotContents,
  added: ReadonlyMap<string, MediaInfo> = new Map()
): JackpotContents & Pick<JackpotRecord, "media"> {
  const next = change(record);
  const known = new Map([...Object.entries(record.media), ...added]);
  return { ...next, media: deriveMedia(jackpotMediaRefs(next), (names) => names, known) };
}

const settingKey = (s: Pick<ScreenSettingRecord, "screenName" | "settingName">) => `${s.screenName}_${s.settingName}`;

/** 画面設定を反映する(同じ画面名・項目名は置き換え、無ければ末尾に足す)。 */
export function mergeScreenSettings(current: readonly ScreenSettingRecord[], settings: readonly ScreenSettingRecord[]): ScreenSettingRecord[] {
  const byKey = new Map(current.map((s) => [settingKey(s), s] as const));
  for (const s of settings) byKey.set(settingKey(s), s);
  return [...byKey.values()];
}
