import { createHash } from "node:crypto";

// 実 workerd(wrangler dev --local)に対する session-hub の疎通確認。scripts/e2e-local.js から実行する。
const BASE = process.env.BASE ?? "http://127.0.0.1:8821";
const ADMIN_TOKEN = process.env.E2E_ADMIN_TOKEN ?? "e2e-admin-session-token-0001";

async function rpc(name, args, token) {
  const body = { name, args: token ? { __octopusAuth: token, args } : args };
  const res = await fetch(`${BASE}/rpc`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json();
  if (json.status !== "success") throw new Error(`${name}: ${json.message}`);
  return json.data;
}

function connect(sessionId, creds, sinceSeq = 0, stateVersion = 0) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${BASE.replace("http", "ws")}/ws/${sessionId}`);
    const messages = [];
    ws.onopen = () => ws.send(JSON.stringify({ t: "auth", sessionId, ...creds, sinceSeq, stateVersion }));
    ws.onmessage = (ev) => {
      if (ev.data === "pong") return messages.push("pong");
      messages.push(JSON.parse(ev.data));
      if (messages.length === 1) resolve({ ws, messages });
    };
    ws.onerror = (e) => reject(new Error("ws error " + (e.message ?? "")));
    ws.onclose = (ev) => messages.push({ closed: ev.code });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, extra = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} ${extra}`);
};

// 参加者はログイン済みのメンバー(受付QRのキーでログインしてトークンを得る)。名前を選ぶだけの匿名の入室はない。
const participants = [];
async function participant(id, name) {
  await rpc("accounts_addMember", { id, name }, ADMIN_TOKEN);
  const key = (await rpc("accounts_issueLoginKeys", { ids: [id] }, ADMIN_TOKEN)).keys[id];
  const { token } = await rpc("accounts_loginWithKey", { id, key });
  participants.push(id);
  return token;
}
const joinAs = (token) => rpc("sessionHub_joinPortal", {}, token);

const meta = await rpc("sessionHub_createSession", { name: "E2E会場" }, ADMIN_TOKEN);
check("セッション作成(管理者)", !!meta.id, meta.id);

const host = await rpc("sessionHub_joinOperator", { sessionId: meta.id, role: "host", label: "PC", deviceId: "e2e-host-device-0001" }, ADMIN_TOKEN);
const admin = await rpc("sessionHub_joinOperator", { sessionId: meta.id, role: "admin", label: "Phone", deviceId: "e2e-admin-device-0001" }, ADMIN_TOKEN);
await rpc("sessionHub_setPortalSession", { sessionId: meta.id, published: true }, ADMIN_TOKEN);
const taroToken = await participant("smoke-taro", "太郎");
const client = await joinAs(taroToken);
check("入室(host/admin/client)", host.role === "host" && admin.role === "admin" && client.role === "client");

try {
  await rpc("sessionHub_joinOperator", { sessionId: meta.id, role: "admin", label: "x" });
  check("未ログインの運営者入室は拒否", false);
} catch (e) {
  check("未ログインの運営者入室は拒否", /Unauthorized/.test(e.message), e.message);
}

const creds = (j) => ({ deviceId: j.deviceId, token: j.token });
const wsHost = await connect(meta.id, creds(host));
const wsAdmin = await connect(meta.id, creds(admin));
const wsClient = await connect(meta.id, creds(client));
check("WebSocket 認証と初回 update", [wsHost, wsAdmin, wsClient].every((c) => c.messages[0]?.t === "update"));

const bad = await connect(meta.id, { deviceId: client.deviceId, token: "wrong" }).catch(() => null);
await sleep(300);
check("不正トークンは error + 4401", bad?.messages.some((m) => m.t === "error") && bad.messages.some((m) => m.closed === 4401), JSON.stringify(bad?.messages?.slice(-2)));

await rpc("sessionHub_publishState", { sessionId: meta.id, ...creds(host), data: { session: { path: "/lobby" } }, clientInput: [{ key: "jackpot.stopRoulette" }] });
await sleep(300);
const clientUpdates = wsClient.messages.filter((m) => m.t === "update");
check("状態公開が参加者へ push される", clientUpdates.at(-1)?.result.state?.data?.session?.path === "/lobby");

// 参加者が WebSocket で入力を送る
wsClient.ws.send(JSON.stringify({ t: "issue", requestId: "e2e-req-1", game: "jackpot", type: "stopRoulette" }));
await sleep(400);
check("参加者の入力(WS)が受理される", wsClient.messages.some((m) => m.t === "issued" && m.seq === 1));
check("ホストにコマンドが push される", wsHost.messages.some((m) => m.t === "update" && m.result.commands.some((c) => c.type === "stopRoulette" && c.issuerRole === "client")));

wsClient.ws.send(JSON.stringify({ t: "issue", requestId: "e2e-req-2", game: "jackpot", type: "forbiddenThing" }));
await sleep(300);
check("許可外の入力は rejected", wsClient.messages.some((m) => m.t === "rejected" && m.code === "FORBIDDEN"));

// ホストの ack → 在席に反映
wsHost.ws.send(JSON.stringify({ t: "ack", seq: 1 }));
await sleep(2600);
const lastAdmin = wsAdmin.messages.filter((m) => m.t === "update").at(-1);
check("ack が管理端末の在席に反映(alarm 経由)", lastAdmin?.result.presence.host?.ackSeq === 1, JSON.stringify(lastAdmin?.result.presence.host));
check("参加者数が反映", lastAdmin?.result.presence.clientCount === 1);

// ping/pong(auto-response)
wsClient.ws.send("ping");
await sleep(300);
check("ping に auto-response で pong", wsClient.messages.includes("pong"));

// 回答ラウンド: ホストが開始 → 参加者が WebSocket で回答 → 回答数が alarm で運営端末へ → 締切 → 一覧
const options = [1, 2, 3].map((no) => ({ no, text: `選択肢${no}` }));
const round = await rpc("sessionHub_openRound", { sessionId: meta.id, ...creds(host), key: "q1:live", options, durationMs: 30000 });
check("ホストが回答ラウンドを開始(締切はサーバ時刻)", round.deadlineMs - round.serverNowMs === 30000);
wsClient.ws.send(JSON.stringify({ t: "answer", requestId: "ans-1", key: "q1:live", no: 2 }));
wsClient.ws.send(JSON.stringify({ t: "answer", requestId: "ans-2", key: "q1:live", no: 3 }));
wsClient.ws.send(JSON.stringify({ t: "answer", requestId: "ans-3", key: "q1:live", no: 3 }));
await sleep(500);
check("参加者の回答(WS)が受理され、受付中は選び直せる(同じ選択の再送は duplicate)",
  wsClient.messages.some((m) => m.t === "answered" && m.requestId === "ans-1" && m.no === 2 && m.duplicate === false) &&
  wsClient.messages.some((m) => m.t === "answered" && m.requestId === "ans-2" && m.no === 3 && m.duplicate === false) &&
  wsClient.messages.some((m) => m.t === "answered" && m.requestId === "ans-3" && m.no === 3 && m.duplicate === true));
wsClient.ws.send(JSON.stringify({ t: "answer", requestId: "ans-bad", key: "q1:live", no: 9 }));
await sleep(300);
check("存在しない選択肢は rejected", wsClient.messages.some((m) => m.t === "rejected" && m.requestId === "ans-bad" && m.code === "INVALID_ARGUMENT"));
await sleep(2600);
const adminRound = wsAdmin.messages.filter((m) => m.t === "update").at(-1)?.result.round;
check("回答数と更新番号(選び直し分も)が運営端末へまとめて届く(alarm)", adminRound?.answerCount === 1 && adminRound?.answerRev === 2 && adminRound?.open === true, JSON.stringify(adminRound));
const clientRound = wsClient.messages.filter((m) => m.t === "update").at(-1)?.result.round;
check("参加者には回答数を渡さない", clientRound === null);
try {
  await rpc("sessionHub_getAnswers", { sessionId: meta.id, ...creds(client), key: "q1:live" });
  check("参加者は回答一覧を取得できない", false);
} catch (e) {
  check("参加者は回答一覧を取得できない", /FORBIDDEN/.test(e.message), e.message);
}
const closed = await rpc("sessionHub_closeRound", { sessionId: meta.id, ...creds(admin), key: "q1:live" });
check("管理端末が締め切れる", closed.open === false && closed.answerCount === 1);
wsClient.ws.send(JSON.stringify({ t: "answer", requestId: "ans-after", key: "q1:live", no: 1 }));
await sleep(300);
check("締切後は選び直せず、回答済みの端末には採用済みの回答を返す(画面表示を揃える)",
  wsClient.messages.some((m) => m.t === "answered" && m.requestId === "ans-after" && m.no === 3 && m.duplicate === true));
const late = await joinAs(await participant("smoke-late", "遅刻"));
const wsLate = await connect(meta.id, creds(late));
wsLate.ws.send(JSON.stringify({ t: "answer", requestId: "ans-late", key: "q1:live", no: 1 }));
await sleep(300);
check("締切後に初めて回答する端末は ROUND_CLOSED", wsLate.messages.some((m) => m.t === "rejected" && m.requestId === "ans-late" && m.code === "ROUND_CLOSED"));
wsLate.ws.close();
const answers = await rpc("sessionHub_getAnswers", { sessionId: meta.id, ...creds(host), key: "q1:live" });
check("ホストが回答一覧を取得(永続化済み)", answers.answers.length === 1 && answers.answers[0].no === 3 && answers.answers[0].label === "太郎", JSON.stringify(answers.answers));

// 再接続: 古い接続は置き換えられる
const wsClient2 = await connect(meta.id, creds(client), 0, 0);
await sleep(300);
check("同じ端末の再接続で古い接続は 4409 になる", wsClient.messages.some((m) => m.closed === 4409));
check("再接続で状態を取り直す", wsClient2.messages[0]?.result?.state?.data?.session?.path === "/lobby");

// 結果の保存(R2)と、参加者向けの取得
const quizResult = { roundKey: "q1:live", quizId: "q1", title: "第1問", correctNo: 2, closedAtMs: Date.now(), answeredCount: 1, correct: [{ memberId: "smoke-taro", name: "太郎", sec: 1.5 }], wrongMemberIds: [] };
const put1 = await rpc("sessionHub_putQuizResult", { sessionId: meta.id, result: quizResult }, ADMIN_TOKEN);
const put2 = await rpc("sessionHub_putQuizResult", { sessionId: meta.id, result: quizResult }, ADMIN_TOKEN);
check("結果を保存でき、同じ内容の再送では rev が進まない", put1.rev === 1 && put2.rev === 1, JSON.stringify([put1, put2]));
const jackpotDraw = { drawId: "d1", memberId: "smoke-taro", memberName: "太郎", prizeId: "p1", prizeName: "1等", isKakuhen: false, atMs: Date.now() };
const commit1 = await rpc("sessionHub_commitJackpotDraw", { sessionId: meta.id, draw: jackpotDraw }, ADMIN_TOKEN);
check("確定しただけでは rev が進まない", commit1.rev === 1, JSON.stringify(commit1));
check("確定しただけの抽選は参加者に見えない", (await rpc("sessionHub_getResults", { sessionId: meta.id }, taroToken)).jackpot.draws.length === 0);
await rpc("sessionHub_revealJackpotDraw", { sessionId: meta.id, drawId: "d1" }, ADMIN_TOKEN);
const view = await rpc("sessionHub_getResults", { sessionId: meta.id }, taroToken);
check("参加者は自分向けの結果を読める", view.rev === 2 && view.quiz.rounds[0].me.rank === 1 && view.jackpot.myWins === 1 && !JSON.stringify(view).includes('"memberId"'), JSON.stringify(view).slice(0, 200));
try {
  await rpc("sessionHub_putQuizResult", { sessionId: meta.id, result: quizResult }, taroToken);
  check("参加者は結果を書けない", false);
} catch (e) {
  check("参加者は結果を書けない", /Unauthorized|Forbidden|権限/i.test(e.message), e.message);
}
try {
  await rpc("sessionHub_getResults", { sessionId: meta.id });
  check("未ログインは結果を読めない", false);
} catch (e) {
  check("未ログインは結果を読めない", /Unauthorized/.test(e.message), e.message);
}
await rpc("sessionHub_resetJackpot", { sessionId: meta.id }, ADMIN_TOKEN);
check("抽選をリセットすると取得結果から消える", (await rpc("sessionHub_getResults", { sessionId: meta.id }, taroToken)).jackpot.draws.length === 0);

// セッション一覧 / 終了
const list = await rpc("sessionHub_listSessions", undefined, ADMIN_TOKEN);
check("一覧に載る", list.some((s) => s.id === meta.id));
await rpc("sessionHub_closeSession", { sessionId: meta.id }, ADMIN_TOKEN);
await sleep(500);
check("終了が全端末へ通知され 4410 で切断", wsHost.messages.some((m) => m.closed === 4410) && wsClient2.messages.some((m) => m.t === "update" && m.result.session.status === "closed"));
try {
  await joinAs(taroToken);
  check("終了後の参加は拒否", false);
} catch (e) {
  check("終了後の参加は拒否", /SESSION_NOT_FOUND/.test(e.message), e.message);
}

// 名前を選ぶだけの匿名の入室は存在しない
try {
  await rpc("sessionHub_joinClient", { sessionId: meta.id });
  check("匿名の参加(joinClient)は呼べない", false);
} catch (e) {
  check("匿名の参加(joinClient)は呼べない", /joinClient|not found|Unknown|unknown/i.test(e.message), e.message);
}

// ポーリング(フォールバック)RPC
const meta2 = await rpc("sessionHub_createSession", { name: "poll" }, ADMIN_TOKEN);
await rpc("sessionHub_setPortalSession", { sessionId: meta2.id, published: true }, ADMIN_TOKEN);
const c2 = await joinAs(await participant("smoke-c2", "花子"));
const polled = await rpc("sessionHub_poll", { sessionId: meta2.id, deviceId: c2.deviceId, token: c2.token, sinceSeq: 0, stateVersion: 0 });
check("poll RPC(フォールバック)も DO 経由で動く", polled.session.id === meta2.id && polled.presence.clientCount === 1);

// クイズの一覧とハッシュ参照のファイル(保存 → 確認 → 取得。一覧から外れたファイルは、一覧を書くときに消える)
// ファイルはバイナリで送受信する(`/blobs/<module>/<hash>`)。サーバーが中身とハッシュの一致を確かめるので、ハッシュは本物を使う。
const hashOf = (text) => createHash("sha256").update(text).digest("hex").slice(0, 32);
const blobHashA = hashOf("v1");
const blobHashB = hashOf("v2");
const putBlob = (module, hash, text, token = ADMIN_TOKEN) =>
  fetch(`${BASE}/blobs/${module}/${hash}`, {
    method: "PUT",
    headers: { "Content-Type": "image/png", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: Buffer.from(text),
  });
const getBlob = (module, hash, token = ADMIN_TOKEN) =>
  fetch(`${BASE}/blobs/${module}/${hash}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
const quizData = (...hashes) => ({
  quizzes: [{ id: "smoke-q", title: "t", options: hashes.map((_, i) => ({ no: i + 1, image: `p${i}.png` })), bgm: null }],
  media: Object.fromEntries(hashes.map((hash, i) => [`p${i}.png`, { hash, mime: "image/png", size: 2 }])),
});
const quizVersion = async () => JSON.parse((await rpc("quizGame_getRecord", {}, ADMIN_TOKEN)).json ?? '{"version":0}').version;
const saveQuiz = async (data, baseVersion) =>
  rpc("quizGame_saveRecord", { baseVersion: baseVersion ?? (await quizVersion()), json: JSON.stringify(data) }, ADMIN_TOKEN);
check("ファイルを管理者のトークン無しで上げることはできない", (await putBlob("quiz-game", blobHashA, "v1", null)).status === 401);
check("中身と違うハッシュのファイルは断られる", (await putBlob("quiz-game", blobHashB, "v1")).status === 400);
check("ファイルをバイナリで上げられる", (await putBlob("quiz-game", blobHashA, "v1")).status === 204);
check("ファイルをバイナリで上げられる(2つ目)", (await putBlob("quiz-game", blobHashB, "v2")).status === 204);
const blobNow = await getBlob("quiz-game", blobHashA);
check("ハッシュのファイルは保存した内容がそのまま取れる(バイナリ)", (await blobNow.text()) === "v1" && blobNow.headers.get("content-type") === "image/png");
check("ファイルの取得には長期キャッシュと ETag が付く", blobNow.headers.get("cache-control") === "private, max-age=31536000, immutable" && blobNow.headers.get("etag") === `"${blobHashA}"`);
check("ファイルの取得にも管理者のトークンが要る", (await getBlob("quiz-game", blobHashA, null)).status === 401);
const saved = await saveQuiz(quizData(blobHashA, blobHashB));
const staleVersion = saved.version - 1;
const conflict = await saveQuiz(quizData(), staleVersion);
check("古い版を元にした保存は断られ、現在のレコードが返る(何も消えない)", conflict.result === "conflict" && JSON.parse(conflict.json).version === saved.version, JSON.stringify(conflict));
await saveQuiz(quizData(blobHashB));
const blobExists = await rpc("quizGame_existsBlobs", { hashes: [blobHashA, blobHashB] }, ADMIN_TOKEN);
check("一覧から外れたファイルだけが、一覧を書くときに消える", JSON.stringify(blobExists.existing) === JSON.stringify([blobHashB]), JSON.stringify(blobExists));
const missing = await saveQuiz(quizData(blobHashA));
check("参照先のファイルが無い一覧は保存できない", missing.result === "missing-blobs" && missing.hashes[0] === blobHashA, JSON.stringify(missing));
await saveQuiz(quizData());
const blobGone = await rpc("quizGame_existsBlobs", { hashes: [blobHashB] }, ADMIN_TOKEN);
check("一覧を空にすると、ファイルも残らない", blobGone.existing.length === 0, JSON.stringify(blobGone));

// ジャックポットの景品と画面設定のレコード(素材は名前で参照。景品と画面設定が共有する素材は、片方が外れても残る)
const jackpotData = ({ prizeImage, screenBgm }) => ({
  schemaVersion: 2,
  prizes: prizeImage ? [{ id: "smoke-p", name: "p", order: 1, image: "prize.png" }] : [],
  screens: screenBgm ? [{ screenName: "demo", settingName: "demo-screen-settings", settingValue: JSON.stringify({ enabled: true, rounds: 1, bgm: "bgm.mp3" }) }] : [],
  media: {
    ...(prizeImage ? { "prize.png": { hash: blobHashA, mime: "image/png", size: 2 } } : {}),
    ...(screenBgm ? { "bgm.mp3": { hash: blobHashB, mime: "audio/mpeg", size: 2 } } : {}),
  },
});
const versionOf = async (getName) => JSON.parse((await rpc(getName, {}, ADMIN_TOKEN)).json ?? '{"version":0}').version;
const saveJackpot = async (content) =>
  rpc("jackpotGame_saveRecord", { baseVersion: await versionOf("jackpotGame_getRecord"), json: JSON.stringify(jackpotData(content)) }, ADMIN_TOKEN);
await putBlob("jackpot-game", blobHashA, "v1");
await putBlob("jackpot-game", blobHashB, "v2");
await saveJackpot({ prizeImage: true, screenBgm: true });
await saveJackpot({ prizeImage: false, screenBgm: true });
const jackpotBlobs = await rpc("jackpotGame_existsBlobs", { hashes: [blobHashA, blobHashB] }, ADMIN_TOKEN);
check("ジャックポット: 景品が外れた素材だけが消え、画面設定が使う素材は残る", JSON.stringify(jackpotBlobs.existing) === JSON.stringify([blobHashB]), JSON.stringify(jackpotBlobs));
const jackpotMissing = await saveJackpot({ prizeImage: true, screenBgm: true });
check("ジャックポット: 参照先のファイルが無いレコードは保存できない", jackpotMissing.result === "missing-blobs" && jackpotMissing.hashes[0] === blobHashA, JSON.stringify(jackpotMissing));
const staleJackpot = await rpc("jackpotGame_saveRecord", { baseVersion: 0, json: JSON.stringify(jackpotData({})) }, ADMIN_TOKEN);
check("ジャックポット: 古い版を元にした保存は断られる(何も消えない)", staleJackpot.result === "conflict" && (await rpc("jackpotGame_existsBlobs", { hashes: [blobHashB] }, ADMIN_TOKEN)).existing.length === 1, JSON.stringify(staleJackpot));
await saveJackpot({ prizeImage: false, screenBgm: false });
const jackpotGone = await rpc("jackpotGame_existsBlobs", { hashes: [blobHashA, blobHashB] }, ADMIN_TOKEN);
check("ジャックポット: レコードが何も参照しなくなると、ファイルも残らない", jackpotGone.existing.length === 0, JSON.stringify(jackpotGone));

// メンバーの当選しやすさ・抽選対象(版付き。ファイル名はサーバーが固定し、任意の名前で書き込む RPC は無い)
const extrasVersion = await versionOf("jackpotGame_getMemberExtras");
const extrasJson = JSON.stringify({ schemaVersion: 1, extras: [{ memberId: "smoke-taro", weight: 7 }] });
const extrasSaved = await rpc("jackpotGame_saveMemberExtras", { baseVersion: extrasVersion, json: extrasJson }, ADMIN_TOKEN);
const extrasStale = await rpc("jackpotGame_saveMemberExtras", { baseVersion: extrasVersion, json: JSON.stringify({ schemaVersion: 1, extras: [] }) }, ADMIN_TOKEN);
check("当選しやすさ: 版を添えて保存でき、古い版の保存は断られる", extrasSaved.result === "saved" && extrasStale.result === "conflict" && extrasStale.json.includes("smoke-taro"), JSON.stringify([extrasSaved, extrasStale]));
try {
  await rpc("jackpotGame_addJson", { fileName: "jackpot-config.json", json: "{}" }, ADMIN_TOKEN);
  check("任意の名前の JSON を書き込む RPC は無い", false);
} catch (e) {
  check("任意の名前の JSON を書き込む RPC は無い", /Unknown|unknown|not found/i.test(e.message), e.message);
}
await rpc("jackpotGame_saveMemberExtras", { baseVersion: extrasSaved.version, json: JSON.stringify({ schemaVersion: 1, extras: [] }) }, ADMIN_TOKEN);

// 名簿の容量の使用状況(Cloudflare は上限なし)
const rosterUsage = await rpc("accounts_getRosterUsage", {}, ADMIN_TOKEN);
check("名簿の使用状況が取れる(Cloudflare は上限なし)", rosterUsage.members >= 1 && rosterUsage.usedBytes > 0 && rosterUsage.maxBytes === null, JSON.stringify(rosterUsage));

// 存在しないセッションへの WS
const ghost = await new Promise((resolve) => {
  const ws = new WebSocket(`${BASE.replace("http", "ws")}/ws/no-such-session`);
  ws.onopen = () => resolve("opened");
  ws.onerror = () => resolve("rejected");
  ws.onclose = () => resolve("rejected");
});
check("存在しないセッションへの WebSocket は拒否される(404)", ghost === "rejected", ghost);

for (const c of [wsHost, wsAdmin, wsClient2]) c.ws.close();
await rpc("sessionHub_closeSession", { sessionId: meta2.id }, ADMIN_TOKEN).catch(() => undefined);
for (const id of participants) await rpc("accounts_deleteMember", { id }, ADMIN_TOKEN).catch(() => undefined);
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
