/// <reference types="@cloudflare/workers-types" />

/**
 * Cloudflare Worker のバインディング一覧。
 * `wrangler.toml` の `[[d1_databases]]`/`[[r2_buckets]]`/`[assets]` で定義する
 * バインディング名(DB/BUCKET/ASSETS)と一致させる。
 */
export interface CloudflareEnv {
  DB: D1Database;
  BUCKET: R2Bucket;
  ASSETS: Fetcher;
  /** session-hub のセッション1件ぶんの Durable Object。未設定の環境では R2 版にフォールバックする。 */
  SESSION_ROOM?: DurableObjectNamespace;
  /** パスワード総当たり対策の厳格なレート制限。未設定の環境では制限しない。 */
  LOGIN_LIMITER?: RateLimit;
  /** 公開エンドポイント全般のレート制限。未設定の環境では制限しない。 */
  PUBLIC_LIMITER?: RateLimit;
  /** ローカルの負荷テスト専用。R2 の1呼び出しに足す平均遅延(ミリ秒)。本番・staging では設定しない。 */
  SIM_R2_LATENCY_MS?: string;
  /** ローカルの負荷テスト専用。D1 の1呼び出しに足す平均遅延(ミリ秒)。本番・staging では設定しない。 */
  SIM_D1_LATENCY_MS?: string;
  /** 初回管理者のブートストラップ用パスワード(`wrangler secret put`)。管理者が1人でもログイン可能になれば無効。 */
  OCTOPUS_BOOTSTRAP_ADMIN_PASSWORD?: string;
  /** ローカル検証専用。CORS で追加許可するオリジン1件(完全一致)。本番・staging では設定しない。 */
  OCTOPUS_DEV_CORS_ORIGIN?: string;
}
