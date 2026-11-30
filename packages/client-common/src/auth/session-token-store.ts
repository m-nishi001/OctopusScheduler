/**
 * ログイン中の管理者セッショントークンを保持する(メモリ + sessionStorage)。
 * タブを閉じれば消える。再読み込みと、`window.open`(noopener なし)で開いた別タブには引き継がれる。
 * APIクライアントが呼び出しごとに読み、サーバーへ自動で付与する。
 * sessionStorage が使えない環境(プライベートモード等)でもメモリ上では動く。
 */
const STORAGE_KEY = "octopus-session-token";

let memoryToken: string | null | undefined;

/** このタブのセッショントークンを返す。メモリ上に持ち、無ければ sessionStorage から読む。使えない環境では null。 */
export function getSessionToken(): string | null {
  if (memoryToken !== undefined) return memoryToken;
  try {
    memoryToken = globalThis.sessionStorage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    memoryToken = null;
  }
  return memoryToken;
}

/** セッショントークンを保存する(null なら消す)。sessionStorage が使えない環境でも、メモリ上には持つ。 */
export function setSessionToken(token: string | null): void {
  memoryToken = token;
  try {
    if (token) globalThis.sessionStorage?.setItem(STORAGE_KEY, token);
    else globalThis.sessionStorage?.removeItem(STORAGE_KEY);
  } catch {
    // 永続化できなくてもメモリ上のトークンで動作を続ける
  }
}
