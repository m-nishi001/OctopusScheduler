import {
  ENTRY_OPTIONS,
  PORTAL_EVENT_ABORT,
  PORTAL_EVENT_CLOSE_ENTRY,
  PORTAL_EVENT_END,
  PORTAL_EVENT_ENSURE_ENTRY,
  PORTAL_EVENT_NS,
  PORTAL_EVENT_OPEN_ENTRY,
  PORTAL_EVENT_REMOVE_ENTRANT,
  PORTAL_EVENT_SET_POOL,
  PORTAL_EVENT_START,
  cancelCountOf,
  entryRoundKey,
  parseEventStartPayload,
  parseHubErrorCode,
  parseRemoveEntrantPayload,
  parseSetPoolPayload,
  readPortalEvent,
} from "@octopus/session-hub";
import type { HostAgent, PortalEvent } from "@octopus/session-hub";
import { MemberRepository, filterEligibleIds, notifyEntrantsChanged } from "@octopus/game-jackpot/eligibility";
import type { DrawPoolProvider } from "@octopus/game-jackpot";
import { QUIZ_NAMESPACE } from "@octopus/game-quiz";
import { container } from "tsyringe";

/** ホストをリロードしても、発生中のイベントを参加者に出し続けるための保存先(セッションごと)。 */
export interface EventStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

const STORAGE_PREFIX = "octopus.host.event:";
/** 抽選に使うエントリー者の一覧（直近に取得できたもの）。回答ラウンドが別の受付に置き換わっても抽選できるように残す。 */
const ENTRANTS_PREFIX = "octopus.host.entrants:";

/** ブラウザの sessionStorage を使う `EventStorage`。保存できない環境(プライベートモード等)でも例外を出さず、復元できないだけにする。 */
export function browserEventStorage(): EventStorage {
  return {
    get: (key) => {
      try {
        return sessionStorage.getItem(key);
      } catch {
        return null;
      }
    },
    set: (key, value) => {
      try {
        sessionStorage.setItem(key, value);
      } catch {
        // 保存できなくても、イベントの公開自体は続けられる(リロード時に復元できないだけ)
      }
    },
    remove: (key) => {
      try {
        sessionStorage.removeItem(key);
      } catch {
        // 同上
      }
    },
  };
}

export interface EventHostOptions {
  storage?: EventStorage;
  now?: () => number;
  newId?: () => string;
  /** 中断のとき、ゲームの画面を閉じてロビーへ移る(画面の後片付けが終わるまで解決しない)。 */
  leaveToLobby?: () => Promise<void>;
}

const defaultNewId = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * ホストが `event` 名前空間のコマンドを受け、参加者ポータルに出すイベントとエントリー受付を公開する。
 *   - `event.start { title }` : イベントを開始する(発生中のイベントがあれば置き換える。エントリーは引き継がない)
 *   - `event.end`             : イベントを終了する(受付中のエントリーも締め切る)
 *   - `event.openEntry`       : エントリー受付を開始する。締切後なら、エントリー済みの人を残したまま再開する
 *   - `event.closeEntry`      : エントリー受付を締め切る
 *   - `event.abort`           : 進行中・演出中でもロビーへ戻し、開いている回答の受付を締め切って、イベントを終える(結果などのデータは残す。リセットはしない)
 *   - `event.ensureEntry`     : まだ受付を始めていないイベントだけ、受付を開始する(クイズのエントリー画面が自動で呼ぶ)
 *   - `event.removeEntrant { memberId }` : エントリーしたメンバーをひとり取り消す(間違ったエントリーを外す)。ジャックポットに当選済みの人は、サーバーが拒否する
 * 発生中のイベントはセッションごとにタブ(sessionStorage)へ保存し、ホストがリロード・再接続しても公開し直す。
 * 受付そのものは回答ラウンドとしてサーバー側に残るので、リロードしても受付中の人数は失われない。
 */
export function registerEventHost(agent: HostAgent, options: EventHostOptions = {}): () => void {
  const storage = options.storage ?? browserEventStorage();
  const now = options.now ?? (() => Date.now());
  const newId = options.newId ?? defaultNewId;
  const keyFor = (sessionId: string): string => `${STORAGE_PREFIX}${sessionId}`;
  const currentSessionId = (): string | null => agent.connection.state.session?.id ?? null;

  const load = (sessionId: string | null): PortalEvent | null => {
    if (!sessionId) return null;
    const raw = storage.get(keyFor(sessionId));
    if (!raw) return null;
    try {
      return readPortalEvent({ [PORTAL_EVENT_NS]: JSON.parse(raw) });
    } catch {
      return null;
    }
  };
  const save = async (sessionId: string | null, event: PortalEvent): Promise<void> => {
    if (sessionId) storage.set(keyFor(sessionId), JSON.stringify(event));
    await agent.publishSlice(PORTAL_EVENT_NS, event);
  };

  /** 受付の締切。すでに無い・締切済みのときは何もしない（サーバー側で ROUND_NOT_OPEN になる）。 */
  const closeRoundQuietly = async (key: string): Promise<void> => {
    try {
      await agent.connection.closeRound(key);
    } catch (error) {
      if (parseHubErrorCode(error instanceof Error ? error.message : "") !== "ROUND_NOT_OPEN") console.warn("エントリーの締切に失敗しました", error);
    }
  };

  /** 受付のエントリー者(ログイン済みのメンバーID)を取得して保存する。取得できなければ何もしない。 */
  const snapshotEntrants = async (event: PortalEvent | null): Promise<void> => {
    const sessionId = currentSessionId();
    if (!sessionId || !event?.entry) return;
    try {
      await fetchEntrantIds(agent, storage, sessionId, event.entry.key);
    } catch (error) {
      console.warn("エントリー者の一覧を保存できませんでした", error);
    }
  };

  /** エントリー受付を開く(締切後なら、エントリー済みの人を残したまま再開する)。 */
  const openEntry = async (sessionId: string | null, event: PortalEvent): Promise<void> => {
    const key = event.entry?.key ?? entryRoundKey(event.id);
    try {
      // 以前に受付を始めたイベントなら、エントリー済みの人を残したまま再開する
      await agent.connection.openEntryRound(key, [...ENTRY_OPTIONS]);
    } catch (error) {
      console.error("エントリー受付を開始できませんでした", error);
      return;
    }
    // 抽選の対象（pool）は触らない。切り替えは運営の `event.setPool` だけで行う。
    await save(sessionId, { ...event, entry: { ...event.entry, key, open: true } });
  };

  /** ホスト側で保存しているイベントを消す(ホストのリロードで公開し直さないように)。 */
  const forget = (sessionId: string | null): void => {
    if (!sessionId) return;
    storage.remove(keyFor(sessionId));
    storage.remove(entrantsKey(sessionId));
  };

  /** スライスを外す。順位発表の画面を開いたまま終えても、参加者の順位の全面表示が残らないよう、クイズの状態も外す。 */
  const clearEventSlices = async (): Promise<void> => {
    await agent.clearSlice(PORTAL_EVENT_NS);
    await agent.clearSlice(QUIZ_NAMESPACE);
  };

  const abort = async (sessionId: string | null, event: PortalEvent | null): Promise<void> => {
    // 副ホストは読み取り専用: 締切・スライスの取り下げ(書き込み)はしない。ロビーへ戻るのは、主ホストが公開する画面(session.path)に従う
    if (!agent.isPrimary) return;
    // 開いている受付(エントリー・クイズの回答)は、画面を離れる前に控える
    const round = agent.connection.state.round;
    const openKeys = new Set([...(event?.entry?.open ? [event.entry.key] : []), ...(round?.open ? [round.key] : [])]);
    // 先に忘れる: ゲームの終了画面を離れたときの締切・終了(host-agent-setup)が、同じイベントをもう一度扱わないように
    forget(sessionId);
    // 通信の返事を待たず、まず画面を離れて演出と音を止める
    try {
      await agent.whileAborting(options.leaveToLobby ?? (async () => undefined));
    } catch (error) {
      console.warn("中断でロビーへ戻れませんでした", error);
    }
    await clearEventSlices();
    for (const key of openKeys) await closeRoundQuietly(key);
  };

  const unregister = agent.router.register(PORTAL_EVENT_NS, async (command) => {
    const sessionId = currentSessionId();
    const event = load(sessionId);

    if (command.type === PORTAL_EVENT_START) {
      const parsed = parseEventStartPayload(command.payload);
      if (!parsed) return;
      if (event?.entry?.open) await closeRoundQuietly(event.entry.key);
      if (sessionId) storage.remove(entrantsKey(sessionId));
      await save(sessionId, { id: newId(), title: parsed.title, startedAtMs: now(), pool: parsed.pool });
    } else if (command.type === PORTAL_EVENT_END) {
      if (event?.entry?.open) await closeRoundQuietly(event.entry.key);
      forget(sessionId);
      await clearEventSlices();
    } else if (command.type === PORTAL_EVENT_ABORT) {
      await abort(sessionId, event);
    } else if (command.type === PORTAL_EVENT_OPEN_ENTRY) {
      if (!event || event.entry?.open) return;
      await openEntry(sessionId, event);
    } else if (command.type === PORTAL_EVENT_ENSURE_ENTRY) {
      // 受付を始めたことがあるイベント(締切済み含む)は触らない。再開すると、別の回答受付に置き換わった一覧が空から始まるため
      if (!event || event.entry) return;
      await openEntry(sessionId, event);
    } else if (command.type === PORTAL_EVENT_CLOSE_ENTRY) {
      if (!event?.entry?.open) return;
      await closeRoundQuietly(event.entry.key);
      // 締め切ったあとの確定した一覧を保存する（のちに別の回答受付が始まっても、抽選の対象が失われないように）
      await snapshotEntrants(event);
      await save(sessionId, { ...event, entry: { ...event.entry, open: false } });
    } else if (command.type === PORTAL_EVENT_REMOVE_ENTRANT) {
      const parsed = parseRemoveEntrantPayload(command.payload);
      if (!event?.entry || !parsed) return;
      try {
        await agent.connection.removeAnswer(event.entry.key, parsed.memberId);
      } catch (error) {
        // 当選済み(JACKPOT_CONFLICT)・通信の失敗。何も変えない(取り消されなかったのに、本人の画面だけ「取り消し」にしない)
        console.warn("エントリーを取り消せませんでした", error);
        return;
      }
      // 抽選のときに保存する「直近のエントリー者の一覧」も、取り消し後の状態にしておく(取得できなくても取り消しは済んでいる)
      await snapshotEntrants(event);
      // 抽選画面に知らせる(先読みで確定済みの抽選が、サーバーで削除されていることがある)
      notifyEntrantsChanged();
      // 本人のスマホに「取り消された」ことを知らせる(エントリーしたときの回数と違えば、もう一度エントリーできる)
      const cancelled = { ...event.entry.cancelled, [parsed.memberId]: cancelCountOf(event.entry, parsed.memberId) + 1 };
      await save(sessionId, { ...event, entry: { ...event.entry, cancelled } });
    } else if (command.type === PORTAL_EVENT_SET_POOL) {
      const parsed = parseSetPoolPayload(command.payload);
      if (!event || !parsed || event.pool === parsed.mode) return;
      await save(sessionId, { ...event, pool: parsed.mode });
    }
  }, null);

  // ホストとして(再)接続したら、保存してあるイベントを公開し直す。サーバーの返事は待たない: 再読み込みの直後に
  // 開く出題画面は、回答の回のキーにイベントのIDを入れる。復元が遅れると別の回になり、集めた回答が失われる。
  let restoredFor: string | null = null;
  const unsubscribe = agent.connection.subscribe((state) => {
    const sessionId = agent.connection.joinedSessionId;
    if (state.role !== "host" || !sessionId) {
      if (state.phase === "idle") restoredFor = null;
      return;
    }
    if (restoredFor === sessionId) return;
    restoredFor = sessionId;
    const raw = storage.get(keyFor(sessionId));
    if (!raw) return;
    const event = load(sessionId);
    if (event) void agent.publishSlice(PORTAL_EVENT_NS, event);
    else storage.remove(keyFor(sessionId));
  });

  return () => {
    unregister();
    unsubscribe();
  };
}

const entrantsKey = (sessionId: string): string => `${ENTRANTS_PREFIX}${sessionId}`;

interface EntrantSnapshot {
  /** どの受付（回答ラウンド）の一覧か。 */
  key: string;
  memberIds: string[];
}

/**
 * 受付の回答一覧から、抽選の対象にするメンバーID（ログインから確定した人、1人1件）を取得して保存する。
 * 取得に失敗したら例外を投げる（呼び出し側が、保存済みの一覧を使うか、エラーにするかを決める）。
 */
async function fetchEntrantIds(agent: HostAgent, storage: EventStorage, sessionId: string, key: string): Promise<string[]> {
  const { answers } = await agent.connection.getAnswers(key);
  const memberIds = answers
    .filter((a) => a.memberId)
    .map((a) => a.memberId as string);
  const snapshot: EntrantSnapshot = { key, memberIds };
  storage.set(entrantsKey(sessionId), JSON.stringify(snapshot));
  return memberIds;
}

function loadEntrantSnapshot(storage: EventStorage, sessionId: string, key: string): string[] | null {
  const raw = storage.get(entrantsKey(sessionId));
  if (!raw) return null;
  try {
    const snapshot = JSON.parse(raw) as Partial<EntrantSnapshot>;
    if (snapshot.key === key && Array.isArray(snapshot.memberIds) && snapshot.memberIds.every((id) => typeof id === "string")) {
      return snapshot.memberIds;
    }
  } catch {
    // 壊れた保存データは使わない
  }
  return null;
}

/** ジャックポットのメンバー拡張設定(抽選対象のフラグ)を取得する。取得できなければ例外。 */
export type EligibilityLoader = () => Promise<ReadonlyMap<string, { eligible?: boolean }>>;

/** 抽選のたびにサーバーの最新を読む(開きっぱなしのホストでも、管理画面での変更が反映される)。読めなければ端末の控えを使う。 */
export function createEligibilityLoader(repository: Pick<MemberRepository, "readLatestExtras" | "readExtras">): EligibilityLoader {
  return async () => {
    try {
      return (await repository.readLatestExtras()).data;
    } catch (error) {
      console.warn("抽選対象の最新を取得できなかったため、端末の控えを使います", error);
      return repository.readExtras();
    }
  };
}

const defaultEligibilityLoader: EligibilityLoader = () => createEligibilityLoader(container.resolve(MemberRepository))();

/**
 * ジャックポットの抽選の対象を、イベントの設定から決める。いずれも、メンバーごとの「抽選対象」フラグが ON の人だけ
 * (管理者かどうかは見ない。管理者も ON なら対象になる)。
 *   - セッションの外（接続が無い）なら絞り込まない（null。リハーサル用）
 *   - 「参加者全員(自動)」（既定・指定なし・イベントなしを含む）: 抽選のたびに参加者名簿を取り直す
 *     （途中参加の人も対象になる）
 *   - 「エントリーした人だけ」: 受付の回答一覧（ログインから確定した人）から取得する。取得できなければ
 *     直近に保存した一覧を使い、それも無ければ例外にする
 * いずれも取得できないときは例外にする（全メンバーにフォールバックして、対象外の人が当選する事故を起こさない）。
 * 抽選対象のフラグは管理画面で変えられるので、抽選のたびに読み直す。
 */
export function createSessionDrawPool(agent: HostAgent, options: { storage?: EventStorage; loadEligibility?: EligibilityLoader } = {}): DrawPoolProvider {
  const storage = options.storage ?? browserEventStorage();
  const loadEligibility = options.loadEligibility ?? defaultEligibilityLoader;
  const onlyEligible = async (ids: string[]): Promise<string[]> => {
    let extras: Awaited<ReturnType<EligibilityLoader>>;
    try {
      extras = await loadEligibility();
    } catch (error) {
      console.error("抽選対象の設定を取得できませんでした", error);
      throw new Error("抽選対象の設定を取得できませんでした。もう一度お試しください。");
    }
    return filterEligibleIds(ids, extras);
  };

  return {
    async getEligibleMemberIds() {
      const sessionId = agent.connection.state.session?.id ?? null;
      if (!sessionId) return null;
      const raw = storage.get(`${STORAGE_PREFIX}${sessionId}`);
      let event: PortalEvent | null = null;
      try {
        event = raw ? readPortalEvent({ [PORTAL_EVENT_NS]: JSON.parse(raw) }) : null;
      } catch {
        event = null;
      }
      if (!event || event.pool !== "entrants") {
        let memberIds: string[];
        try {
          memberIds = (await agent.listParticipants()).memberIds;
        } catch (error) {
          console.error("参加者の一覧を取得できませんでした", error);
          throw new Error("参加者の一覧を取得できませんでした。通信状況を確認して、もう一度お試しください。");
        }
        return onlyEligible(memberIds);
      }
      // エントリー受付を始めていないなら、対象は空（抽選側が「対象のメンバーがいません」と知らせる）
      if (!event.entry) return [];
      let entrants: string[];
      try {
        entrants = await fetchEntrantIds(agent, storage, sessionId, event.entry.key);
      } catch (error) {
        const saved = loadEntrantSnapshot(storage, sessionId, event.entry.key);
        if (!saved) {
          console.error("エントリー者の一覧を取得できませんでした", error);
          throw new Error("エントリーした人の一覧を取得できませんでした。通信状況を確認して、もう一度お試しください。");
        }
        entrants = saved;
      }
      return onlyEligible(entrants);
    },
  };
}
