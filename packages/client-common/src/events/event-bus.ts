import mitt from "mitt";

export const eventBus = mitt<{
  transitionPage: { transitionUrl: string };
  // 正がサーバーのレコードの、この端末の控え(レコードかファイル)が変わった。一覧などは読み直す。
  "records:changed": { kind: string };
}>();
