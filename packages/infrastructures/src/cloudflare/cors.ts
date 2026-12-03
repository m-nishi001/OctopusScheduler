/**
 * CORS。Google Apps Script(HtmlService のサンドボックス)から Worker を直接呼ぶための許可。
 * 許可するのは `https://<id>-script.googleusercontent.com` だけ(ワイルドカードなし)。
 * Cookie は使わない(`/rpc` は __octopusAuth をボディ、`/blobs/*` は Authorization: Bearer)ので、
 * Allow-Credentials は付けない。
 */
import type { CloudflareEnv } from "./env";

const GAS_SANDBOX_ORIGIN = /^https:\/\/[a-z0-9-]+-script\.googleusercontent\.com$/;

type CorsEnv = Pick<CloudflareEnv, "OCTOPUS_DEV_CORS_ORIGIN">;

/** 許可するオリジンならその文字列、そうでなければ null。 */
export function allowedOrigin(request: Request, env: CorsEnv): string | null {
  const origin = request.headers.get("Origin");
  if (!origin) return null;
  if (GAS_SANDBOX_ORIGIN.test(origin)) return origin;
  if (env.OCTOPUS_DEV_CORS_ORIGIN && origin === env.OCTOPUS_DEV_CORS_ORIGIN) return origin;
  return null;
}

/** 許可オリジンからの OPTIONS プリフライトなら 204 を返す(レート制限の前に使う)。それ以外は null。 */
export function corsPreflight(request: Request, env: CorsEnv): Response | null {
  if (request.method !== "OPTIONS") return null;
  const origin = allowedOrigin(request, env);
  if (!origin) return null;
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    },
  });
}

/** 許可オリジンへの応答にだけ CORS ヘッダを足す(ヘッダが変更不可な Response は複製する)。 */
export function withCors(request: Request, response: Response, env: CorsEnv): Response {
  const origin = allowedOrigin(request, env);
  if (!origin) return response;
  const out = new Response(response.body, response);
  out.headers.set("Access-Control-Allow-Origin", origin);
  out.headers.append("Vary", "Origin");
  return out;
}
