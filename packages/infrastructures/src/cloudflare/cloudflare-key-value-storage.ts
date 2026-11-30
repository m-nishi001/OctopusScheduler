import { injectable } from "tsyringe";
import type {
  IKeyValueStorage,
  StoredItemContent,
  StoredItemMeta,
} from "../interfaces/key-value-storage";
import { currentEnv } from "./request-context";

const SCALAR_PREFIX = "__scalars__/";

/**
 * IKeyValueStorage の Cloudflare 実装(R2)。
 *
 * スカラー値(get/set)・内容付きの値(putText等)のどちらも同一バケットに
 * 保存する。スカラー値はキー衝突を避けるため専用の名前空間に置く。
 * R2は list({prefix})/head()/カスタムメタデータをネイティブに持つため、
 * listByPrefix/statが自然に対応する。
 */
@injectable()
export class CloudflareKeyValueStorage implements IKeyValueStorage {
  private bucket(): R2Bucket {
    return currentEnv().BUCKET;
  }

  async get(key: string): Promise<string | null> {
    const obj = await this.bucket().get(SCALAR_PREFIX + key);
    return obj ? await obj.text() : null;
  }

  async set(key: string, value: string): Promise<void> {
    await this.bucket().put(SCALAR_PREFIX + key, value);
  }

  async deleteScalar(key: string): Promise<void> {
    await this.bucket().delete(SCALAR_PREFIX + key);
  }

  async deleteScalars(keys: string[]): Promise<void> {
    await this.deleteKeys(keys.map((key) => SCALAR_PREFIX + key));
  }

  /** R2 の複数キー削除は1回1000件まで。 */
  private async deleteKeys(keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 1000) await this.bucket().delete(keys.slice(i, i + 1000));
  }

  async deleteMany(keys: string[]): Promise<void> {
    await this.deleteKeys(keys);
  }

  async deleteScalarsByPrefix(prefix: string): Promise<number> {
    let deleted = 0;
    let cursor: string | undefined;
    do {
      const page = await this.bucket().list({ prefix: SCALAR_PREFIX + prefix, cursor });
      if (page.objects.length > 0) {
        await this.bucket().delete(page.objects.map((obj) => obj.key));
        deleted += page.objects.length;
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return deleted;
  }

  private toMeta(key: string, obj: R2Object): StoredItemMeta {
    return {
      key,
      mimeType: obj.httpMetadata?.contentType ?? "application/octet-stream",
      size: obj.size,
      createdAt: obj.uploaded.toISOString(),
      updatedAt: obj.uploaded.toISOString(),
    };
  }

  async putText(key: string, content: string, mimeType: string): Promise<StoredItemMeta> {
    const obj = await this.bucket().put(key, content, { httpMetadata: { contentType: mimeType } });
    return this.toMeta(key, obj);
  }

  async putBinary(key: string, contentBase64: string, mimeType: string): Promise<StoredItemMeta> {
    const bytes = Buffer.from(contentBase64, "base64");
    const obj = await this.bucket().put(key, bytes, { httpMetadata: { contentType: mimeType } });
    return this.toMeta(key, obj);
  }

  async putBytes(key: string, bytes: Uint8Array, mimeType: string): Promise<StoredItemMeta> {
    const obj = await this.bucket().put(key, bytes, { httpMetadata: { contentType: mimeType } });
    return this.toMeta(key, obj);
  }

  async getBytes(key: string): Promise<{ meta: StoredItemMeta; bytes: Uint8Array } | null> {
    const obj = await this.bucket().get(key);
    if (!obj) return null;
    return { meta: this.toMeta(key, obj), bytes: new Uint8Array(await obj.arrayBuffer()) };
  }

  async getContent(key: string): Promise<StoredItemContent | null> {
    const obj = await this.bucket().get(key);
    if (!obj) return null;
    const buf = Buffer.from(await obj.arrayBuffer());
    return { meta: this.toMeta(key, obj), contentBase64: buf.toString("base64") };
  }

  async getContentAsText(key: string): Promise<string | null> {
    const obj = await this.bucket().get(key);
    return obj ? await obj.text() : null;
  }

  async stat(key: string): Promise<StoredItemMeta | null> {
    const obj = await this.bucket().head(key);
    return obj ? this.toMeta(key, obj) : null;
  }

  /** R2 の一覧は1回で全部返るとは限らない(最大1000件)ので、続きがある間は読み進める。 */
  async listByPrefix(prefix: string): Promise<StoredItemMeta[]> {
    const items: StoredItemMeta[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.bucket().list({ prefix, cursor });
      items.push(...page.objects.map((obj) => this.toMeta(obj.key, obj)));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return items;
  }

  async delete(key: string): Promise<StoredItemMeta | null> {
    const meta = await this.stat(key);
    if (!meta) return null;
    await this.bucket().delete(key);
    return meta;
  }
}
