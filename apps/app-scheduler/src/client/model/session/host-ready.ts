/**
 * ホストが公開する「最新化の準備状態」。状態 `session` の `ready` 1個だけで、新しい名前空間は作らない。
 *   - false: ホストが Drive から最新のデータを取り込んでいる最中(操作端末の開始ボタンを無効にする)
 *   - true / 未公開: 準備ができている(ホストがまだ何も公開していない場合に、操作が止まらないようにする)
 * 真実はホストの取り込みの実行状況で、操作端末はこれを表示に使うだけ。
 */
export interface SessionSlice {
  path: string;
  ready: boolean;
}

/** 現在の画面と準備状態から、公開する `session` の状態を作る。 */
export function buildSessionSlice(path: string, ready: boolean): SessionSlice {
  return { path, ready };
}

/** 信頼境界。ルーム状態から準備状態を読む。`ready` が false と明示されたときだけ準備中。 */
export function readHostReady(data: Record<string, unknown> | null | undefined): boolean {
  const session = data?.session;
  if (typeof session !== "object" || session === null) return true;
  return (session as { ready?: unknown }).ready !== false;
}
