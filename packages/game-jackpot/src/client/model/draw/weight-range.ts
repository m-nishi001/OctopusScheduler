/** メンバー抽選の当選しやすさ（重み）が未設定のときの既定値と範囲（1〜10、標準5）。 */
export const DEFAULT_WEIGHT = 5;
export const MIN_WEIGHT = 1;
export const MAX_WEIGHT = 10;

/**
 * 重み（メンバーの当選しやすさ。景品はランクから求めた重み）を 1〜10 の整数に正規化する。範囲外・不正値はクランプ/既定値で補う。
 */
export function resolveWeight(weight: number | undefined): number {
  let w = weight ?? DEFAULT_WEIGHT;
  if (Number.isNaN(w) || !isFinite(w)) w = DEFAULT_WEIGHT;
  if (w < MIN_WEIGHT) w = MIN_WEIGHT;
  if (w > MAX_WEIGHT) w = MAX_WEIGHT;
  return Math.floor(w);
}
