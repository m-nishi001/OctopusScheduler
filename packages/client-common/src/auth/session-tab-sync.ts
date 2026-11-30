/**
 * ログアウトを、同じブラウザの別タブへ知らせる。
 * 「実行画面を開く」で開いたタブは同じトークンを持つ(sessionStorage のコピー)。片方でログアウトすると、
 * もう片方のトークンもサーバーで無効になるが、画面は自分では気づかないので知らせる。
 * 知らせにはトークンを入れ、受け取る側は同じトークンのときだけログアウトする(別々にログインしたタブは巻き込まない)。
 * BroadcastChannel が使えない環境では何もしない。
 */
const CHANNEL_NAME = "octopus-session";

interface LogoutMessage {
  type: "LOGOUT";
  token: string;
}

let channel: BroadcastChannel | null | undefined;

// 送受信で同じチャンネルを使う(自分が送ったものは自分には届かない)
function getChannel(): BroadcastChannel | null {
  if (channel === undefined) {
    try {
      channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL_NAME);
    } catch {
      channel = null;
    }
  }
  return channel;
}

/** このタブでログアウトしたことを知らせる。 */
export function announceLogout(token: string): void {
  getChannel()?.postMessage({ type: "LOGOUT", token } satisfies LogoutMessage);
}

/** 別タブのログアウトを受け取る。 */
export function onLogoutAnnounced(handler: (token: string) => void): void {
  getChannel()?.addEventListener("message", (event: MessageEvent<Partial<LogoutMessage> | null>) => {
    if (event.data?.type === "LOGOUT" && typeof event.data.token === "string") handler(event.data.token);
  });
}
