/**
 * 投入するフォルダの直下から、決まった名前の7種のファイルを見つける(純粋関数)。
 * 名前の推測(日時や ` (1)` が付いた名前の解釈)はしない。
 */

/** 投入する種類。この順に1つずつ投入する(後ろの種類は、前の種類で入れたものを参照する)。 */
export const CATEGORIES = ["assets", "events", "members", "jackpot-members", "prizes", "screens", "quizzes"] as const;
export type Category = (typeof CATEGORIES)[number];

/** フォルダの直下の1件。 */
export interface DirEntry {
  name: string;
  size: number;
  mtimeMs: number;
  isDirectory: boolean;
}

const FIXED_NAMES: Readonly<Record<string, Category>> = {
  "assets.zip": "assets",
  "events.zip": "events",
  "members.zip": "members",
  "jackpot-members.csv": "jackpot-members",
  "prizes.zip": "prizes",
  "screens.zip": "screens",
  "quizzes.zip": "quizzes",
};

const ASSET_PART = /^assets-([1-9]\d*)\.zip$/;

export interface Discovery {
  /** 種類ごとのファイル。分割された素材は番号順。 */
  found: Map<Category, DirEntry[]>;
  /** ファイルはあるが使えない種類 → 理由。 */
  problems: Map<Category, string>;
  /** 対象外のファイルの名前(サブフォルダは含めない)。 */
  ignored: string[];
}

/** 一覧から、種類ごとのファイルを決める。 */
export function discoverFiles(entries: readonly DirEntry[]): Discovery {
  const found = new Map<Category, DirEntry[]>();
  const problems = new Map<Category, string>();
  const ignored: string[] = [];
  const parts: { no: number; entry: DirEntry }[] = [];
  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const category = Object.hasOwn(FIXED_NAMES, entry.name) ? FIXED_NAMES[entry.name] : undefined;
    const part = ASSET_PART.exec(entry.name);
    if (category) found.set(category, [entry]);
    else if (part) parts.push({ no: Number(part[1]), entry });
    else ignored.push(entry.name);
  }
  if (parts.length > 0) {
    parts.sort((a, b) => a.no - b.no);
    const whole = found.get("assets") ?? [];
    const files = [...whole, ...parts.map((p) => p.entry)];
    found.set("assets", files);
    if (whole.length > 0) {
      problems.set("assets", "assets.zip と assets-番号.zip が両方あります。古いファイルを消すか、シートで出力し直してください");
    } else if (parts.some((p, i) => p.no !== i + 1)) {
      problems.set("assets", "assets-番号.zip の番号が欠けています。シートで出力し直してください");
    }
  }
  return { found, problems, ignored: ignored.sort() };
}
