/**
 * ブラウザ(スプレッドシートの GAS パネル)から、アプリへ直接反映するための `window.OctopusSheetUploader`。
 * 送る内容と順序は CLI と同じ(`importCategory`)。素材は先に `putBlob` で上げてあるので、ここでは中身なしの目印(ハッシュ付き)で渡す。
 */
import { importCategory } from "./categories";
import { CATEGORIES } from "./file-discovery";
import type { Category } from "./file-discovery";
import { createRemotePorts, MAX_HASHES_PER_EXISTS } from "./ports";
import { sniffImageMime } from "./browser-photo-stub";
import { AuthError, InvalidCredentialsError, createRemoteClient } from "./remote-client";

const ADMIN_ID = "admin";
const EXISTS_RPC: Record<string, string> = {
  "octopus-scheduler": "octopusScheduler_existsAssetBlobs",
  "jackpot-game": "jackpotGame_existsBlobs",
  "quiz-game": "quizGame_existsBlobs",
  accounts: "accounts_existsMemberPhotos",
};

export interface MediaEntry {
  sha256: string;
  module: string;
  kind?: string;
  mimeType: string;
  size?: number;
}
export interface PayloadCategory {
  name: string;
  csvFiles: { name: string; content: string }[];
  media?: Record<string, MediaEntry>;
}
export type Progress = string | { label?: string; category?: string; done: number; total: number; unit?: string };

/** 中身を持たない、アップロード済みの素材の目印。`hashBlob` はこのハッシュをそのまま使う。 */
class UploadedFile extends File {
  readonly knownHash: string;
  private readonly declaredSize: number;
  constructor(name: string, entry: MediaEntry) {
    super([], name, { type: entry.mimeType });
    this.knownHash = entry.sha256;
    this.declaredSize = entry.size ?? 0;
  }
  override get size(): number {
    return this.declaredSize;
  }
}

/** メンバー写真の保存キーは SHA-256 の先頭16桁(契約の32桁の先頭half)。 */
const photoKey = (hash: string): string => hash.slice(0, 16);
/** `putBlob("accounts", ...)` で送った写真(取り込みが、同じバイト列を再変換せずに使う)。 */
const sentPhotos = new Map<string, Uint8Array>();

const toDataUrl = (bytes: Uint8Array, mime: string): string => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(binary)}`;
};

const clientOf = (baseUrl: string, token?: string) => createRemoteClient({ baseUrl: baseUrl.replace(/\/+$/, ""), token });

/** 認証の失敗は `status === 401` を付けて返す(パネルが再ログインを案内する)。 */
async function guard<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (e) {
    if (e instanceof AuthError || e instanceof InvalidCredentialsError) throw Object.assign(new Error(`401 ${e.message}`), { status: 401 });
    throw e;
  }
}

export const OctopusSheetUploader = {
  login: (baseUrl: string, password: string): Promise<{ token: string }> =>
    guard(async () => {
      const client = clientOf(baseUrl);
      await client.login(ADMIN_ID, password);
      return { token: client.token! };
    }),

  async logout(baseUrl: string, token: string): Promise<void> {
    await clientOf(baseUrl, token).logout();
  },

  /** 欠けているハッシュだけを返す(500 件ずつ問い合わせる)。 */
  existsBlobs: (baseUrl: string, token: string, module: string, hashes: string[]): Promise<string[]> =>
    guard(async () => {
      const name = EXISTS_RPC[module];
      if (!name) throw new Error(`知らない module です: ${module}`);
      const client = clientOf(baseUrl, token);
      const existing = new Set<string>();
      const keyOf = module === "accounts" ? photoKey : (h: string) => h;
      const keys = hashes.map(keyOf);
      for (let i = 0; i < keys.length; i += MAX_HASHES_PER_EXISTS) {
        const result = await client.rpc<{ existing: string[] }>(name, { hashes: keys.slice(i, i + MAX_HASHES_PER_EXISTS) });
        for (const h of result.existing) existing.add(h);
      }
      return hashes.filter((h) => !existing.has(keyOf(h)));
    }),

  putBlob: (baseUrl: string, token: string, module: string, hash: string, bytes: Uint8Array, mimeType: string): Promise<void> =>
    guard(async () => {
      const client = clientOf(baseUrl, token);
      if (module !== "accounts") return client.putBlob(module, hash, new Blob([bytes as BlobPart], { type: mimeType }));
      // メンバー写真は /blobs ではなく、既存の RPC(データ URL)で送る
      const mime = sniffImageMime(bytes) ?? mimeType;
      await client.rpc("accounts_putMemberPhoto", { hash: photoKey(hash), dataUrl: toDataUrl(bytes, mime) });
      sentPhotos.set(photoKey(hash), bytes);
    }),

  /** 7種を CLI と同じ順に取り込み、最後に1回だけ、開いている画面へ更新を知らせる。 */
  importCategories: (
    baseUrl: string,
    token: string,
    payload: { categories: PayloadCategory[] },
    onProgress?: (p: Progress) => void
  ): Promise<{ ok: true; updatedCategories: string[]; notified: boolean }> =>
    guard(async () => {
      const client = clientOf(baseUrl, token);
      const ports = createRemotePorts(client);
      const byName = new Map(payload.categories.map((c) => [c.name, c] as const));
      const unknown = [...byName.keys()].filter((n) => !(CATEGORIES as readonly string[]).includes(n));
      if (unknown.length > 0) throw new Error(`知らない種類です: ${unknown.join(", ")}`);
      const updatedCategories: string[] = [];
      for (const category of CATEGORIES.filter((c) => byName.has(c))) {
        const item = byName.get(category)!;
        const files = item.csvFiles.map((f) => new File([f.content], f.name, { type: "text/csv" }));
        const media = Object.entries(item.media ?? {}).map(([key, entry]) => {
          if (entry.module !== "accounts") return new UploadedFile(key, entry);
          const bytes = sentPhotos.get(photoKey(entry.sha256));
          if (!bytes) throw new Error(`写真が送られていません: ${key}(先に putBlob してください)`);
          return new File([bytes as BlobPart], key, { type: entry.mimeType });
        });
        await importCategory(category as Category, files, {
          ports,
          currentUserId: ADMIN_ID,
          mode: "replace",
          media,
          progress: (message) => onProgress?.({ category, label: `${category}: ${message}`, done: 0, total: 0 }),
        });
        updatedCategories.push(category);
      }
      // 画面に知らせる種類(ジャックポットの名簿は members として扱う)
      const categories = [...new Set(updatedCategories.map((c) => (c === "jackpot-members" ? "members" : c)))];
      await client.rpc("sessionHub_notifyDataUpdated", { categories });
      return { ok: true, updatedCategories, notified: true };
    }),
};

(globalThis as { OctopusSheetUploader?: unknown }).OctopusSheetUploader = OctopusSheetUploader;
