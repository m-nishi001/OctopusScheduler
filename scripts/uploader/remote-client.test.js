// Worker の API クライアント: やり直しの規則を、台本どおりに応答するモック HTTP サーバーと偽の時計で確かめる(実時間は待たない)。
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { loadUploader } from "./testing/load.js";

let lib;
before(async () => {
  lib = await loadUploader(["./remote-client", "./app-url"]);
});

const ok = (data) => ({ body: JSON.stringify({ status: "success", data }) });
const error = (message, extra = {}) => ({ body: JSON.stringify({ status: "error", message, ...extra }) });
const limited = (retryAfter) => ({ status: 429, headers: retryAfter === undefined ? {} : { "Retry-After": retryAfter } });

/** `respond(req, n)` が n 回目の要求への応答を決める。 */
async function setup(t, respond) {
  const requests = [];
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", async () => {
      requests.push(`${req.method} ${req.url}`);
      const r = await respond(req, requests.length);
      if (r === "drop") return req.socket.destroy();
      res.writeHead(r.status ?? 200, r.headers);
      res.end(r.body ?? "");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  let clock = 0;
  const sleeps = [];
  const logs = [];
  const client = lib.createRemoteClient({
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    log: (m) => logs.push(m),
  });
  return { client, requests, sleeps, logs };
}

test("429: Retry-After を最優先し、読めなければ 60 秒、長くても 120 秒", async (t) => {
  const script = [limited("5"), limited(), limited("soon"), limited("999"), ok(1)];
  const { client, sleeps, logs } = await setup(t, (_req, n) => script[n - 1]);
  assert.equal(await client.rpc("x"), 1);
  assert.deepEqual(sleeps, [5000, 60000, 60000, 120000]);
  assert.equal(logs[0], "アクセスが集中したため、5 秒待ってから続けます（1/5 回目）");
});

test("429: やり直しは5回まで。使い切ったら普通の Error で、案内の文にする", async (t) => {
  const { client, requests, sleeps } = await setup(t, () => limited("60"));
  await assert.rejects(client.rpc("x"), (e) => e.constructor === Error && e.message === lib.RATE_LIMIT_EXHAUSTED_MESSAGE);
  assert.equal(requests.length, 6);
  assert.equal(sleeps.length, 5);
});

test("429: 待っている間は、ほかの要求も始めない", async (t) => {
  const order = [];
  let clock = 0;
  let release;
  const client = lib.createRemoteClient({
    baseUrl: "http://127.0.0.1:1",
    now: () => clock,
    sleep: (ms) =>
      new Promise((resolve) => {
        order.push(`sleep ${ms}`);
        const previous = release;
        release = () => {
          previous?.();
          clock = Math.max(clock, ms);
          resolve();
        };
      }),
    fetch: async (_url, init) => {
      const { name } = JSON.parse(init.body);
      order.push(name);
      const first = order.filter((o) => o === "a").length === 1 && name === "a";
      return first ? new Response("", { status: 429, headers: { "Retry-After": "30" } }) : new Response(ok(name).body);
    },
  });
  const a = client.rpc("a");
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  const b = client.rpc("b");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ["a", "sleep 30000", "sleep 30000"], "b はまだ送らない");
  release();
  assert.deepEqual(await Promise.all([a, b]), ["a", "b"]);
});

test("5xx と通信の失敗は 1 秒・2 秒あけて2回まで。retryable:false と 4xx はやり直さない", async (t) => {
  let script = [{ status: 503 }, "drop", ok("done")];
  let at = 0;
  const { client, requests, sleeps } = await setup(t, () => script[at++] ?? { status: 500 });
  assert.equal(await client.rpc("x"), "done");
  assert.deepEqual(sleeps, [1000, 2000]);

  await assert.rejects(client.rpc("always500"), /HTTP 500/);
  assert.equal(requests.length, 6);

  for (const reply of [error("だめです", { retryable: false }), { status: 400, body: "{}" }, { status: 404, body: "{}" }]) {
    script = [reply];
    at = 0;
    const count = requests.length;
    await assert.rejects(client.rpc("x"));
    assert.equal(requests.length, count + 1);
  }
});

test("Unauthorized と 401 は認証エラーで、やり直さない", async (t) => {
  const { client, requests } = await setup(t, (req) => (req.url === "/rpc" ? error("Unauthorized", { retryable: false }) : { status: 401 }));
  assert.equal(client.authFailed, false);
  await assert.rejects(client.rpc("x"), lib.AuthError);
  await assert.rejects(client.putBlob("quiz-game", "a".repeat(32), new Blob(["x"])), lib.AuthError);
  assert.equal(requests.length, 2);
  assert.equal(client.authFailed, true);
});

test("ログイン: 失敗の種類を分けて1回で投げる。429 は認証の失敗ではないので待つ", async (t) => {
  const script = [limited("1"), error("Invalid id or password", { retryable: false }), error("Too many failed attempts. Please try again later.", { retryable: false })];
  const { client, requests } = await setup(t, (_req, n) => script[n - 1]);
  await assert.rejects(client.login("a", "b"), lib.InvalidCredentialsError);
  await assert.rejects(client.login("a", "b"), lib.LoginLockedError);
  assert.equal(requests.length, 3);
});

test("PUT /blobs の同時の数は 4 まで", async (t) => {
  let active = 0;
  let peak = 0;
  const { client, requests } = await setup(t, async () => {
    peak = Math.max(peak, ++active);
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    active--;
    return { status: 204 };
  });
  await Promise.all(Array.from({ length: 12 }, (_, i) => client.putBlob("quiz-game", String(i).padStart(32, "0"), new Blob(["x"]))));
  assert.equal(requests.length, 12);
  assert.ok(peak <= 4, `peak ${peak}`);
});

test("疎通の確認: リダイレクトは追わず、接続できないことを案内する", async (t) => {
  const { client, requests } = await setup(t, () => ({ status: 302, headers: { Location: "/elsewhere" } }));
  await assert.rejects(client.checkReachable(), /アプリ URL に接続できません/);
  assert.deepEqual(requests, ["GET /"]);
});

test("ログアウト: ログインしていなければ送らない。送るのは1回で、通信が切れても例外にしない", async (t) => {
  const script = [ok({ token: "t", member: { id: "a" } }), "drop"];
  const { client, requests, sleeps } = await setup(t, (_req, n) => script[n - 1] ?? ok(null));
  await client.logout();
  assert.equal(requests.length, 0);
  await client.login("a", "b");
  await client.logout();
  await client.logout();
  assert.equal(requests.length, 2);
  assert.deepEqual(sleeps, []);
  assert.equal(client.authFailed, false);
});

test("アプリの URL は https と、ローカルの http だけ", () => {
  const { normalizeAppUrl } = lib;
  assert.equal(normalizeAppUrl(" https://app.example.com/ "), "https://app.example.com");
  assert.equal(normalizeAppUrl("http://localhost:8787"), "http://localhost:8787");
  assert.equal(normalizeAppUrl("http://127.0.0.1:8787/#/login"), "http://127.0.0.1:8787");
  for (const bad of [
    "http://app.example.com",
    "http://localhost.example.com",
    "http://127.1",
    "http://[::1]:8787",
    "https://user@app.example.com",
    "http://localhost@app.example.com",
    "http://app.example.com\\@localhost",
    "https://@app.example.com",
    "ftp://app.example.com",
    "app.example.com",
    "",
  ]) {
    assert.throws(() => normalizeAppUrl(bad), bad);
  }
});
