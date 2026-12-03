/**
 * セッション操作の実行基盤(バックエンド)の抽象。
 *
 * エンドポイント(認可・入出力)は基盤に依存せず、このインターフェースだけを呼ぶ。
 *   - 既定(GAS / ローカル): KV + ロックで実装(createKvBackend)。クライアントはポーリング。
 *   - Cloudflare: セッション1件を1つの Durable Object が担当(直列実行・WebSocket で push)。
 *     Worker 起動時に ISessionHubBackendToken へ登録して差し替える。
 */
import type {
  CloseRoundArgs,
  DiscardRoundArgs,
  DiscardRoundResult,
  GetAnswersArgs,
  GetAnswersResult,
  ListParticipantsArgs,
  ListParticipantsResult,
  OpenRoundArgs,
  OpenRoundResult,
  RemoveAnswerArgs,
  RemoveAnswerResult,
  RoundSummary,
  SubmitAnswerArgs,
  SubmitAnswerResult,
  CloseSessionArgs,
  NotifyDataUpdatedArgs,
  NotifyDataUpdatedResult,
  CreateSessionArgs,
  IssueCommandArgs,
  IssueCommandResult,
  JoinOperatorArgs,
  JoinPortalArgs,
  JoinResult,
  PollArgs,
  PollResult,
  PublishStateArgs,
  PublishStateResult,
  SetPortalSessionArgs,
} from "../shared/protocol";
import type { SessionMeta, SessionSummary } from "../shared/session-types";
import * as service from "./engine/session-service";
import type { ServiceDeps } from "./engine/session-service";

export interface SessionHubBackend {
  createSession(args: CreateSessionArgs, ownerMemberId: string): Promise<SessionMeta>;
  listSessions(): Promise<SessionSummary[]>;
  closeSession(args: CloseSessionArgs): Promise<void>;
  /** 管理データの更新を進行中セッションの host/mirror/admin へ通知する。GAS(KV)は push 手段が無いため何もしない。 */
  notifyDataUpdated(args: NotifyDataUpdatedArgs): Promise<NotifyDataUpdatedResult>;
  joinOperator(args: JoinOperatorArgs, memberId: string): Promise<JoinResult>;
  setPortalSession(args: SetPortalSessionArgs): Promise<void>;
  /** ログイン済みの参加者がポータル公開中のセッションに入る。member は認証済みのメンバー。 */
  joinPortal(args: JoinPortalArgs, member: { id: string; name: string }): Promise<JoinResult>;
  poll(args: PollArgs): Promise<PollResult>;
  issueCommand(args: IssueCommandArgs): Promise<IssueCommandResult>;
  publishState(args: PublishStateArgs): Promise<PublishStateResult>;
  openRound(args: OpenRoundArgs): Promise<OpenRoundResult>;
  closeRound(args: CloseRoundArgs): Promise<RoundSummary>;
  discardRound(args: DiscardRoundArgs): Promise<DiscardRoundResult>;
  submitAnswer(args: SubmitAnswerArgs): Promise<SubmitAnswerResult>;
  removeAnswer(args: RemoveAnswerArgs): Promise<RemoveAnswerResult>;
  getAnswers(args: GetAnswersArgs): Promise<GetAnswersResult>;
  listParticipants(args: ListParticipantsArgs): Promise<ListParticipantsResult>;
}

export const ISessionHubBackendToken = Symbol("ISessionHubBackend");

/** KV + ロックによる既定のバックエンド。 */
export function createKvBackend(deps: ServiceDeps): SessionHubBackend {
  return {
    createSession: (args, owner) => service.createSession(deps, args, owner),
    listSessions: () => service.listSessions(deps),
    closeSession: (args) => service.closeSession(deps, args),
    notifyDataUpdated: async () => ({ notified: 0 }),
    joinOperator: (args, memberId) => service.joinOperator(deps, args, memberId),
    setPortalSession: (args) => service.setPortalSession(deps, args),
    joinPortal: (args, member) => service.joinPortal(deps, args, member),
    poll: (args) => service.poll(deps, args),
    issueCommand: (args) => service.issueCommand(deps, args),
    publishState: (args) => service.publishState(deps, args),
    openRound: (args) => service.openRound(deps, args),
    closeRound: (args) => service.closeRound(deps, args),
    discardRound: (args) => service.discardRound(deps, args),
    submitAnswer: (args) => service.submitAnswer(deps, args),
    removeAnswer: (args) => service.removeAnswer(deps, args),
    getAnswers: (args) => service.getAnswers(deps, args),
    listParticipants: (args) => service.listParticipants(deps, args),
  };
}
