import type { JackpotMemberExtra } from "./member/jackpot-member-extra";

/**
 * 景品のレコード `jackpot-config.json` の形式の版。
 * 1: メンバーの「ランク」を廃止し、当選しやすさを1〜10(既定5)に、景品の重みを景品ランク1〜5(既定3)にした。
 * 2: デモ・結果画面の使っていない項目(demoSe2・resultSe1・resultSe2)を消し、demoSe1 を demoDrawSe に改名した。
 */
export const JACKPOT_SCHEMA_VERSION = 2;

/** メンバーの拡張設定の形式の版。1: 当選しやすさを1〜10(既定5)にした。 */
export const MEMBER_EXTRA_SCHEMA_VERSION = 1;

/** メンバーの拡張設定の保存形式。版つきのオブジェクトにして、一覧は `extras` に持つ。 */
export interface MemberExtraData {
  schemaVersion: number;
  extras: JackpotMemberExtra[];
}
