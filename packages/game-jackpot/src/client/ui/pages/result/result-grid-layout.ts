/** 結果一覧の並べ方。当選者の全員が、スクロールせずに枠の中へ収まる大きさ（px）。 */
export interface ResultGridLayout {
  cols: number;
  rows: number;
  gap: number;
  cardHeight: number;
  cardPad: number;
  cardBorder: number;
  photoSize: number;
  nameSize: number;
  prizeSize: number;
}

/** 倍率1のときのカードの大きさ。列の数は、この形を一番大きく表示できるものを選ぶ。 */
const BASE_CARD = { width: 300, height: 76 };
/** 件数が少ないときに大きくしすぎないための上限。 */
const MAX_SCALE = 1.5;
/** 名前と景品名の行の高さ（文字の大きさに対する比。画面の CSS の line-height と同じ値）。 */
export const RESULT_LINE_HEIGHT = 1.15;

/**
 * `count` 件を `width` x `height` の枠に全部収める並べ方を計算する。
 * 列の数をすべて試して、カードが一番大きくなるものを選ぶ。
 * 寸法は切り捨てるので、`rows * cardHeight + (rows - 1) * gap` は `height` を超えない。
 */
export function computeResultGridLayout(count: number, width: number, height: number): ResultGridLayout {
  const total = Math.max(1, Math.floor(count));
  let best = { cols: 1, rows: total, gap: 0, cellWidth: 0, cellHeight: 0, scale: -1 };
  for (let cols = 1; cols <= total; cols++) {
    const rows = Math.ceil(total / cols);
    // 行が多いほど間隔を詰める（間隔の合計は高さの1割まで）
    const gap = Math.max(0, Math.floor(Math.min(14, (height * 0.1) / rows, (width * 0.1) / cols)));
    const cellWidth = (width - gap * (cols - 1)) / cols;
    const cellHeight = (height - gap * (rows - 1)) / rows;
    const scale = Math.min(MAX_SCALE, cellWidth / BASE_CARD.width, cellHeight / BASE_CARD.height);
    if (scale > best.scale) best = { cols, rows, gap, cellWidth, cellHeight, scale };
  }

  const cardHeight = Math.max(0, Math.floor(Math.min(best.cellHeight, BASE_CARD.height * MAX_SCALE)));
  const cardBorder = cardHeight >= 40 ? 2 : 1;
  const cardPad = Math.floor(Math.min(14, cardHeight * 0.1));
  const inner = Math.max(0, cardHeight - cardBorder * 2 - cardPad * 2);
  const photoSize = Math.floor(Math.max(0, Math.min(inner, best.cellWidth * 0.22, 96)));
  // 名前と景品名の2行が、カードの内側の高さに収まる大きさにする
  const nameSize = Math.floor(Math.max(0, Math.min(inner / (RESULT_LINE_HEIGHT * 1.8), best.cellWidth * 0.085, 30)));
  const prizeSize = Math.floor(nameSize * 0.8);

  return { cols: best.cols, rows: best.rows, gap: best.gap, cardHeight, cardPad, cardBorder, photoSize, nameSize, prizeSize };
}
