import type { DeviceRole } from "../../shared/session-types";

/**
 * 端末の入室情報(sessionId/deviceId/token と、ホストが適用済みの seq)をリロードを跨いで保持する(タブを閉じるまで)。
 * スマホの誤リロードやタブの再読み込みから自動で復帰するためのもの。
 *
 * sessionStorage が使えない環境(プライベートブラウズ等)でも例外にせず、メモリ上で動く。
 */
export interface DeviceStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

/** メモリ上だけの `DeviceStore`。ブラウザの保存が使えない環境と、テストで使う。 */
export class MemoryDeviceStore implements DeviceStore {
  private readonly map = new Map<string, string>();
  get(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  set(key: string, value: string): void {
    this.map.set(key, value);
  }
  remove(key: string): void {
    this.map.delete(key);
  }
}

/** ブラウザの sessionStorage を使う `DeviceStore`。保存できない環境(プライベートモード等)では、読み書きが失敗してもメモリ上の保存に切り替えて動き続ける。 */
export function createBrowserDeviceStore(storage?: Storage): DeviceStore {
  const fallback = new MemoryDeviceStore();
  let backing: Storage | null = null;
  try {
    backing = storage ?? (typeof sessionStorage !== "undefined" ? sessionStorage : null);
  } catch {
    backing = null;
  }
  return {
    get(key) {
      try {
        return backing ? backing.getItem(key) : fallback.get(key);
      } catch {
        return fallback.get(key);
      }
    },
    set(key, value) {
      try {
        if (backing) backing.setItem(key, value);
        else fallback.set(key, value);
      } catch {
        fallback.set(key, value);
      }
    },
    remove(key) {
      try {
        if (backing) backing.removeItem(key);
        else fallback.remove(key);
      } catch {
        fallback.remove(key);
      }
    },
  };
}

/** 保存する入室情報。 */
export interface StoredCredentials {
  sessionId: string;
  deviceId: string;
  token: string;
  role: DeviceRole;
  label: string;
  /** ホストが適用済みの最後の seq。 */
  appliedSeq: number;
}

/** 役割ごとに、同一ブラウザで別々に保持する(管理とホストを同じブラウザで試す場合がある)。 */
export const credentialsKey = (role: StoredCredentials["role"]): string => `octopus.session.${role}`;

/** この端末が持っている入室情報(端末ID・トークンなど)を役割ごとに読む。無い・壊れている場合は null。 */
export function loadCredentials(store: DeviceStore, role: StoredCredentials["role"]): StoredCredentials | null {
  const raw = store.get(credentialsKey(role));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredCredentials>;
    if (
      typeof parsed.sessionId === "string" &&
      typeof parsed.deviceId === "string" &&
      typeof parsed.token === "string" &&
      parsed.role === role
    ) {
      return {
        sessionId: parsed.sessionId,
        deviceId: parsed.deviceId,
        token: parsed.token,
        role,
        label: typeof parsed.label === "string" ? parsed.label : "",
        appliedSeq: typeof parsed.appliedSeq === "number" ? parsed.appliedSeq : 0,
      };
    }
  } catch {
    // 壊れた記録は無視して消す
  }
  store.remove(credentialsKey(role));
  return null;
}

/** 入室情報を役割ごとに保存する。リロードしても同じ端末として復帰できるようにするため。 */
export function saveCredentials(store: DeviceStore, creds: StoredCredentials): void {
  store.set(credentialsKey(creds.role), JSON.stringify(creds));
}

/** 役割ごとの入室情報を消す。 */
export function clearCredentials(store: DeviceStore, role: StoredCredentials["role"]): void {
  store.remove(credentialsKey(role));
}
