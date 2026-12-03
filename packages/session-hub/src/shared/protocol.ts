/**
 * クライアント⇔サーバのやり取り(引数/応答)の型。transport(GASポーリング/WebSocket)に
 * 依らず同じ形を使う。
 */
import type {
  ClientInput,
  Command,
  DeviceRole,
  OperatorRole,
  PresenceView,
  RoomState,
  SessionInfo,
  SessionMeta,
  SessionMode,
  SessionSummary,
} from "./session-types";
import type { JackpotPlan } from "./results";
import type { DataCategory } from "./ws-protocol";

export interface CreateSessionArgs {
  name: string;
  mode?: SessionMode;
}

/** 管理データの更新を、進行中の全セッションの host / mirror / admin へ通知する(管理者のみ)。 */
export interface NotifyDataUpdatedArgs {
  categories: DataCategory[];
}

export interface NotifyDataUpdatedResult {
  /** 通知できたセッション(部屋)の数。 */
  notified: number;
}

export interface CloseSessionArgs {
  sessionId: string;
}

export interface JoinOperatorArgs {
  sessionId: string;
  role: OperatorRole;
  label: string;
  /** リロード復帰: 以前の deviceId を渡すと同じ端末として再接続する。 */
  deviceId?: string;
  /** host で、現在のホストが在席中でも引き継ぐ。 */
  takeover?: boolean;
}

export interface SetPortalSessionArgs {
  sessionId: string;
  /** true で参加者ポータルの入口にする(他のセッションの公開は外れる)。false で公開を止める。 */
  published: boolean;
}

/** クイズ1ラウンドの結果を保存する(管理者=ホストのみ)。`result` の形は shared/results.ts の QuizRoundResult。 */
export interface PutQuizResultArgs {
  sessionId: string;
  result: unknown;
}

/** ジャックポットの抽選状態(未公開の行を含む)を読む(管理者=ホストのみ)。 */
export interface GetJackpotStateArgs {
  sessionId: string;
}

/** 確変の予定を保存する。すでにあれば保存済みのものを返す(管理者=ホストのみ)。`plan` の形は JackpotPlanInput。 */
export interface EnsureJackpotPlanArgs {
  sessionId: string;
  plan: unknown;
}

/** ensureJackpotPlan の結果。plan は保存されている予定(今回の案か、先に保存されていたもの)。 */
export interface EnsureJackpotPlanResult {
  rev: number;
  plan: JackpotPlan;
}

/** 抽選結果を1件確定する(未公開で保存)。`draw` の形は JackpotDrawInput。矛盾があれば JACKPOT_CONFLICT。 */
export interface CommitJackpotDrawArgs {
  sessionId: string;
  draw: unknown;
}

/** commit 済みの抽選を公開する(ポータルに見せる)。何度呼んでも同じ結果。 */
export interface RevealJackpotDrawArgs {
  sessionId: string;
  drawId: string;
}

/** いまの当選者を以降の抽選から外し、同じ景品の当選者を置き換える(未公開に戻す)。`skip` の形は JackpotSkipInput。矛盾があれば JACKPOT_CONFLICT。 */
export interface SkipJackpotWinnerArgs {
  sessionId: string;
  skip: unknown;
}

/** 抽選の結果と予定を消す(クイズの結果は消さない)。 */
export interface ResetJackpotArgs {
  sessionId: string;
}

/** 保存した結果の更新番号。ホストが RoomState の `results` スライスで参加者へ知らせる。 */
export interface ResultsRevResult {
  rev: number;
}

export interface GetResultsArgs {
  sessionId: string;
}

/**
 * ログイン済みの参加者が、ポータル公開中のセッションに入る。
 * メンバーID・表示名はサーバーがログインのトークンから決める(クライアントの申告は受け取らない)。
 */
export interface JoinPortalArgs {
  /** リロード復帰用。同じメンバーの端末で、deviceId と token の両方が一致したときだけ復帰する。 */
  deviceId?: string;
  token?: string;
}

/** Worker が Durable Object に渡す、参加者の入室。表示名はログインのトークンから決めたもの。 */
export interface RoomJoinPortalArgs extends JoinPortalArgs {
  label: string;
}

export interface DeviceCredentials {
  sessionId: string;
  deviceId: string;
  token: string;
}

export interface JoinResult {
  session: SessionMeta;
  deviceId: string;
  token: string;
  role: DeviceRole;
  head: { seq: number; stateVersion: number };
  /** ホストの入室のときだけ: サーバーが記録しているいまの状態(未公開は null)。入り直したホストが、記録を引き継ぐのに使う。 */
  state?: RoomState | null;
}

export interface PollArgs extends DeviceCredentials {
  /** 受信済みの最後の seq。これより新しいコマンドを受け取る。 */
  sinceSeq: number;
  /** 手元の RoomState の version。違えば最新を返す。 */
  stateVersion: number;
  /** ホストが適用済みの最後の seq(ホストのみ)。 */
  ackSeq?: number;
}

export interface PollResult {
  /** 現在のセッション情報(リロード復帰直後の画面表示と、終了の検知に使う)。 */
  session: SessionInfo;
  serverTimeMs: number;
  head: { seq: number; stateVersion: number };
  commands: Command[];
  /** sinceSeq が古すぎてコマンドを取りこぼした。state を取り直して追従する。 */
  resync: boolean;
  /** stateVersion が手元と異なるときだけ入る。 */
  state: RoomState | null;
  presence: PresenceView;
  /** 運営端末(ホスト/管理)にだけ入る、回答ラウンドの進行(回答数など)。参加者・ラウンド無しは null。 */
  round: RoundSummary | null;
  /** 次回までの待ち時間(ms)。サーバが負荷と活動量から指示する。 */
  nextPollMs: number;
}

export interface IssueCommandArgs extends DeviceCredentials {
  requestId: string;
  game: string;
  type: string;
  payload?: unknown;
}

export interface IssueCommandResult {
  seq: number;
  /** 同じ requestId の再送で、新規発行ではなく既存の seq を返した。 */
  duplicate: boolean;
}

export interface PublishStateArgs extends DeviceCredentials {
  data: Record<string, unknown>;
  clientInput?: ClientInput[];
}

export interface PublishStateResult {
  version: number;
}

// ---- 回答ラウンド(クイズ等の「全員が一斉に1回答える」受付。締切はサーバ時刻で強制する) ----

export interface RoundOption {
  /** 選択肢の番号(1以上の整数)。参加者はこの番号で回答する。 */
  no: number;
  text: string;
}

/**
 * timed: 受付時間(durationMs)で自動で締まる。クイズなど、時間を競う一斉回答。選択肢は2個以上。
 * open : 運営が締め切るまで開き続ける。エントリー受付など。選択肢は1個から。durationMs は使わない。
 */
export type RoundMode = "timed" | "open";

export interface OpenRoundArgs extends DeviceCredentials {
  /** ラウンドの識別子(例: "quizId:live")。結果の取得に使う。 */
  key: string;
  options: RoundOption[];
  /** timed のとき必須（MIN_ROUND_DURATION_MS 〜 MAX_ROUND_DURATION_MS）。 */
  durationMs?: number;
  /** 省略時は timed。 */
  mode?: RoundMode;
}

export interface OpenRoundResult {
  key: string;
  /** 受付中か。同じ key の timed のラウンドが締切済みだったときは false(回答を残した締切済みのまま返る)。 */
  open: boolean;
  /** 締切時刻(サーバ時刻 ms)。ホストはこれを公開し、参加者の画面が残り時間を表示する。 */
  deadlineMs: number;
  serverNowMs: number;
}

export interface CloseRoundArgs extends DeviceCredentials {
  key: string;
}

export interface DiscardRoundArgs extends DeviceCredentials {
  key: string;
}

export interface DiscardRoundResult {
  /** 今回の呼び出しで破棄したか。該当するラウンドが無ければ false。 */
  discarded: boolean;
}

export interface SubmitAnswerArgs extends DeviceCredentials {
  key: string;
  no: number;
}

export interface SubmitAnswerResult {
  /** 実際に採用されている回答の番号。受付中は、今回送った番号(選び直しは最後のものが採用される)。 */
  no: number;
  /** 採用されている回答の時刻(サーバ時刻)。選び直すと新しくなる。 */
  atMs: number;
  /** 今回の送信で回答が変わらなかった(同じ選択の再送、または締切後に回答済みの内容を返した)。 */
  duplicate: boolean;
}

/** 回答(エントリー)の取り消し。ホスト/管理が、そのメンバーの回答を一覧から外す。 */
export interface RemoveAnswerArgs extends DeviceCredentials {
  key: string;
  /** 回答を外すメンバー(ログインから確定したメンバーID)。 */
  memberId: string;
}

export interface RemoveAnswerResult {
  /** 実際に外した(そのメンバーの回答があった)。無ければ false(取り消し済みの再送も成功)。 */
  removed: boolean;
}

export interface GetAnswersArgs extends DeviceCredentials {
  key: string;
}

export interface RoundAnswer {
  deviceId: string;
  /** 参加者が選んだメンバー。ゲストは null。 */
  memberId: string | null;
  label: string;
  no: number;
  /** 回答を受け付けたサーバ時刻(ms)。 */
  atMs: number;
}

export interface RoundSummary {
  key: string;
  open: boolean;
  openedAtMs: number;
  deadlineMs: number;
  answerCount: number;
  /** 回答が入る/選び直されるたびに増える。回答数が同じでも、一覧を取り直すきっかけになる。 */
  answerRev: number;
}

export interface GetAnswersResult {
  round: RoundSummary;
  answers: RoundAnswer[];
}

export type ListParticipantsArgs = DeviceCredentials;

export interface ListParticipantsResult {
  /** ポータルから入室したことのあるメンバーのID(入室した順。ホスト/管理の端末は含まない)。 */
  memberIds: string[];
}

export interface ListSessionsResult {
  sessions: SessionSummary[];
}
