/**
 * 予定イベントの、サーバーの形(日時は ISO 文字列)と保存形(日時は Date)の変換と、読めるかどうかの検査。
 * 依存を持たない純粋関数だけなので、画面の外(コマンドラインのツール)からも読める。
 */
import { toDateOrNow, toDateOrNull } from "@octopus/client-common/date-utils/date-utils";
import type { ScheduleEventJson } from "../../../server/scheduler-api-contract";
import { parseScreenSpec } from "../media/screen-spec";
import type { AppEventData } from "./app-event-data";

/** サーバーの1件(日時は ISO 文字列)を、保存形の `AppEventData`(日時は Date)にする。種類・中身の検証は `reviveAppEvent`。 */
export function eventFromJson(json: ScheduleEventJson): AppEventData {
  return {
    ...json,
    startTime: toDateOrNow(json.startTime),
    endTime: toDateOrNow(json.endTime),
    processedAt: toDateOrNull(json.processedAt),
    registeredAt: toDateOrNow(json.registeredAt),
    updatedAt: toDateOrNow(json.updatedAt),
  } as unknown as AppEventData;
}

/** `AppEventData` を、サーバーに送る形(日時は ISO 文字列)にする。 */
export function eventToJson(event: AppEventData): ScheduleEventJson {
  return {
    ...event,
    startTime: event.startTime.toISOString(),
    endTime: event.endTime.toISOString(),
    processedAt: event.processedAt ? event.processedAt.toISOString() : null,
    registeredAt: event.registeredAt.toISOString(),
    updatedAt: event.updatedAt.toISOString(),
  };
}

/** 今の版で扱える予定イベントの種類(抜けがあれば型の検査で気づく)。 */
const EVENT_TYPES: Record<AppEventData["type"], true> = { AudioEvent: true, ScreenEvent: true, TransitionPageEvent: true };

/**
 * 保存先から読んだデータの日時を `Date` にそろえる。
 * 今の種類でないもの(以前の版の種類)や、中身が正しくないスクリーンの指定は、例外にする(読み込み側が捨てる)。
 */
export function reviveAppEvent(raw: AppEventData): AppEventData {
  if (!Object.hasOwn(EVENT_TYPES, raw.type)) throw new Error(`未知の予定イベントの種類です: ${String((raw as { type?: unknown }).type)}`);
  const ev: AppEventData = {
    ...raw,
    startTime: toDateOrNow(raw.startTime),
    endTime: toDateOrNow(raw.endTime),
    processedAt: toDateOrNull(raw.processedAt),
    registeredAt: toDateOrNow(raw.registeredAt),
    updatedAt: toDateOrNow(raw.updatedAt),
  };
  if (ev.type === "ScreenEvent") {
    const spec = parseScreenSpec(ev.spec);
    if (!spec) throw new Error("スクリーンの指定が正しくありません");
    ev.spec = spec;
  }
  return ev;
}
