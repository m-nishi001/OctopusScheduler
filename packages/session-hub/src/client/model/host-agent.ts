import { RESULTS_NAMESPACE } from "../../shared/results";
import type { JackpotDrawInput, JackpotSkipInput, JackpotPlan, JackpotPlanInput, JackpotState, QuizRoundResult } from "../../shared/results";
import { lobbyPath } from "../../shared/host-navigation";
import { PORTAL_EVENT_NS, readPortalEvent } from "../../shared/portal-event";
import { NEXT_STEPS_KEY } from "../../shared/next-step";
import { AUDIO_NS, readAudioVolumes, type AudioVolumes } from "../../shared/audio-volume";
import { HostCommandRouter } from "./host-command-router";
import type { ClientInput, Command } from "../../shared/session-types";
import type { ListParticipantsResult } from "../../shared/protocol";
import type { SessionConnection } from "./session-connection";

/** 副ホストが主ホストと同じように適用するコマンドの名前空間(音楽とスクリーンの指示)。 */
const MIRRORED_COMMAND_GAME = "media";
/** 副ホストも適用する、データ最新化の指示(`session.refreshData`)。画面遷移など他の `session` コマンドは適用しない。 */
const isMirroredCommand = (command: Command): boolean =>
  command.game === MIRRORED_COMMAND_GAME || (command.game === "session" && command.type === "refreshData");

/**
 * ホスト端末(主ホストと副ホスト)のアプリ全体で1つだけ動く「エージェント」。
 *
 * ホストは演出のため画面を次々に遷移するが、セッションとの接続(購読・コマンド適用・
 * 状態公開)はその間も途切れてはいけない。そのため接続は画面(ページ)ではなくこの
 * エージェントが持ち、アプリ起動時に保存済みの入室情報から復帰する。
 *
 * 公開する状態(RoomState)は名前空間ごとの「スライス」の集合。各機能(session / jackpot / quiz ...)
 * が自分のスライスだけを更新し、エージェントがまとめて1つの RoomState として公開する。
 *
 * 副ホスト(`isPrimary === false`)は読み取り専用のミラー。サーバーへの書き込みはすべて何もしない。画面は主ホストが公開した
 * 状態に合わせて動かし、コマンドは音楽・スクリーン(`media`)とデータ最新化(`session.refreshData`)だけを適用する(ほかは主ホストが処理して状態に反映する)。
 */
export class HostAgent {
  readonly router = new HostCommandRouter(
    () => void this.flush(),
    (command) => !this.mirroring || isMirroredCommand(command)
  );

  private readonly slices: Record<string, unknown> = {};
  private readonly clientInputs = new Map<string, ClientInput[]>();
  private wasConnected = false;

  constructor(readonly connection: SessionConnection) {
    connection.onCommand((command) => this.router.dispatch(command));
    // 入室(新規・引き継ぎ・再接続)のたびに、手元の最新状態を公開し直す。
    connection.subscribe((state) => {
      // ホストでなくなったら(退室・引き継がれ・終了)、手元の音量は捨てる(次に入ったときはサーバーの記録を使う)
      if (state.phase === "idle" || state.phase === "replaced" || state.phase === "ended" || state.phase === "unauthorized") delete this.slices[AUDIO_NS];
      const connected = state.phase === "connected" && state.role === "host";
      if (connected && !this.wasConnected) {
        // 音量はサーバーの記録が正。公開し直す(下の flush)前に引き継ぎ、リロードしても戻るようにする
        const saved = state.roomState?.data[AUDIO_NS];
        if (saved !== undefined) this.slices[AUDIO_NS] ??= saved;
        void this.flush();
        void this.restoreResultsRev();
      }
      this.wasConnected = connected;
    });
  }

  /** アプリ起動時に呼ぶ。保存済みのホスト(主・副)の入室情報があれば復帰する。 */
  restore(): boolean {
    if (this.connection.state.phase !== "idle") return true;
    return this.connection.resume("host") || this.connection.resume("mirror");
  }

  /** 会場に映すホスト(主ホストか副ホスト)として接続しているか。 */
  get active(): boolean {
    const { phase, role } = this.connection.state;
    return (role === "host" || role === "mirror") && phase !== "idle" && phase !== "ended" && phase !== "unauthorized" && phase !== "replaced";
  }

  /** 主ホストか。サーバーへの書き込みは主ホストだけが行う。 */
  get isPrimary(): boolean {
    return this.connection.state.role === "host";
  }

  /** 副ホストとして接続しているか。 */
  get mirroring(): boolean {
    return this.active && !this.isPrimary;
  }

  /** 書き込んでよい状態(主ホストとして接続中)か。 */
  private get writable(): boolean {
    return this.active && this.isPrimary;
  }

  /** いま発生中のイベントのID。イベントが無ければ null。クイズの回答ラウンドをイベントごとに分けるのに使う。 */
  get eventId(): string | null {
    const data = this.mirroring ? this.connection.state.roomState?.data : { [PORTAL_EVENT_NS]: this.slices[PORTAL_EVENT_NS] };
    return readPortalEvent(data)?.id ?? null;
  }

  /**
   * ホストとして接続中なら、このセッションのロビー画面のパス。ゲームの終了後はここへ戻る
   * (管理画面などホストが開いてはいけない画面へ出ないようにするため)。ホストでなければ null。
   */
  get lobbyPath(): string | null {
    const session = this.connection.state.session;
    return this.active && session ? lobbyPath(session.id) : null;
  }

  private abortingNow = false;

  /** イベントの中断で、ゲームの画面を離れている最中か。画面の後片付けは、これを見て新しい通信を始めない。 */
  get aborting(): boolean {
    return this.abortingNow;
  }

  /** `leave`(ゲームの画面を離れる処理)の間だけ、中断中の印(`aborting`)を立てる。失敗しても印は戻す。 */
  async whileAborting(leave: () => Promise<void>): Promise<void> {
    this.abortingNow = true;
    try {
      await leave();
    } finally {
      this.abortingNow = false;
    }
  }

  private returnSource: (() => string | null) | null = null;

  /** ゲーム開始前の画面のパスを返す関数を登録する(無ければ null を返す)。アプリ側が設定する。 */
  setReturnPathSource(source: (() => string | null) | null): void {
    this.returnSource = source;
  }

  /**
   * ゲームの終了後に戻る画面のパス。開始前の画面が覚えられていればそこ、無ければロビー。
   * ホストでなければ null(プレビューなど)。
   */
  get returnPath(): string | null {
    const lobby = this.lobbyPath;
    return lobby === null ? null : (this.returnSource?.() ?? lobby);
  }

  /**
   * 名前空間 `ns` の状態を更新して公開する。`clientInput` はその名前空間で
   * 参加者から受け付ける操作(key は "game.type"。memberIds で宛先のメンバーに絞れる)。省略時は変更しない。
   */
  publishSlice(ns: string, data: unknown, clientInput?: ClientInput[]): Promise<void> {
    this.slices[ns] = data;
    if (clientInput) this.clientInputs.set(ns, clientInput);
    return this.flush();
  }

  /** 会場の音量を、変える項目だけ重ねて公開する(`audio` 名前空間)。値が変わらなければ公開しない。 */
  updateAudioVolumes(patch: Partial<AudioVolumes>): Promise<void> {
    // 副ホストも同じ `media.volume` を受け取るが、音量は主ホストが公開した状態から反映する
    if (this.mirroring) return Promise.resolve();
    const current = readAudioVolumes(this.slices);
    const next: AudioVolumes = { ...current, ...patch };
    if (AUDIO_NS in this.slices && JSON.stringify(next) === JSON.stringify(current)) return Promise.resolve();
    return this.publishSlice(AUDIO_NS, next);
  }

  /**
   * クイズ1ラウンドの結果を保存し、更新番号(rev)を参加者へ知らせる。
   * 結果そのものは R2 に置き、DO には `{ rev }` だけを載せる(参加者はそれを見て取り直す)。
   */
  async recordQuizResult(result: QuizRoundResult): Promise<void> {
    if (!this.writable) return;
    this.publishResultsRev(await this.connection.putQuizResult(result));
  }

  /** このセッションにポータルから入室したメンバーのID一覧(自動エントリー・抽選の対象)。 */
  listParticipants(): Promise<ListParticipantsResult> {
    return this.connection.listParticipants();
  }

  /** 抽選の状態(未公開の行を含む)を読む。 */
  getJackpotState(): Promise<JackpotState> {
    return this.connection.getJackpotState();
  }

  /** 確変の予定を、まだ無ければ保存する。返るのは保存されている予定。 */
  ensureJackpotPlan(plan: JackpotPlanInput): Promise<JackpotPlan> {
    if (this.mirroring) return Promise.resolve({ ...plan, createdAtMs: Date.now() });
    return this.connection.ensureJackpotPlan(plan);
  }

  /** 抽選結果を未公開で確定する(参加者には見えないので通知しない)。矛盾すれば JACKPOT_CONFLICT。 */
  async commitJackpotDraw(draw: JackpotDrawInput): Promise<void> {
    if (!this.writable) return;
    await this.connection.commitJackpotDraw(draw);
  }

  /** 確定済みの抽選を公開し、参加者へ知らせる。 */
  async revealJackpotDraw(drawId: string): Promise<void> {
    if (!this.writable) return;
    this.publishResultsRev(await this.connection.revealJackpotDraw(drawId));
  }

  /** いまの当選者を以降の抽選から外し、同じ抽選の当選者を置き換える(未公開に戻る)。参加者へ知らせる。矛盾すれば JACKPOT_CONFLICT。 */
  async skipJackpotWinner(skip: JackpotSkipInput): Promise<void> {
    if (!this.writable) return;
    this.publishResultsRev(await this.connection.skipJackpotWinner(skip));
  }

  /** 抽選の結果と確変の予定を消し、参加者へ知らせる。 */
  async resetJackpot(): Promise<void> {
    if (!this.writable) return;
    this.publishResultsRev(await this.connection.resetJackpot());
  }

  /**
   * ホストの再読み込み・引き継ぎ後は、公開していた rev が消えている。保存済みの結果から rev を取り直して公開し直す
   * (結果が1件も無ければ何も公開しない)。
   */
  async restoreResultsRev(): Promise<void> {
    try {
      const { rev } = await this.connection.getResults();
      if (rev > 0 && this.writable) this.publishResultsRev(rev);
    } catch {
      // 結果が読めなくても、ホストの進行は止めない(次に結果を保存したときに公開される)
    }
  }

  private publishResultsRev(rev: number): void {
    void this.publishSlice(RESULTS_NAMESPACE, { rev });
  }

  /** 名前空間を状態から外す(画面を離れたとき)。受付中の参加者入力も閉じる。 */
  clearSlice(ns: string): Promise<void> {
    delete this.slices[ns];
    this.clientInputs.delete(ns);
    return this.flush();
  }

  private flush(): Promise<void> {
    // 副ホストは公開しない。復帰中(最初の取得の前)も公開しない: サーバーの記録を読む前に上書きしないため。接続できた時点でまとめて公開する
    if (!this.writable || this.connection.state.phase === "joining") return Promise.resolve();
    const clientInput = [...this.clientInputs.values()].flat();
    const nextSteps = this.router.nextSteps();
    const data = Object.keys(nextSteps).length > 0 ? { ...this.slices, [NEXT_STEPS_KEY]: nextSteps } : { ...this.slices };
    return this.connection.publish(data, clientInput).catch(() => undefined);
  }
}
