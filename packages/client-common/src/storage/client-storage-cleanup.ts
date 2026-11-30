/**
 * 以前の版が localStorage に残した軽量キーの掃除。
 * いまは sessionStorage に持つので、端末に残っているもの(トークンなど)を消す。
 */
const LEGACY_KEYS = ["octopus-session-token", "media-panel.fadeSec", "jackpot-game-members-json"];
/** 入室情報・ホストのイベント・参加者のエントリー/回答など。 */
const LEGACY_PREFIX = "octopus.";

/** 旧キーを localStorage から消す。ほかのキーには触れない。localStorage が使えない環境では何もしない。 */
export function purgeLegacyLocalStorage(): void {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return;
    // 消すと添字がずれるので、先にキーを集める
    const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
    for (const key of keys) {
      if (key !== null && (LEGACY_KEYS.includes(key) || key.startsWith(LEGACY_PREFIX))) storage.removeItem(key);
    }
  } catch {
    // 使えない環境では、消すものも残っていない
  }
}
