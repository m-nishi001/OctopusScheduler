/** メンバーの拡張設定の読み方と書き換え(依存を持たない純粋関数。画面の保存先とコマンドラインのツールが共用する)。 */
import { replaceAtVersion, StaleEditError } from "@octopus/sync-engine/put-item";
import { resolveWeight } from "../draw/weight-range";
import { MEMBER_EXTRA_SCHEMA_VERSION } from "../schema-migration";
import type { MemberExtraData } from "../schema-migration";
import { DEFAULT_ELIGIBLE } from "./eligibility";
import type { JackpotMemberExtra } from "./jackpot-member-extra";

/** 画面で編集する項目。 */
export type ExtraFields = Pick<JackpotMemberExtra, "weight" | "eligible">;

const FIELDS = ["weight", "eligible"] as const;

/** 誰の設定も無いレコード。 */
export const emptyMemberExtras = (): MemberExtraData => ({ schemaVersion: MEMBER_EXTRA_SCHEMA_VERSION, extras: [] });

/** サーバーのレコードの data を読む。まだ無ければ(null)空。形が違えば、空と扱わず例外。 */
export function decodeMemberExtras(data: unknown): MemberExtraData {
  if (data === null || data === undefined) return emptyMemberExtras();
  const record = data as Partial<MemberExtraData>;
  if (!Array.isArray(record.extras)) throw new Error("当選しやすさ・抽選対象のレコードの形式が違います");
  return { schemaVersion: MEMBER_EXTRA_SCHEMA_VERSION, extras: record.extras };
}

/** 画面に出る値(未設定は既定)。前提はこの値で比べる。 */
const effective = (fields: ExtraFields | undefined): Required<ExtraFields> => ({
  weight: resolveWeight(fields?.weight),
  eligible: fields?.eligible ?? DEFAULT_ELIGIBLE,
});

const withExtra = (data: MemberExtraData, id: string, next: JackpotMemberExtra): MemberExtraData => ({
  ...data,
  extras: data.extras.some((e) => e.memberId === id)
    ? data.extras.map((e) => (e.memberId === id ? next : e))
    : [...data.extras, next],
});

/**
 * 1人の設定のうち、画面で変えた項目(`seen` と違う `next` の項目)だけを最新に当てる。
 * 変えた項目の最新が `seen` でも `next` でもなければ `StaleEditError`。ほかの項目とほかの人は最新のまま。
 */
export function putMemberExtra(data: MemberExtraData, id: string, seen: ExtraFields | undefined, next: ExtraFields): MemberExtraData {
  const current = data.extras.find((e) => e.memberId === id);
  const [before, after, latest] = [effective(seen), effective(next), effective(current)];
  const changed = FIELDS.filter((f) => before[f] !== after[f]);
  if (changed.some((f) => latest[f] !== before[f] && latest[f] !== after[f])) throw new StaleEditError();
  const pending = changed.filter((f) => latest[f] !== after[f]);
  if (pending.length === 0) return data;
  return withExtra(data, id, { ...current, memberId: id, ...Object.fromEntries(pending.map((f) => [f, after[f]])) });
}

/** 1人の設定を初期値に戻す。最新が表示中の値(`seen`)でも初期値でもなければ `StaleEditError`。 */
export function resetMemberExtra(data: MemberExtraData, id: string, seen: ExtraFields): MemberExtraData {
  const current = data.extras.find((e) => e.memberId === id);
  if (!current) return data;
  const latest = effective(current);
  const matches = (other: Required<ExtraFields>) => FIELDS.every((f) => latest[f] === other[f]);
  if (!matches(effective(seen)) && !matches(effective(undefined))) throw new StaleEditError();
  return { ...data, extras: data.extras.filter((e) => e.memberId !== id) };
}

export type ExtraRow = ExtraFields & { id: string };

/** 取込: 渡した人の設定を反映する(省略した項目は今の値を保つ)。プレビューで読んだ版のままのときだけ。 */
export function importMemberExtras(data: MemberExtraData, version: number, previewVersion: number, rows: readonly ExtraRow[]): MemberExtraData {
  return replaceAtVersion(data, version, previewVersion, (current) =>
    rows.reduce((result, row) => {
      const before = result.extras.find((e) => e.memberId === row.id);
      return withExtra(result, row.id, {
        memberId: row.id,
        weight: row.weight ?? before?.weight,
        eligible: row.eligible ?? before?.eligible ?? DEFAULT_ELIGIBLE,
      });
    }, current)
  );
}
