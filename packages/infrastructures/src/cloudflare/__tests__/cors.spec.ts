import { describe, expect, it } from "vitest";
import { corsPreflight, withCors } from "../cors";
import type { CloudflareEnv } from "../env";

const GAS = "https://n-abc123-0lu-script.googleusercontent.com";
const EVIL = "https://evil.example.com";
const env = {} as unknown as CloudflareEnv;

function req(method: string, path: string, origin?: string): Request {
  return new Request(`https://app.example.com${path}`, { method, headers: origin ? { Origin: origin } : {} });
}

describe("corsPreflight", () => {
  it("許可オリジンの OPTIONS は 204 と許可ヘッダ", () => {
    const res = corsPreflight(req("OPTIONS", "/rpc", GAS), env)!;
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(GAS);
    expect(res.headers.get("Access-Control-Allow-Methods")).toBe("GET, POST, PUT, OPTIONS");
    expect(res.headers.get("Access-Control-Allow-Headers")).toBe("Content-Type, Authorization");
    expect(res.headers.get("Access-Control-Max-Age")).toBe("86400");
    expect(res.headers.get("Vary")).toBe("Origin");
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBeNull();
  });

  it("許可しないオリジン・Origin なし・OPTIONS 以外は null", () => {
    expect(corsPreflight(req("OPTIONS", "/rpc", EVIL), env)).toBeNull();
    expect(corsPreflight(req("OPTIONS", "/rpc"), env)).toBeNull();
    expect(corsPreflight(req("POST", "/rpc", GAS), env)).toBeNull();
    expect(corsPreflight(req("OPTIONS", "/rpc", "https://x-script.googleusercontent.com.evil.example.com"), env)).toBeNull();
    expect(corsPreflight(req("OPTIONS", "/rpc", "http://n-abc-script.googleusercontent.com"), env)).toBeNull();
  });
});

describe("withCors", () => {
  it.each([
    ["POST /rpc", req("POST", "/rpc", GAS), new Response("{}", { status: 200 })],
    ["PUT /blobs", req("PUT", "/blobs/quiz/abc", GAS), new Response(null, { status: 204 })],
    ["401", req("POST", "/rpc", GAS), new Response("no", { status: 401 })],
    ["429", req("POST", "/rpc", GAS), new Response("slow", { status: 429 })],
  ])("許可オリジン: %s に付く", async (_n, request, response) => {
    const out = withCors(request, response, env);
    expect(out.status).toBe(response.status);
    expect(out.headers.get("Access-Control-Allow-Origin")).toBe(GAS);
    expect(out.headers.get("Vary")).toContain("Origin");
  });

  it("変更不可なヘッダの Response(Response.redirect)でも付く", () => {
    const out = withCors(req("GET", "/", GAS), Response.redirect("https://app.example.com/x", 302), env);
    expect(out.headers.get("Access-Control-Allow-Origin")).toBe(GAS);
  });

  it("許可しないオリジン・Origin なしには付かない", () => {
    for (const r of [req("POST", "/rpc", EVIL), req("POST", "/rpc")]) {
      const out = withCors(r, new Response("{}", { status: 401 }), env);
      expect(out.headers.get("Access-Control-Allow-Origin")).toBeNull();
      expect(out.headers.get("Vary")).toBeNull();
    }
  });
});

describe("OCTOPUS_DEV_CORS_ORIGIN", () => {
  const dev = "http://localhost:5173";
  it("設定したときだけ、その完全一致のオリジンを許可する", () => {
    const withDev = { OCTOPUS_DEV_CORS_ORIGIN: dev } as unknown as CloudflareEnv;
    expect(corsPreflight(req("OPTIONS", "/rpc", dev), withDev)?.status).toBe(204);
    expect(corsPreflight(req("OPTIONS", "/rpc", "http://localhost:5174"), withDev)).toBeNull();
    expect(corsPreflight(req("OPTIONS", "/rpc", dev), env)).toBeNull();
    const out = withCors(req("POST", "/rpc", dev), new Response("{}"), withDev);
    expect(out.headers.get("Access-Control-Allow-Origin")).toBe(dev);
  });
});
