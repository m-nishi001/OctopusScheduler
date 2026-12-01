/**
 * 保存の前提の確認。画面に表示していた項目(seen)と最新が違えば、他の人が変えたとみなして止める。依存を持たない純粋関数。
 */

/** 画面を開いたあとに他の人が同じものを変えたので、保存しなかった(何も上書きしていない)。 */
export class StaleEditError extends Error {
  /** 判定に使った最新のレコード(控えに反映する)。`commitRecordChange` が入れる。 */
  latest?: { version: number; data: unknown };

  constructor(message = "他の人が更新しました。上書きはしていません") {
    super(message);
    this.name = "StaleEditError";
  }
}

/** キーの順と undefined の項目を無視して比べるための文字列。 */
const canonical = (value: unknown): string | undefined =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v
  );

/** JSON にしたときの内容が同じか。 */
export const sameValue = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);

/**
 * 一覧の id の1件を、`seen`(画面に表示していた内容。追加なら undefined)から `next`(削除なら undefined)にする。
 * - 最新が next なら何もしない(同じ保存を繰り返しても二重にならない。削除はすでに無ければ成功)。同じ配列を返す。
 * - 最新が seen なら適用する(置き換えは位置を保ち、追加は末尾)。
 * - それ以外(削除された場合を含む)は {@link StaleEditError}。
 */
export function putItem<T extends { id: string }>(list: T[], id: string, seen: T | undefined, next: T | undefined): T[] {
  const latest = list.find((item) => item.id === id);
  if (sameValue(latest, next)) return list;
  if (!sameValue(latest, seen)) throw new StaleEditError();
  if (!next) return list.filter((item) => item.id !== id);
  return latest ? list.map((item) => (item.id === id ? next : item)) : [...list, next];
}

/**
 * 取り込み: プレビューで読んだ版(`previewVersion`)のままのときだけ、`apply` で書き換える。
 * 版が違っても、`apply` しても内容が変わらない(保存の応答が失われたあとの押し直し)なら何もしない。それ以外は {@link StaleEditError}。
 */
export function replaceAtVersion<T>(latest: T, version: number, previewVersion: number, apply: (current: T) => T): T {
  if (version === previewVersion) return apply(latest);
  const stale = () => new StaleEditError("他の人が更新しました。上書きはしていません。プレビューし直してください");
  let next: T;
  try {
    next = apply(latest);
  } catch {
    throw stale();
  }
  if (!sameValue(next, latest)) throw stale();
  return latest;
}

/** 入力のまま保存できない(利用者が直せる)。画面は、このメッセージをそのまま出す。 */
export class SaveInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SaveInputError";
  }
}
