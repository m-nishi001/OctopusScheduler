/**
 * 景品の当選発表で、景品名を出すか。管理画面の「本抽選画面設定」で決める。
 * OFF のときは景品名を出さず、その分の場所も当選画像に使う。
 */
export const DEFAULT_SHOW_PRIZE_NAME = true;

/** 保存されている画面設定（`main-screen-settings`）から取り出す。無い・boolean 以外のときは既定(出す)。 */
export function parseShowPrizeName(settings: unknown): boolean {
  if (typeof settings !== "object" || settings === null) return DEFAULT_SHOW_PRIZE_NAME;
  const v = (settings as { showPrizeName?: unknown }).showPrizeName;
  return typeof v === "boolean" ? v : DEFAULT_SHOW_PRIZE_NAME;
}
