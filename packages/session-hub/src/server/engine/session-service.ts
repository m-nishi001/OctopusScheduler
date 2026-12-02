/**
 * セッションの作成・一覧・終了と。
 * 個々のセッション内の操作は session-engine.ts。ここは「複数セッションをまたぐ」層で、
 * 書き込みは ILock で直列化する。
 */
import {
  MAX_ACTIVE_SESSIONS,
  SESSION_MODES,
  SESSION_TTL_MS,
} from "../../shared/session-types";
import type { SessionMeta, SessionSummary } from "../../shared/session-types";
import type {
  CloseSessionArgs,
  CreateSessionArgs,
  JoinOperatorArgs,
  JoinPortalArgs,
  JoinResult,
  SetPortalSessionArgs,
} from "../../shared/protocol";
import * as engine from "./session-engine";
import type { EngineDeps } from "./session-engine";
import { parseHubErrorCode } from "../../shared/hub-error";
import { hubError } from "./hub-error";
import type { PresenceStore, SessionIndexStore, SessionRepo } from "./session-repo";

/**
 * セッション本体（メタ情報・端末・状態）の置き場の、作成と終了。KV 実装（GAS・ローカル）と Durable Object 実装がある。
 * 一覧（index）に載せる・外すのは、この置き場への操作が成功してから行う（途中で失敗しても、
 * 一覧に載ったのに本体が無い、本体は終わったのに一覧では進行中、という食い違いが残らず、再試行できる）。
 */
export interface SessionHome {
  /** 新しいセッションの本体を作る。 */
  create(meta: SessionMeta): Promise<void>;
  /** セッションを終了する。すでに終了していても何もしない（再試行できるように）。 */
  close(sessionId: string): Promise<void>;
}

/** KV（GAS・ローカル）の置き場。セッションのメタ情報を repo に保存する。 */
export function createKvSessionHome(repoFor: (sessionId: string) => SessionRepo): SessionHome {
  return {
    create: (meta) => repoFor(meta.id).putMeta(meta),
    async close(sessionId) {
      const repo = repoFor(sessionId);
      const meta = await repo.getMeta();
      if (!meta) throw hubError("SESSION_NOT_FOUND", "セッションが見つかりません");
      if (meta.status !== "closed") await repo.putMeta({ ...meta, status: "closed" });
    },
  };
}

export interface ServiceDeps {
  index: SessionIndexStore;
  home: SessionHome;
  repoFor: (sessionId: string) => SessionRepo;
  presenceFor: (sessionId: string) => PresenceStore;
  withLock: <T>(key: string, timeoutMs: number, fn: () => Promise<T> | T) => Promise<T>;
  now: () => number;
  newId: () => string;
  newToken: () => string;
}

const LOCK_TIMEOUT_MS = 5000;
/** 終了済みセッションを一覧に残す時間。 */
const CLOSED_KEEP_MS = 60 * 60 * 1000;
const MAX_NAME_LENGTH = 60;

const INDEX_LOCK = "session-hub:index";
const sessionLock = (id: string): string => `session-hub:s:${id}`;

function engineDeps(deps: ServiceDeps, sessionId: string): EngineDeps {
  return {
    repo: deps.repoFor(sessionId),
    presence: deps.presenceFor(sessionId),
    now: deps.now,
    newId: deps.newId,
    newToken: deps.newToken,
  };
}

function summarize(meta: SessionMeta): SessionSummary {
  return {
    id: meta.id,
    name: meta.name,
    status: meta.status,
    mode: meta.mode,
    ownerMemberId: meta.ownerMemberId,
    createdAtMs: meta.createdAtMs,
  };
}

/** 期限切れ・終了から一定時間経ったセッションを一覧から外す。 */
function prune(list: SessionSummary[], now: number): SessionSummary[] {
  return list.filter((s) => {
    if (s.status === "closed") return now - (s.closedAtMs ?? s.createdAtMs) < CLOSED_KEEP_MS;
    return now - s.createdAtMs < SESSION_TTL_MS;
  });
}

/**
 * 一覧から外れたセッションの保存データを消す(消さないと、GAS では ScriptProperty の容量が
 * セッションの数だけ増え続け、いずれ全ての保存が失敗する)。
 */
async function purgeDropped(deps: ServiceDeps, before: SessionSummary[], kept: SessionSummary[]): Promise<void> {
  const keptIds = new Set(kept.map((s) => s.id));
  for (const dropped of before.filter((s) => !keptIds.has(s.id))) {
    await deps.repoFor(dropped.id).purge?.();
  }
}

function isActive(s: SessionSummary): boolean {
  return s.status !== "closed";
}

/** セッションを作る。本体を作ってから一覧に載せるので、失敗しても一覧には残らず、やり直せる。進行中のセッションが多すぎるときは TOO_MANY_SESSIONS。 */
export async function createSession(
  deps: ServiceDeps,
  args: CreateSessionArgs,
  ownerMemberId: string
): Promise<SessionMeta> {
  const name = (args.name ?? "").trim().slice(0, MAX_NAME_LENGTH);
  if (!name) throw hubError("INVALID_ARGUMENT", "セッション名を入力してください");
  const mode = args.mode ?? "live";
  if (!(SESSION_MODES as readonly string[]).includes(mode)) {
    throw hubError("INVALID_ARGUMENT", "mode が不正です");
  }

  return deps.withLock(INDEX_LOCK, LOCK_TIMEOUT_MS, async () => {
    const now = deps.now();
    const stored = await deps.index.list();
    const list = prune(stored, now);
    await purgeDropped(deps, stored, list);
    if (list.filter(isActive).length >= MAX_ACTIVE_SESSIONS) {
      throw hubError("TOO_MANY_SESSIONS", "進行中のセッションが多すぎます。不要なセッションを終了してください");
    }

    const meta: SessionMeta = {
      id: deps.newId(),
      name,
      ownerMemberId,
      status: "lobby",
      mode,
      createdAtMs: now,
      expiresAtMs: now + SESSION_TTL_MS,
      hostDeviceId: null,
    };
    // 本体を先に作る。失敗したら一覧には載せない（作り直せる）
    await deps.home.create(meta);
    await deps.index.put([...list, summarize(meta)]);
    return meta;
  });
}

/** 進行中のセッションの一覧(期限切れは除く)。 */
export async function listSessions(deps: ServiceDeps): Promise<SessionSummary[]> {
  const now = deps.now();
  return prune(await deps.index.list(), now);
}

/** セッションを終了する。終了済みを再度終了しても終了時刻は延びない(やり直せる)。 */
export async function closeSession(deps: ServiceDeps, args: CloseSessionArgs): Promise<void> {
  if (!args.sessionId) throw hubError("INVALID_ARGUMENT", "sessionId が必要です");
  await deps.withLock(INDEX_LOCK, LOCK_TIMEOUT_MS, async () => {
    const list = await deps.index.list();
    const target = list.find((s) => s.id === args.sessionId);
    if (!target) throw hubError("SESSION_NOT_FOUND", "セッションが見つかりません");
    // 本体を先に終了する。失敗したら一覧は変えない（進行中のまま、もう一度終了できる）
    await deps.home.close(args.sessionId);
    const closedAtMs = target.closedAtMs ?? deps.now();
    await deps.index.put(
      // 終了したセッションは参加者ポータルの入口ではなくなる
      list.map((s) => {
        if (s.id !== target.id) return s;
        const { portal: _portal, ...rest } = s;
        return { ...rest, status: "closed" as const, closedAtMs };
      })
    );
  });
}

/**
 * 参加者ポータルの入口にするセッションを指定する(同時に1つだけ)。公開すると他のセッションの公開は外れる。
 * 一覧のインデックスだけを書き換えるので、Durable Object 版でもこの関数をそのまま使える。
 */
export async function setPortalSession(deps: ServiceDeps, args: SetPortalSessionArgs): Promise<void> {
  if (!args.sessionId) throw hubError("INVALID_ARGUMENT", "sessionId が必要です");
  await deps.withLock(INDEX_LOCK, LOCK_TIMEOUT_MS, async () => {
    const list = await deps.index.list();
    const target = list.find((s) => s.id === args.sessionId);
    if (!target) throw hubError("SESSION_NOT_FOUND", "セッションが見つかりません");
    if (args.published && !isActive(target)) throw hubError("SESSION_CLOSED", "終了したセッションは公開できません");
    await deps.index.put(
      list.map((s) => {
        const { portal: _portal, ...rest } = s;
        if (s.id === args.sessionId) return args.published ? { ...rest, portal: true } : rest;
        // 公開するときだけ、他のセッションの公開を外す(同時に1つだけ)。止めるときは他に触れない。
        return args.published ? rest : s;
      })
    );
  });
}

/** 参加者ポータルの入口として公開中の、進行中のセッション。無ければ null。 */
export async function findPortalSession(deps: ServiceDeps): Promise<SessionSummary | null> {
  const list = prune(await deps.index.list(), deps.now());
  return list.find((s) => s.portal === true && isActive(s)) ?? null;
}

/** 運営者(ホスト / 管理)としてセッションに入室する。 */
export async function joinOperator(
  deps: ServiceDeps,
  args: JoinOperatorArgs,
  memberId: string
): Promise<JoinResult> {
  if (!args.sessionId) throw hubError("INVALID_ARGUMENT", "sessionId が必要です");
  return deps.withLock(sessionLock(args.sessionId), LOCK_TIMEOUT_MS, () =>
    engine.joinOperator(engineDeps(deps, args.sessionId), args, memberId)
  );
}

/**
 * ポータルの入室を実行する。終了の処理中(部屋はもう終了済みだが、一覧がまだ「公開中」のまま)に
 * 当たったときは、「参加できるイベントが無い」と同じ扱いにする。そうしないと、参加者の画面が
 * 待機に戻らず、エラーのまま止まる(本物のストレージは遅く、この間が目に見える長さになる)。
 */
export async function orNoPortalSession<T>(join: () => Promise<T>): Promise<T> {
  try {
    return await join();
  } catch (error) {
    if (parseHubErrorCode(error instanceof Error ? error.message : "") === "SESSION_CLOSED") {
      throw hubError("SESSION_NOT_FOUND", "いま参加できるイベントはありません");
    }
    throw error;
  }
}

/**
 * ログイン済みの参加者が、ポータル公開中のセッションに入る。
 * メンバーIDと表示名は呼び出し側(認証済みのトークン)から受け取り、クライアントの申告は使わない。
 */
export async function joinPortal(
  deps: ServiceDeps,
  args: JoinPortalArgs,
  member: { id: string; name: string }
): Promise<JoinResult> {
  const summary = await findPortalSession(deps);
  if (!summary) throw hubError("SESSION_NOT_FOUND", "いま参加できるイベントはありません");
  return orNoPortalSession(() =>
    deps.withLock(sessionLock(summary.id), LOCK_TIMEOUT_MS, () =>
      engine.joinParticipant(
        engineDeps(deps, summary.id),
        { deviceId: args.deviceId, token: args.token },
        { memberId: member.id, label: member.name }
      )
    )
  );
}

/** 差分の取得。読み取りだけなのでロックは取らない(取ると全端末のポーリングが直列になる)。 */
export async function poll(deps: ServiceDeps, args: Parameters<typeof engine.poll>[1]) {
  // 読み取りのみ(在席の書き込みはロック不要)。ロックを取ると全クライアントのポーリングが直列化する。
  return engine.poll(engineDeps(deps, args.sessionId), args);
}

/** コマンドを発行する。同じセッションへの書き込みは、ロックで直列にする。 */
export async function issueCommand(deps: ServiceDeps, args: Parameters<typeof engine.issueCommand>[1]) {
  return deps.withLock(sessionLock(args.sessionId), LOCK_TIMEOUT_MS, () =>
    engine.issueCommand(engineDeps(deps, args.sessionId), args)
  );
}

/** ホストが状態を公開する。同じセッションへの書き込みは、ロックで直列にする。 */
export async function publishState(deps: ServiceDeps, args: Parameters<typeof engine.publishState>[1]) {
  return deps.withLock(sessionLock(args.sessionId), LOCK_TIMEOUT_MS, () =>
    engine.publishState(engineDeps(deps, args.sessionId), args)
  );
}

/** ホストが回答の受付を始める。同じセッションへの書き込みは、ロックで直列にする。 */
export async function openRound(deps: ServiceDeps, args: Parameters<typeof engine.openRound>[1]) {
  return deps.withLock(sessionLock(args.sessionId), LOCK_TIMEOUT_MS, () =>
    engine.openRound(engineDeps(deps, args.sessionId), args)
  );
}

/** 回答の受付を締め切る。同じセッションへの書き込みは、ロックで直列にする。 */
export async function closeRound(deps: ServiceDeps, args: Parameters<typeof engine.closeRound>[1]) {
  return deps.withLock(sessionLock(args.sessionId), LOCK_TIMEOUT_MS, () =>
    engine.closeRound(engineDeps(deps, args.sessionId), args)
  );
}

/** 締め切った回答を破棄する(やり直し)。同じセッションへの書き込みは、ロックで直列にする。 */
export async function discardRound(deps: ServiceDeps, args: Parameters<typeof engine.discardRound>[1]) {
  return deps.withLock(sessionLock(args.sessionId), LOCK_TIMEOUT_MS, () =>
    engine.discardRound(engineDeps(deps, args.sessionId), args)
  );
}

/** 回答は配列の読み書きなので、同一セッション内でロックして先着判定と件数を正しく保つ。 */
export async function submitAnswer(deps: ServiceDeps, args: Parameters<typeof engine.submitAnswer>[1]) {
  return deps.withLock(sessionLock(args.sessionId), LOCK_TIMEOUT_MS, () =>
    engine.submitAnswer(engineDeps(deps, args.sessionId), args)
  );
}

/** 回答の取り消し。回答の書き込みと同じく、同一セッション内でロックする。 */
export async function removeAnswer(deps: ServiceDeps, args: Parameters<typeof engine.removeAnswer>[1]) {
  return deps.withLock(sessionLock(args.sessionId), LOCK_TIMEOUT_MS, () =>
    engine.removeAnswer(engineDeps(deps, args.sessionId), args)
  );
}

/** 回答の一覧を取得する(読み取りだけなのでロックは取らない)。 */
export async function getAnswers(deps: ServiceDeps, args: Parameters<typeof engine.getAnswers>[1]) {
  return engine.getAnswers(engineDeps(deps, args.sessionId), args);
}

/** 参加者名簿(ポータルから入室したメンバーのID)を取得する(読み取りだけなのでロックは取らない)。 */
export async function listParticipants(deps: ServiceDeps, args: Parameters<typeof engine.listParticipants>[1]) {
  return engine.listParticipants(engineDeps(deps, args.sessionId), args);
}
