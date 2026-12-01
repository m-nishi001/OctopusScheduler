import { computed, ref, shallowRef } from "vue";
import { sameValue, StaleEditError } from "@octopus/sync-engine/put-item";

/** 参照を共有しない写し(配列・オブジェクトの編集が、読み込んだ値を壊さないように)。 */
const clone = <V>(v: V): V => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as V));

/** 入力の途中の1項目。`seen` は最初に触れたときに表示していた値(読み込み前の入力は、最初に読み込んだ値)。 */
export interface DraftField<V> {
  value: V;
  seen?: { value: V };
}

type Draft<T> = { [K in keyof T]?: DraftField<T[K]> };

/**
 * 設定フォームの「読み込んだ値」と「入力の途中」を分けて持つ、画面に依存しないモデル。
 *
 * - `base`: 控えから読み込んだ値。読み込み・取り込みはここだけを更新する。
 * - `draft`: 利用者が触った項目だけ。値と、その前提(`seen`)を持つ。読み込みや取り込みは触れない(入力も前提も変わらない)。
 * - 表示する値は `draft[項目].value ?? base[項目]`(`view`)。
 * - 未保存の変更があるか(`dirty`)は、`draft` が空でないかから導く。別のフラグは持たない。
 * - 保存は、サーバーの最新の値に `draft` を当てる関数を渡す。触った項目は、最新が `seen` か自分の値のときだけ当て、
 *   そうでなければ他の人が変えたとして `StaleEditError`。触らない項目は最新のまま。
 *
 * 入力欄は読み込み前から操作できる。値は項目(最上位のキー)単位で比べる(配列は配列全体で1項目)。
 * `normalize` は入力の値を保存する形にそろえる関数(範囲に丸めるなど。項目ごとに独立していること)。
 */
export function useFormDraft<T extends object>(empty: T, fetch: () => Promise<T>, normalize: (form: T) => T = (form) => form) {
  const base = shallowRef<T>(clone(empty));
  const draft = shallowRef<Draft<T>>({});
  /** 最初の読み込みが終わったか(成功 `loaded` / 失敗 `failed`)。 */
  const status = ref<"loading" | "loaded" | "failed">("loading");

  let seq = 0;
  let settleFirst: () => void = () => {};
  const firstSettled = new Promise<void>((resolve) => { settleFirst = resolve; });
  const keysOf = (d: Draft<T>) => Object.keys(d) as (keyof T)[];

  /** 控えの値を読み直して `base` にする。`draft` の値と前提には触れない。遅れて返った古い読み込みは捨てる。 */
  async function load(): Promise<void> {
    const mine = ++seq;
    try {
      const next = await fetch();
      if (mine === seq) {
        // 読み込み前に入力した項目の前提は、最初に読み込んだ値
        if (status.value !== "loaded") {
          const filled = { ...draft.value };
          for (const key of keysOf(filled)) filled[key] = { value: filled[key]!.value, seen: filled[key]!.seen ?? { value: clone(next[key]) } };
          draft.value = filled;
        }
        base.value = next;
        status.value = "loaded";
      }
    } catch (error) {
      console.error("Failed to load form:", error);
      if (mine === seq && status.value === "loading") status.value = "failed";
    } finally {
      if (mine === seq) settleFirst();
    }
  }

  /** 表示する値。 */
  const view = computed<Readonly<T>>(() => {
    const out = { ...base.value };
    for (const key of keysOf(draft.value)) out[key] = draft.value[key]!.value;
    return out;
  });

  const dirty = computed(() => Object.keys(draft.value).length > 0);

  /** いま表示している値と、その前提。編集のダイアログは開いた時点でこれを持ち、{@link edit} に渡す。 */
  function snapshot<K extends keyof T>(key: K): DraftField<T[K]> {
    const touched = draft.value[key] as DraftField<T[K]> | undefined;
    return clone({ value: view.value[key], seen: touched ? touched.seen : status.value === "loaded" ? { value: base.value[key] } : undefined });
  }

  function put<K extends keyof T>(key: K, field: DraftField<T[K]>): void {
    draft.value = { ...draft.value, [key]: field };
  }

  function set<K extends keyof T>(key: K, value: T[K]): void {
    put(key, { value, seen: snapshot(key).seen });
  }

  /** 配列・オブジェクトの項目を、写しに対して編集する。`from` は編集の元(省略はいま表示している値)。 */
  function edit<K extends keyof T>(key: K, mutate: (copy: T[K]) => void, from: DraftField<T[K]> = snapshot(key)): void {
    const copy = clone(from.value);
    mutate(copy);
    put(key, { value: copy, seen: from.seen });
  }

  /** 入力の途中をすべて捨てる。 */
  function discard(): void {
    draft.value = {};
  }

  const normalized = <K extends keyof T>(latest: T, key: K, value: T[K]): T[K] => normalize({ ...latest, [key]: value })[key];

  /** 最新の値に、入力の途中(`touched`)を当てる。 */
  function apply(latest: T, touched: Draft<T>): T {
    const out = { ...latest };
    for (const key of keysOf(touched)) {
      const { value, seen } = touched[key]!;
      const next = normalized(latest, key, value);
      if (!sameValue(latest[key], next) && !sameValue(latest[key], seen?.value)) throw new StaleEditError();
      out[key] = next;
    }
    return out;
  }

  /**
   * 保存する。`base` の読み込みを待ち(読み込めていなければ保存しない)、「最新の値に入力を当てる関数」を `send` に渡す。
   * 成功したら読み直し、保存した値のままの項目だけ `draft` から消す。
   */
  async function save(send: (applyTo: (latest: T) => T) => Promise<void>): Promise<void> {
    await firstSettled;
    if (status.value !== "loaded") throw new Error("設定を読み込めていないため保存できません");
    const sent: Draft<T> = clone(draft.value);
    await send((latest) => apply(latest, sent));
    const next = { ...draft.value };
    for (const key of keysOf(next)) {
      const mine = sent[key];
      if (!mine) continue;
      if (sameValue(next[key]!.value, mine.value)) delete next[key];
      // 保存中に書き換えた項目の前提は、いま保存した値(自分の保存を、他の人の変更と取り違えない)
      else next[key] = { value: next[key]!.value, seen: { value: normalized(base.value, key, mine.value) } };
    }
    draft.value = next;
    await load();
  }

  return { view, dirty, status, load, snapshot, set, edit, discard, save };
}
