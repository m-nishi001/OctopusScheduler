// 7種のテスト用の出力ファイル(すべて架空の内容)。画像はコードで作り、音声や動画は中身を問わないバイト列。
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";

const BOM = "\ufeff";
export const csv = (rows) => BOM + rows.map((r) => r.map((c) => (/[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",") + "\r\n").join("");
export const bytes = (text) => new TextEncoder().encode(text);

export function pngBytes(width, height, [r, g, b, a = 255] = [200, 40, 40]) {
  const png = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) png.data.set([r, g, b, a], i * 4);
  return new Uint8Array(PNG.sync.write(png));
}

export const ASSET_ROWS = [
  ["名前", "フォルダ"],
  ["theme.mp3", ""],
  ["slide.png", "photos"],
];

export const EVENT_ROWS = [
  ["ID", "種別", "開始", "終了", "素材", "表示", "フォルダ", "切替秒", "切替効果", "フェードアウト秒", "遷移先URL"],
  ["ev-1", "音楽", "2030-01-10 18:00", "2030-01-10 18:05", "theme.mp3", "", "", "", "", "2", ""],
  ["ev-2", "スクリーン", "2030-01-10 18:05", "2030-01-10 18:10", "", "スライドショー", "photos", "5", "フェード", "", ""],
];

export const MEMBER_ROWS = [
  ["ID", "名前", "写真", "管理者"],
  ["admin", "管理者", "", "あり"],
  ["m001", "架空 一郎", "m001.png", "なし"],
  ["m002", "架空 二郎", "", "なし"],
];

export const JACKPOT_MEMBER_ROWS = [
  ["ID", "名前", "当選しやすさ", "抽選対象"],
  ["m001", "", "8", "あり"],
  ["m002", "", "", "なし"],
];

export const PRIZE_ROWS = [
  ["ID", "名前", "景品ランク", "抽選画像"],
  ["p1", "架空の景品A", "5", "prize-a.png"],
  ["p2", "架空の景品B", "2", ""],
];

export const SCREEN_ROWS = [
  ["画面", "BGM"],
  ["オープニング", "opening.mp3"],
];

export const QUIZ_ROWS = [
  ["ID", "タイトル", "問題", "正解(選択肢の番号)", "BGM", "選択肢1", "選択肢2"],
  ["quiz-1", "第1問", "架空の問題です", "2", "quiz.mp3", "はい", "いいえ"],
];

/** 種類ごとのファイル名 → 中身を作る関数(`buildZip` は table-io のもの)。 */
export function sampleFiles(buildZip, buildZipOfCsvs, overrides = {}) {
  const rows = {
    assets: ASSET_ROWS,
    events: EVENT_ROWS,
    members: MEMBER_ROWS,
    jackpotMembers: JACKPOT_MEMBER_ROWS,
    prizes: PRIZE_ROWS,
    screens: SCREEN_ROWS,
    quizzes: QUIZ_ROWS,
    ...overrides,
  };
  return {
    "assets.zip": buildZip("assets.csv", csv(rows.assets), [
      ["theme.mp3", bytes("fake theme audio")],
      ["slide.png", pngBytes(4, 4)],
    ]),
    "events.zip": buildZip("events.csv", csv(rows.events), []),
    "members.zip": buildZip("members.csv", csv(rows.members), [["m001.png", pngBytes(900, 600)]]),
    "jackpot-members.csv": bytes(csv(rows.jackpotMembers)),
    "prizes.zip": buildZip("prizes.csv", csv(rows.prizes), [["prize-a.png", pngBytes(3, 3, [10, 200, 10])]]),
    "screens.zip": buildZipOfCsvs([["screens.csv", csv(rows.screens)]], [["opening.mp3", bytes("fake opening audio")]]),
    "quizzes.zip": buildZip("quizzes.csv", csv(rows.quizzes), [["quiz.mp3", bytes("fake quiz audio")]]),
  };
}

export function writeFiles(dir, files) {
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
}
