import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { container } from "tsyringe";
import { HostAgent, entryRoundKey, parseHubErrorCode, readPortalEvent } from "@octopus/session-hub";
import { createSessionDrawPool, registerEventHost } from "../../../../control/session/event-host";
import type { EventStorage } from "../../../../control/session/event-host";
import { makeDevice, registerHostAgent, setupSessionEnv, settle } from "./session-test-kit";
import type { FaultInjector } from "@octopus/session-hub/testing";
import { MemoryDeviceStore } from "@octopus/session-hub";
import type { SessionEnv } from "./session-test-kit";

let env: SessionEnv;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
  container.clearInstances();
  env = setupSessionEnv();
});
afterEach(() => vi.useRealTimers());

function memoryStorage(): EventStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get: (k) => data.get(k) ?? null,
    set: (k, v) => void data.set(k, v),
    remove: (k) => void data.delete(k),
  };
}

let idCounter = 0;
const options = (storage: EventStorage) => ({ storage, now: () => Date.now(), newId: () => `event-${++idCounter}` });

async function scene(storage = memoryStorage()) {
  const meta = await env.repo.create({ name: "受付会場" });
  const { agent } = registerHostAgent(env);
  registerEventHost(agent, options(storage));
  await agent.connection.joinOperator({ sessionId: meta.id, role: "host", label: "PC" });
  const admin = makeDevice(env.hub, { memberId: "admin2" });
  await admin.conn.joinOperator({ sessionId: meta.id, role: "admin", label: "A" });
  const published = async () => {
    const state = await env.hub.deps.repoFor(meta.id).getState();
    return readPortalEvent(state?.data);
  };
  return { meta, agent, admin, storage, published };
}

describe("registerEventHost", () => {
  it("event.start でイベントを公開し、event.end で取り下げる", async () => {
    const { admin, published } = await scene();
    expect(await published()).toBeNull();

    await admin.conn.issue("event", "start", { title: "ジャックポット抽選" });
    await settle(5000);
    expect(await published()).toEqual({ id: expect.any(String), title: "ジャックポット抽選", startedAtMs: 1_700_000_000_000, pool: "auto" });

    await admin.conn.issue("event", "end");
    await settle(5000);
    expect(await published()).toBeNull();
  });

  it("event.end で、会場に残っているクイズの表示状態(順位発表など)も取り下げる", async () => {
    const { agent, admin, meta } = await scene();
    await admin.conn.issue("event", "start", { title: "クイズ大会" });
    await agent.publishSlice("quiz", { page: "result", roundKey: "r1", reveal: "finished" });
    await settle(5000);
    const dataOf = async () => (await env.hub.deps.repoFor(meta.id).getState())?.data as Record<string, unknown> | undefined;
    expect((await dataOf())?.quiz).toBeDefined();

    await admin.conn.issue("event", "end");
    await settle(5000);
    expect((await dataOf())?.quiz).toBeUndefined();
  });

  it("副ホストは event.abort を受けても、画面を離れず、受付の締切もスライスの取り下げもしない(書き込みは主ホストだけ)", async () => {
    const { meta, admin, published } = await scene();
    const mirrorDevice = makeDevice(env.hub, { memberId: "admin1" });
    const mirrorAgent = new HostAgent(mirrorDevice.conn);
    const leaveToLobby = vi.fn(async () => undefined);
    registerEventHost(mirrorAgent, { ...options(memoryStorage()), leaveToLobby });
    await mirrorDevice.conn.joinOperator({ sessionId: meta.id, role: "mirror", label: "副" });
    await admin.conn.issue("event", "start", { title: "クイズ大会" });
    await settle(5000);
    const closeRound = vi.spyOn(mirrorAgent.connection, "closeRound");
    const clearSlice = vi.spyOn(mirrorAgent, "clearSlice");

    await admin.conn.issue("event", "abort");
    await settle(8000);

    expect(mirrorAgent.isPrimary).toBe(false);
    expect(leaveToLobby).not.toHaveBeenCalled();
    expect(closeRound).not.toHaveBeenCalled();
    expect(clearSlice).not.toHaveBeenCalled();
    expect(mirrorAgent.aborting).toBe(false);
    expect(await published()).toBeNull(); // 主ホストの側の取り下げは別(主ホストの abort は上のテスト)
  });

  it("event.abort は、受付を締め切り、イベントとクイズの状態を外してロビーへ戻る(画面を離れる間は中断中の印が立つ)", async () => {
    const storage = memoryStorage();
    const meta = await env.repo.create({ name: "受付会場" });
    const { agent } = registerHostAgent(env);
    const aborting: boolean[] = [];
    const leaveToLobby = vi.fn(async () => void aborting.push(agent.aborting));
    registerEventHost(agent, { ...options(storage), leaveToLobby });
    await agent.connection.joinOperator({ sessionId: meta.id, role: "host", label: "PC" });
    const admin = makeDevice(env.hub, { memberId: "admin2" });
    await admin.conn.joinOperator({ sessionId: meta.id, role: "admin", label: "A" });
    const dataOf = async () => (await env.hub.deps.repoFor(meta.id).getState())?.data as Record<string, unknown> | undefined;

    await admin.conn.issue("event", "start", { title: "クイズ大会" });
    await admin.conn.issue("event", "openEntry");
    await agent.publishSlice("quiz", { page: "play" });
    await settle(8000);
    const key = readPortalEvent(await dataOf())!.entry!.key;
    expect((await agent.connection.getAnswers(key)).round.open).toBe(true);

    await admin.conn.issue("event", "abort");
    await settle(8000);

    expect(leaveToLobby).toHaveBeenCalledTimes(1);
    expect(aborting).toEqual([true]);
    expect(agent.aborting).toBe(false);
    expect((await dataOf())?.event).toBeUndefined();
    expect((await dataOf())?.quiz).toBeUndefined();
    expect((await agent.connection.getAnswers(key)).round.open).toBe(false);
    expect(storage.data.size).toBe(0);
  });

  it("タイトルを整えて公開し、空・不正なペイロードは無視する", async () => {
    const { admin, published } = await scene();
    await admin.conn.issue("event", "start", { title: "  乾杯   クイズ " });
    await settle(5000);
    expect((await published())?.title).toBe("乾杯 クイズ");

    await admin.conn.issue("event", "start", { title: "   " });
    await admin.conn.issue("event", "start", { title: 42 });
    await admin.conn.issue("event", "start");
    await settle(8000);
    expect((await published())?.title).toBe("乾杯 クイズ");
  });

  it("発生中に新しく開始すると、新しいイベントに置き換わる", async () => {
    const { admin, published } = await scene();
    await admin.conn.issue("event", "start", { title: "第1部" });
    await settle(5000);
    const first = await published();
    await admin.conn.issue("event", "start", { title: "第2部" });
    await settle(5000);
    const second = await published();
    expect(second?.title).toBe("第2部");
    expect(second?.id).not.toBe(first?.id);
  });

  it("知らない種別のコマンドは無視する", async () => {
    const { admin, published } = await scene();
    await admin.conn.issue("event", "bogus", { title: "x" });
    await settle(5000);
    expect(await published()).toBeNull();
  });

  it("セッションごとにイベントを保存し、終了すると消す", async () => {
    const { admin, meta, storage } = await scene();
    await admin.conn.issue("event", "start", { title: "第1部" });
    await settle(5000);
    expect(JSON.parse(storage.data.get(`octopus.host.event:${meta.id}`)!)).toMatchObject({ title: "第1部" });
    await admin.conn.issue("event", "end");
    await settle(5000);
    expect(storage.data.size).toBe(0);
  });

  it("ホストがリロードして入り直しても、発生中のイベントを公開し直す", async () => {
    const storage = memoryStorage();
    const first = await scene(storage);
    await first.admin.conn.issue("event", "start", { title: "第1部" });
    await settle(5000);
    const before = await first.published();
    first.agent.connection.dispose();

    // リロード後の新しいホスト(同じ端末の保存先を共有する)
    container.clearInstances();
    const { agent } = registerHostAgent(env);
    registerEventHost(agent, options(storage));
    await agent.connection.joinOperator({ sessionId: first.meta.id, role: "host", label: "PC", takeover: true });
    await settle(5000);
    expect(await first.published()).toEqual(before);
  });

  it("再読み込みで復帰した直後(接続の確認が返る前)から、発生中のイベントが分かる(回答の回のキーが変わらない)", async () => {
    const storage = memoryStorage();
    const meta = await env.repo.create({ name: "受付会場" });
    const store = new MemoryDeviceStore();
    const before = new HostAgent(makeDevice(env.hub, { memberId: "admin1", store }).conn);
    registerHostAgent(env); // 公開のたびに使う部品(音など)を DI に用意する
    registerEventHost(before, options(storage));
    await before.connection.joinOperator({ sessionId: meta.id, role: "host", label: "PC" });
    const admin = makeDevice(env.hub, { memberId: "admin2" });
    await admin.conn.joinOperator({ sessionId: meta.id, role: "admin", label: "A" });
    await admin.conn.issue("event", "start", { title: "第1部" });
    await settle(5000);
    const eventId = before.eventId;
    expect(eventId).not.toBeNull();
    before.connection.dispose();

    const reloaded = new HostAgent(makeDevice(env.hub, { memberId: "admin1", store }).conn);
    registerEventHost(reloaded, options(storage));
    expect(reloaded.restore()).toBe(true);
    // 時間を進めない: 出題画面は、サーバーの返事を待たずに回のキーを作る
    expect(reloaded.connection.state.phase).toBe("joining");
    expect(reloaded.eventId).toBe(eventId);
    reloaded.connection.dispose();
  });

  it("壊れた保存データは捨てて、イベント無しで始める", async () => {
    const storage = memoryStorage();
    const meta = await env.repo.create({ name: "受付会場" });
    storage.set(`octopus.host.event:${meta.id}`, "{broken");
    const { agent } = registerHostAgent(env);
    registerEventHost(agent, options(storage));
    await agent.connection.joinOperator({ sessionId: meta.id, role: "host", label: "PC" });
    await settle(5000);
    const state = await env.hub.deps.repoFor(meta.id).getState();
    expect(readPortalEvent(state?.data)).toBeNull();
    expect(storage.data.size).toBe(0);
  });
});

describe("registerEventHost: エントリー受付", () => {
  async function entryScene() {
    const base = await scene();
    await env.repo.setPortalSession(base.meta.id, true);
    const joinParticipant = async (id: string, name: string) => {
      const d = makeDevice(env.hub, { memberId: id, memberName: name });
      await d.conn.joinPortal();
      return d;
    };
    const eventNow = async () => (await base.published())!;
    const start = async (title = "ジャックポット抽選") => {
      await base.admin.conn.issue("event", "start", { title });
      await settle(5000);
    };
    const command = async (type: string) => {
      await base.admin.conn.issue("event", type);
      await settle(5000);
    };
    const round = () => env.hub.deps.repoFor(base.meta.id).getRound();
    const answers = async () => {
      const r = await round();
      return r ? env.hub.deps.repoFor(base.meta.id).listAnswers(r.key) : [];
    };
    return { ...base, joinParticipant, eventNow, start, command, round, answers };
  }

  const enterWith = async (d: Awaited<ReturnType<typeof makeDevice>>, key: string) => d.conn.answer(key, 1);

  it("イベントが無いときの openEntry は無視する", async () => {
    const { command, round, published } = await entryScene();
    await command("openEntry");
    expect(await round()).toBeNull();
    expect(await published()).toBeNull();
  });

  it("openEntry で受付を開始し、参加者がエントリーできる。公開されたイベントに受付の状態が入る", async () => {
    const { start, command, eventNow, joinParticipant, answers, round } = await entryScene();
    await start();
    await command("openEntry");
    const event = await eventNow();
    expect(event.entry).toEqual({ key: entryRoundKey(event.id), open: true });
    expect(await round()).toMatchObject({ key: event.entry!.key, closedAtMs: null });

    const alice = await joinParticipant("alice", "アリス");
    await settle(5000);
    expect((await enterWith(alice, event.entry!.key)).duplicate).toBe(false);
    expect((await answers()).map((a) => a.memberId)).toEqual(["alice"]);
  });

  it("受付中にもう一度 openEntry しても、何も変わらない(エントリーが消えない)", async () => {
    const { start, command, eventNow, joinParticipant, answers } = await entryScene();
    await start();
    await command("openEntry");
    const key = (await eventNow()).entry!.key;
    await enterWith(await joinParticipant("alice", "アリス"), key);
    await command("openEntry");
    expect(await answers()).toHaveLength(1);
    expect((await eventNow()).entry).toEqual({ key, open: true });
  });

  it("ensureEntry は、まだ受付を始めていないイベントの受付を開始する。イベントが無ければ何もしない", async () => {
    const { start, command, eventNow, round } = await entryScene();
    await command("ensureEntry");
    expect(await round()).toBeNull();

    await start();
    await command("ensureEntry");
    const event = await eventNow();
    expect(event.entry).toEqual({ key: entryRoundKey(event.id), open: true });
    expect(await round()).toMatchObject({ key: event.entry!.key, closedAtMs: null });
  });

  it("ensureEntry は、受付済みのイベント(締切後も)には何もしない(エントリー済みの一覧を触らない)", async () => {
    const { start, command, eventNow, joinParticipant, answers } = await entryScene();
    await start();
    await command("ensureEntry");
    const key = (await eventNow()).entry!.key;
    await enterWith(await joinParticipant("alice", "アリス"), key);

    await command("ensureEntry"); // 受付中
    expect(await answers()).toHaveLength(1);
    await command("closeEntry");
    await command("ensureEntry"); // 締切後も再開しない
    expect((await eventNow()).entry).toEqual({ key, open: false });
    expect(await answers()).toHaveLength(1);
  });

  it("closeEntry で締め切ると、以後のエントリーは受け付けず、参加者の画面用に open=false で残る", async () => {
    const { start, command, eventNow, joinParticipant } = await entryScene();
    await start();
    await command("openEntry");
    const key = (await eventNow()).entry!.key;
    const alice = await joinParticipant("alice", "アリス");
    await enterWith(alice, key);

    await command("closeEntry");
    expect((await eventNow()).entry).toEqual({ key, open: false });
    const late = await joinParticipant("bob", "ボブ");
    const rejected = await enterWith(late, key).then(() => null, (e: Error) => e);
    expect(rejected && parseHubErrorCode(rejected.message)).toBe("ROUND_CLOSED");
    // エントリー済みの人には「済み」と返る
    expect((await enterWith(alice, key)).duplicate).toBe(true);
  });

  it("締め切ったあとの openEntry は、エントリー済みの人を残したまま再開する（途中参加を受け付け直す）", async () => {
    const { start, command, eventNow, joinParticipant, answers } = await entryScene();
    await start();
    await command("openEntry");
    const key = (await eventNow()).entry!.key;
    await enterWith(await joinParticipant("alice", "アリス"), key);
    await command("closeEntry");

    await command("openEntry");
    expect((await eventNow()).entry).toEqual({ key, open: true });
    await enterWith(await joinParticipant("bob", "ボブ"), key);
    expect((await answers()).map((a) => a.memberId).sort()).toEqual(["alice", "bob"]);
  });

  it("イベントを終了すると、受付中のエントリーも締め切る", async () => {
    const { start, command, eventNow, joinParticipant, round, published } = await entryScene();
    await start();
    await command("openEntry");
    const key = (await eventNow()).entry!.key;
    await command("end");
    expect(await published()).toBeNull();
    expect((await round())?.closedAtMs).not.toBeNull();
    await expect(enterWith(await joinParticipant("alice", "アリス"), key)).rejects.toThrow();
  });

  it("新しいイベントを開始すると、前のイベントの受付を締め切り、新しいイベントにはエントリーが無い", async () => {
    const { start, command, eventNow, round } = await entryScene();
    await start("第1部");
    await command("openEntry");
    const first = await eventNow();
    await start("第2部");
    const second = await eventNow();
    expect(second.id).not.toBe(first.id);
    expect(second.entry).toBeUndefined();
    expect((await round())?.closedAtMs).not.toBeNull();
  });

  it("ホストがリロードしても、受付中の状態を公開し直し、エントリー済みの人数も保たれる", async () => {
    const storage = memoryStorage();
    const first = await scene(storage);
    await env.repo.setPortalSession(first.meta.id, true);
    await first.admin.conn.issue("event", "start", { title: "第1部" });
    await settle(5000);
    await first.admin.conn.issue("event", "openEntry");
    await settle(5000);
    const before = (await first.published())!;
    const alice = makeDevice(env.hub, { memberId: "alice", memberName: "アリス" });
    await alice.conn.joinPortal();
    await alice.conn.answer(before.entry!.key, 1);
    first.agent.connection.dispose();

    container.clearInstances();
    const { agent } = registerHostAgent(env);
    registerEventHost(agent, options(storage));
    await agent.connection.joinOperator({ sessionId: first.meta.id, role: "host", label: "PC", takeover: true });
    await settle(5000);
    expect(await first.published()).toEqual(before);
    const r = await env.hub.deps.repoFor(first.meta.id).getRound();
    expect(r?.answerCount).toBe(1);
  });
});

describe("抽選の対象（ジャックポット）", () => {
  type Extras = ReadonlyMap<string, { eligible?: boolean }>;
  /** 抽選対象のフラグ。「boss」は管理者だが抽選対象 ON、「off」は一般のメンバーだが抽選対象 OFF。 */
  const defaultExtras = (): Extras => new Map([["boss", { eligible: true }], ["off", { eligible: false }]]);
  async function poolScene(faults?: FaultInjector, loadEligibility?: () => Promise<Extras>) {
    const storage = memoryStorage();
    const meta = await env.repo.create({ name: "受付会場" });
    await env.repo.setPortalSession(meta.id, true);
    const { agent } = registerHostAgent(env, "admin1", faults);
    registerEventHost(agent, { ...options(storage), storage });
    await agent.connection.joinOperator({ sessionId: meta.id, role: "host", label: "PC" });
    const admin = makeDevice(env.hub, { memberId: "admin2" });
    await admin.conn.joinOperator({ sessionId: meta.id, role: "admin", label: "A" });
    const eligibilityLoads = { count: 0 };
    const pool = createSessionDrawPool(agent, {
      storage,
      loadEligibility:
        loadEligibility ??
        (async () => {
          eligibilityLoads.count++;
          return defaultExtras();
        }),
    });
    const command = async (type: string, payload?: unknown) => {
      await admin.conn.issue("event", type, payload);
      await settle(8000);
    };
    const published = async () => readPortalEvent((await env.hub.deps.repoFor(meta.id).getState())?.data);
    /** いま受付中のエントリーのラウンドの key（イベントの id から決まる）。 */
    const currentKey = async (): Promise<string> => (await env.hub.deps.repoFor(meta.id).getRound())!.key;
    /** ポータルから入室するだけ（エントリーはしない）。 */
    const join = async (id: string, name: string) => {
      const d = makeDevice(env.hub, { memberId: id, memberName: name });
      await d.conn.joinPortal();
      return d;
    };
    const enter = async (id: string, name: string) => {
      const d = await join(id, name);
      await d.conn.answer(await currentKey(), 1);
    };
    return { meta, agent, admin, pool, command, published, join, enter, storage, eligibilityLoads, currentKey };
  }

  it("セッションに接続していなければ絞り込まない（null。リハーサル用）", async () => {
    const storage = memoryStorage();
    const { agent } = registerHostAgent(env);
    const pool = createSessionDrawPool(agent, { storage, loadEligibility: async () => new Map() });
    expect(await pool.getEligibleMemberIds()).toBeNull();
  });

  it("イベント開始で対象は auto。auto なら、入室した抽選対象の全員(管理者でも ON なら含む。OFF の人は除く)が対象で、エントリーは要らない", async () => {
    const s = await poolScene();
    await s.command("start", { title: "抽選" });
    expect((await s.published())?.pool).toBe("auto");
    await s.join("alice", "アリス");
    await s.join("bob", "ボブ");
    await s.join("boss", "管理者");
    await s.join("off", "対象外の人");
    expect((await s.pool.getEligibleMemberIds())?.sort()).toEqual(["alice", "bob", "boss"]);
  });

  it("auto は抽選のたびに名簿を取り直す（途中参加の人も対象になる）。抽選対象のフラグも抽選のたびに読み直す", async () => {
    const s = await poolScene();
    await s.command("start", { title: "抽選" });
    await s.join("alice", "アリス");
    expect(await s.pool.getEligibleMemberIds()).toEqual(["alice"]);
    await s.join("late", "遅れた人");
    expect((await s.pool.getEligibleMemberIds())?.sort()).toEqual(["alice", "late"]);
    expect(s.eligibilityLoads.count).toBe(2);
  });

  it("エントリー受付を開いても対象は auto のまま（entrants に切り替わらない）。誰も入室していなければ空", async () => {
    const s = await poolScene();
    await s.command("start", { title: "抽選" });
    expect(await s.pool.getEligibleMemberIds()).toEqual([]);
    await s.command("openEntry");
    expect((await s.published())?.pool).toBe("auto");
    await s.join("alice", "アリス");
    expect(await s.pool.getEligibleMemberIds()).toEqual(["alice"]);
  });

  it("イベントが無くても、セッション内なら auto として扱う", async () => {
    const s = await poolScene();
    await s.join("alice", "アリス");
    expect(await s.pool.getEligibleMemberIds()).toEqual(["alice"]);
  });

  it("entrants なら、エントリーした人から抽選対象でない人(OFF)を除く。管理者でも ON なら残る。受付を始める前は空", async () => {
    const s = await poolScene();
    await s.command("start", { title: "抽選" });
    await s.command("setPool", { mode: "entrants" });
    expect((await s.published())?.pool).toBe("entrants");
    expect(await s.pool.getEligibleMemberIds()).toEqual([]);

    await s.command("openEntry");
    expect((await s.published())?.pool).toBe("entrants");
    await s.join("carol", "入室だけの人");
    await s.enter("alice", "アリス");
    await s.enter("boss", "管理者");
    await s.enter("off", "対象外の人");
    await s.enter("bob", "ボブ");
    expect((await s.pool.getEligibleMemberIds())?.sort()).toEqual(["alice", "bob", "boss"]);

    await s.command("setPool", { mode: "auto" });
    expect((await s.pool.getEligibleMemberIds())?.sort()).toEqual(["alice", "bob", "boss", "carol"]);
    await s.command("setPool", { mode: "entrants" });
    expect((await s.pool.getEligibleMemberIds())?.sort()).toEqual(["alice", "bob", "boss"]);
  });

  describe("エントリーの取り消し(event.removeEntrant)", () => {
    it("そのメンバーの回答を外し、抽選の対象から外れる。本人のスマホに知らせる回数が公開され、締切後の再開でも残る。取り消した人はもう一度エントリーできる", async () => {
      const s = await poolScene();
      await s.command("start", { title: "抽選" });
      await s.command("setPool", { mode: "entrants" });
      await s.command("openEntry");
      await s.enter("alice", "アリス");
      await s.enter("bob", "ボブ");
      expect((await s.pool.getEligibleMemberIds())?.sort()).toEqual(["alice", "bob"]);

      await s.command("removeEntrant", { memberId: "alice" });
      expect((await s.pool.getEligibleMemberIds())?.sort()).toEqual(["bob"]);
      expect((await s.published())?.entry).toEqual({ key: await s.currentKey(), open: true, cancelled: { alice: 1 } });
      // 保存してある直近のエントリー者の一覧も、取り消し後の状態
      const saved = JSON.parse([...s.storage.data.entries()].find(([k]) => k.startsWith("octopus.host.entrants:"))![1]);
      expect(saved.memberIds).toEqual(["bob"]);

      // 受付を締め切って再開しても、取り消しの回数は残る。もう一度エントリーした人は戻る
      await s.command("closeEntry");
      await s.command("openEntry");
      expect((await s.published())?.entry?.cancelled).toEqual({ alice: 1 });
      await s.enter("alice", "アリス");
      expect((await s.pool.getEligibleMemberIds())?.sort()).toEqual(["alice", "bob"]);

      // もう一度取り消すと回数が増える。エントリーしていない人の取り消しは(サーバーでは何も外れないが)回数だけ進む
      await s.command("removeEntrant", { memberId: "alice" });
      expect((await s.published())?.entry?.cancelled).toEqual({ alice: 2 });
    });

    it("ジャックポットに当選済みの人は取り消せない(サーバーが拒否し、一覧も公開される回数も変わらない)", async () => {
      const s = await poolScene();
      await s.command("start", { title: "抽選" });
      await s.command("setPool", { mode: "entrants" });
      await s.command("openEntry");
      await s.enter("alice", "アリス");
      await s.enter("bob", "ボブ");
      await s.agent.commitJackpotDraw({ drawId: "d1", memberId: "alice", memberName: "アリス", prizeId: "p1", prizeName: "1等", isKakuhen: false, atMs: 1 });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

      await s.command("removeEntrant", { memberId: "alice" });
      expect(warn).toHaveBeenCalled();
      expect((await s.pool.getEligibleMemberIds())?.sort()).toEqual(["alice", "bob"]);
      expect((await s.published())?.entry?.cancelled).toBeUndefined();
      warn.mockRestore();
    });

    it("受付が始まっていないとき・不正なペイロードは無視する", async () => {
      const s = await poolScene();
      await s.command("removeEntrant", { memberId: "alice" });
      await s.command("start", { title: "抽選" });
      await s.command("removeEntrant", { memberId: "alice" });
      await s.command("openEntry");
      await s.enter("alice", "アリス");
      for (const payload of [undefined, null, {}, { memberId: "" }, { memberId: 5 }]) await s.command("removeEntrant", payload);
      expect((await s.published())?.entry?.cancelled).toBeUndefined();
      expect(await s.pool.getEligibleMemberIds()).toContain("alice");
    });
  });

  it("不正な対象の指定や、イベントが無いときの指定は無視する", async () => {
    const s = await poolScene();
    await s.command("setPool", { mode: "entrants" });
    expect(await s.published()).toBeNull();
    await s.command("start", { title: "抽選" });
    await s.command("setPool", { mode: "everyone" });
    await s.command("setPool", { mode: "all" });
    await s.command("setPool");
    expect((await s.published())?.pool).toBe("auto");
  });

  it("締め切ったあと別の回答受付（クイズなど）が始まっても、entrants は保存した一覧で対象を返せる", async () => {
    const s = await poolScene();
    await s.command("start", { title: "抽選" });
    await s.command("setPool", { mode: "entrants" });
    await s.command("openEntry");
    await s.enter("alice", "アリス");
    await s.enter("bob", "ボブ");
    await s.command("closeEntry");

    // 同じセッションで別の回答受付が始まり、エントリーのラウンドは置き換えられる
    await s.agent.connection.openRound("quiz-1:live", [{ no: 1, text: "a" }, { no: 2, text: "b" }], 30_000);
    expect((await s.pool.getEligibleMemberIds())?.sort()).toEqual(["alice", "bob"]);
  });

  it("entrants: 一覧を取得できず、保存した一覧も無いときは、全員にフォールバックせず例外にする", async () => {
    let offline = false;
    const faults: FaultInjector = { decide: (e) => (offline && e === "getAnswers" ? "fail" : "ok") };
    const s = await poolScene(faults);
    await s.command("start", { title: "抽選" });
    await s.command("setPool", { mode: "entrants" });
    await s.command("openEntry");
    await s.enter("alice", "アリス");
    offline = true;
    const pending = s.pool.getEligibleMemberIds().then(() => null, (e: Error) => e);
    await settle(10_000);
    expect((await pending)?.message).toContain("エントリーした人の一覧を取得できませんでした");
  });

  it("entrants: 一覧を取得できなくても、直近に取得できた一覧があればそれを使う", async () => {
    let offline = false;
    const faults: FaultInjector = { decide: (e) => (offline && e === "getAnswers" ? "fail" : "ok") };
    const s = await poolScene(faults);
    await s.command("start", { title: "抽選" });
    await s.command("setPool", { mode: "entrants" });
    await s.command("openEntry");
    await s.enter("alice", "アリス");
    expect(await s.pool.getEligibleMemberIds()).toEqual(["alice"]);

    offline = true;
    const pending = s.pool.getEligibleMemberIds();
    await settle(10_000);
    expect(await pending).toEqual(["alice"]);
  });

  it("auto: 名簿を取得できないときは、全員にフォールバックせず例外にする", async () => {
    let offline = false;
    const faults: FaultInjector = { decide: (e) => (offline && e === "listParticipants" ? "fail" : "ok") };
    const s = await poolScene(faults);
    await s.command("start", { title: "抽選" });
    await s.join("alice", "アリス");
    offline = true;
    const pending = s.pool.getEligibleMemberIds().then(() => null, (e: Error) => e);
    await settle(10_000);
    expect((await pending)?.message).toContain("参加者の一覧を取得できませんでした");
  });

  it("管理者でも抽選対象が OFF なら除かれ、一般のメンバーでも ON なら残る。フラグが無い人は既定(対象)", async () => {
    let extras: Extras = new Map([["boss", { eligible: false }]]);
    const s = await poolScene(undefined, async () => extras);
    await s.command("start", { title: "抽選" });
    await s.join("alice", "アリス");
    await s.join("boss", "管理者");
    expect(await s.pool.getEligibleMemberIds()).toEqual(["alice"]);
    extras = new Map([["alice", { eligible: false }]]);
    expect(await s.pool.getEligibleMemberIds()).toEqual(["boss"]);
  });

  it("抽選対象の設定を取得できないときは例外にし、次の抽選で取り直す", async () => {
    let failing = true;
    const s = await poolScene(undefined, async () => {
      if (failing) throw new Error("boom");
      return new Map([["boss", { eligible: false }]]);
    });
    await s.command("start", { title: "抽選" });
    await s.join("alice", "アリス");
    await s.join("boss", "管理者");
    await expect(s.pool.getEligibleMemberIds()).rejects.toThrow("抽選対象の設定を取得できませんでした");
    failing = false;
    expect(await s.pool.getEligibleMemberIds()).toEqual(["alice"]);
  });

  it("新しいイベントを始める・イベントを終了すると、保存した entrants の一覧を消す。新しいイベントは auto", async () => {
    const s = await poolScene();
    await s.command("start", { title: "第1部" });
    await s.command("setPool", { mode: "entrants" });
    await s.command("openEntry");
    await s.enter("alice", "アリス");
    expect(await s.pool.getEligibleMemberIds()).toEqual(["alice"]);
    await s.command("start", { title: "第2部" });
    expect((await s.published())?.pool).toBe("auto");
    await s.command("setPool", { mode: "entrants" });
    expect(await s.pool.getEligibleMemberIds()).toEqual([]);
  });
});
