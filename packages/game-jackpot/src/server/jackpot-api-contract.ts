/**
 * jackpot-game の GAS エンドポイント契約(唯一の正準定義)。
 */
import type { ApiCallOptions, BlobRoute, SaveRecordResult, SaveVersionedRecordArgs } from "@octopus/infrastructures/interfaces";
import { StorageModule } from "@octopus/infrastructures/compositions";

export const JACKPOT_GAME_PREFIX = "jackpotGame" as const;

/** 素材のファイルの送受信先。Cloudflare はバイナリの `/blobs`、GAS は `putBlob` / `getBlob`(base64 のデータURL。GAS 専用)。 */
export const JACKPOT_BLOB_ROUTE: BlobRoute = {
  module: StorageModule.Jackpot,
  gasPut: `${JACKPOT_GAME_PREFIX}_putBlob`,
  gasGet: `${JACKPOT_GAME_PREFIX}_getBlob`,
};

export const JACKPOT_GAME_ENDPOINTS = [
  "getRecord",
  "saveRecord",
  "existsBlobs",
  "putBlob",
  "getBlob",
  "getMemberExtras",
  "saveMemberExtras",
] as const;

export type JackpotGameEndpointName = (typeof JACKPOT_GAME_ENDPOINTS)[number];

export type JackpotGameFunctionName =
  `${typeof JACKPOT_GAME_PREFIX}_${JackpotGameEndpointName}`;

/**
 * 景品1件。画像・音声は中身を持たず、素材の名前(ファイル名)で参照する。
 * 名前から中身(ハッシュ)への対応は、レコードの `media`(索引)にある。
 */
export interface Prize {
  id: string;
  name: string;
  /** 景品ランク(1〜5、標準3)。大きいほど豪華でレア(当選しにくい)。未設定時は既定値(3)が使われる。 */
  rank?: number;
  /**
   * 確変対応あり。ONの景品だけが確変ターンで「当たり…だが！」のフェイク演出(1枚目=フェイク、2枚目=本当の結果)に使われ、
   * 画像2・当選画像2・BGM2が有効になる。未設定の古いデータは、2枚目の素材があればONとして扱う(読み込み時に補う)。
   */
  kakuhen?: boolean;
  /**
   * 当選対象。false の景品は絶対に当たらない(通常の抽選にも確変の取り置きにも入らない)。
   * ダミー当選・演出の埋め草としては使える。未設定は true(当選対象)。
   */
  drawable?: boolean;
  /**
   * 確変の回に、この景品が当たるときに「ダミー当選」として先に見せる景品の ID(任意)。
   * 未指定・存在しない・この景品自身を指す場合は、ダミーをランダムに選ぶ。
   */
  kakuhenDummyPrizeId?: string;
  image?: string;
  image2?: string;
  bgm1?: string;
  bgm2?: string;
  animation?: string;
  order: number;
  winningImage1?: string;
  winningImage2?: string;
}

/** 画面設定の1項目(画面名・項目名・値)。値は JSON のテキストで、素材は名前で参照する({@link screenMediaNames})。 */
export interface ScreenSettingRecord {
  screenName: string;
  settingName: string;
  settingValue: string;
}

/** 素材1つの情報。ハッシュは `hashBlob` の値(ファイルそのものの内容)。 */
export interface MediaInfo {
  hash: string;
  mime: string;
  size: number;
}

/**
 * 景品と画面設定のレコードの data。景品と画面設定をまとめて持つ(景品と画面設定にまたがる素材の参照も、ここで1つに数えられる)。
 * `media` は「景品と画面設定が参照している名前 → 素材」の索引で、保存のたびに作り直す(状態として別に持たない)。
 * 同じ名前は同じ素材として、ジャックポットの中で1つだけ持つ。
 */
export interface JackpotRecord {
  /** データ形式の版(保存の版とは別)。 */
  schemaVersion?: number;
  prizes: Prize[];
  screens: ScreenSettingRecord[];
  media: Record<string, MediaInfo>;
}

/** 景品1件が参照している素材の名前(重複・空は含めない)。 */
export function prizeMediaNames(p: Prize): string[] {
  const names = [p.image, p.image2, p.winningImage1, p.winningImage2, p.bgm1, p.bgm2];
  return [...new Set(names.filter((n): n is string => !!n))];
}

/** 値が素材の名前(1つ)である項目。各画面の BGM(`bgm`)、項目・ページの画像(`image`)と効果音(`se`)、結果画面の BGM(`resultBgm`)。 */
const SCREEN_MEDIA_KEYS: ReadonlySet<string> = new Set([
  "bgm", "image", "se", "resultBgm",
]);
/** 値が素材の名前の配列である項目(本抽選のメンバー抽選 BGM・景品抽選 BGM)。 */
const SCREEN_MEDIA_LIST_KEYS: ReadonlySet<string> = new Set(["memberLotteryBgms", "memberResultBgms", "prizeLotteryBgms"]);

/** 画面設定1項目が参照している素材の名前(重複・空は含めない)。値が JSON でなければ何も参照していない。 */
export function screenMediaNames(s: ScreenSettingRecord): string[] {
  let value: unknown;
  try {
    value = JSON.parse(s.settingValue);
  } catch {
    return [];
  }
  const names = new Set<string>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    for (const [key, child] of Object.entries(v)) {
      if (SCREEN_MEDIA_KEYS.has(key) && typeof child === "string") names.add(child);
      else if (SCREEN_MEDIA_LIST_KEYS.has(key) && Array.isArray(child)) child.forEach((n) => typeof n === "string" && names.add(n));
      else walk(child);
    }
  };
  walk(value);
  names.delete("");
  return [...names];
}

/** 景品と画面設定が参照している素材の名前の、1件ごとのまとまり(索引を作り直す `deriveMedia` に渡す)。 */
export const jackpotMediaRefs = (r: Pick<JackpotRecord, "prizes" | "screens">): string[][] => [
  ...r.prizes.map(prizeMediaNames),
  ...r.screens.map(screenMediaNames),
];

/** 景品と画面設定のレコードのサーバー上の名前。 */
export const JACKPOT_RECORD_FILE = "jackpot-config.json";

/** メンバーの拡張設定(当選しやすさ・抽選対象)のサーバー上の名前。 */
export const MEMBER_EXTRAS_FILE = "member-extras.json";

/** レコードが参照するハッシュは、索引 `media` の値。形が違っても例外にしない(その場合は何も参照していない)。 */
export function jackpotRecordHashes(data: unknown): string[] {
  const media = (data as Partial<JackpotRecord> | null)?.media;
  if (!media || typeof media !== "object") return [];
  return Object.values(media).flatMap((m) => (typeof m?.hash === "string" ? [m.hash] : []));
}

/**
 * クライアントが直接呼び出せる型付きAPI。`createTypedApiClient()` で生成される
 * Proxyの型として使う。各メソッドの引数・戻り値は `server/endpoints.ts` と
 * その先の use-case 実装の実際のシグネチャに合わせている。
 */
export interface JackpotGameApi {
  /** 景品・画面設定のレコード(`{ version, data }` のテキスト)を返す。まだ保存されていなければ json は null。形式が違えば失敗。 */
  getRecord(args?: undefined, options?: ApiCallOptions): Promise<{ json: string | null }>;
  /** レコードを、元にした版を添えて保存する。版が違えば書かずに現在のレコードを返し、参照先のファイルが無ければ書かない。レコードから外れたファイルは消す。 */
  saveRecord(args: SaveVersionedRecordArgs, options?: ApiCallOptions): Promise<SaveRecordResult>;
  existsBlobs(args: { hashes: string[] }, options?: ApiCallOptions): Promise<{ existing: string[] }>;
  putBlob(args: { hash: string; dataUrl: string }, options?: ApiCallOptions): Promise<void>;
  getBlob(args: { hash: string }, options?: ApiCallOptions): Promise<{ dataUrl: string | null }>;
  /** メンバーの拡張設定(`{ version, data }` のテキスト)を返す。まだ保存されていなければ json は null。 */
  getMemberExtras(args?: undefined, options?: ApiCallOptions): Promise<{ json: string | null }>;
  /** メンバーの拡張設定を、元にした版を添えて保存する。版が違えば書かずに現在のレコードを返す。 */
  saveMemberExtras(args: SaveVersionedRecordArgs, options?: ApiCallOptions): Promise<SaveRecordResult>;
}

/** `JackpotGameApi` をDI解決するためのトークン。 */
export const IJackpotGameApiToken = Symbol("IJackpotGameApi");
