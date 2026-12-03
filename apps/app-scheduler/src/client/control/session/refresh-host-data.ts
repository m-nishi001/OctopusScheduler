import { DATA_CATEGORIES, type DataCategory } from "@octopus/session-hub";
import { hostDataBus } from "@octopus/composables";
import { prepareHostData, pullHostAssets, type PrepareResult } from "./prepare-host-data";

/**
 * 実行中に届いた更新カテゴリを、待機中の集合へ併合する(純関数。元の集合は変えない)。
 * 併合結果は常に `DATA_CATEGORIES` の並び順で重複なし。
 */
export function mergePendingCategories(
  pending: readonly DataCategory[],
  incoming: readonly DataCategory[],
): DataCategory[] {
  const all = new Set<DataCategory>([...pending, ...incoming]);
  return DATA_CATEGORIES.filter((c) => all.has(c));
}

interface Pending {
  categories: DataCategory[];
  promise: Promise<PrepareResult>;
  start: () => void;
}

let inFlight: Promise<PrepareResult> | null = null;
let pending: Pending | null = null;

function run(categories: DataCategory[]): Promise<PrepareResult> {
  const p = (async () => {
    const result = await prepareHostData();
    // 素材の先読み(prepareHostData 内)は待たない作りなので、素材の更新を画面へ通知する前に、一覧と中身の取り込みを待つ
    // (待たないと、通知を受けた画面が古い一覧を読んでしまう)
    if (result.ok && categories.includes("assets")) await pullHostAssets();
    if (result.ok) hostDataBus.emit("dataUpdated", categories);
    return result;
  })();
  inFlight = p;
  const settle = (): void => {
    inFlight = null;
    const next = pending;
    pending = null;
    next?.start();
  };
  p.then(settle, settle);
  return p;
}

/**
 * ホストのデータを最新化し、成功したら `hostDataBus` へ `dataUpdated` を流す。
 * 取り込みはカテゴリ単位に分けられないため、`prepareHostData` を丸ごと呼ぶ(通知は更新対象のカテゴリ)。
 * 実行中でなければすぐ実行。実行中に来た呼び出しは1つの待機にまとめ、今の実行が終わってから
 * 1回だけ実行する(更新の取りこぼしなし)。失敗しても通知せず、次の呼び出しには影響しない。
 * @param categories 更新対象。省略時は全カテゴリ。
 */
export function refreshHostData(categories: readonly DataCategory[] = DATA_CATEGORIES): Promise<PrepareResult> {
  if (!inFlight) return run(mergePendingCategories([], categories));
  if (pending) {
    pending.categories = mergePendingCategories(pending.categories, categories);
    return pending.promise;
  }
  let resolve!: (r: PrepareResult) => void;
  const promise = new Promise<PrepareResult>((r) => (resolve = r));
  const next: Pending = {
    categories: mergePendingCategories([], categories),
    promise,
    start: () => void run(next.categories).then(resolve),
  };
  pending = next;
  return promise;
}
