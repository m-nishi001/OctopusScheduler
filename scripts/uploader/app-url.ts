/**
 * アプリの公開 URL の検査。この URL から取得したスクリプトを実行し、管理者のパスワードを送るので、
 * `https://` だけを許可する(例外は `http://localhost` と `http://127.0.0.1`。ポートは任意)。
 * ホスト名は書かれた文字列の完全一致で判定し、`user@host` の形は拒否する。
 */
const LOCAL_HTTP_HOSTS = new Set(["localhost", "127.0.0.1"]);

/** 検査して、末尾の `/` やパスを除いた URL(オリジン)を返す。使えない URL は例外。 */
export function normalizeAppUrl(raw: string): string {
  const text = raw.trim();
  const scheme = /^(https?):\/\//i.exec(text);
  if (!scheme) throw new Error("アプリの URL は https:// で始めてください");
  const authority = text.slice(scheme[0].length).split(/[/\\?#]/)[0] ?? "";
  if (authority.includes("@")) throw new Error("アプリの URL に「@」は使えません");
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error("アプリの URL の形が正しくありません");
  }
  if (url.protocol === "http:" && !LOCAL_HTTP_HOSTS.has(authority.replace(/:\d*$/, "").toLowerCase())) {
    throw new Error("http:// は http://localhost と http://127.0.0.1 だけ使えます。https:// の URL を指定してください");
  }
  return url.origin;
}
