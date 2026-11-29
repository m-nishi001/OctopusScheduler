import { computed, onScopeDispose, type Ref } from "vue";
import { container } from "tsyringe";
import { HostAgent, JACKPOT_NS } from "@octopus/session-hub";
import type { JackpotPublished } from "@octopus/session-hub";
import { JACKPOT_STOP_COMMAND, type JackpotStepPosition } from "@model/jackpot-host-state";
import { CryptoIdGenerator } from "@model/common/crypto-id-generator";

export interface JackpotAdvance {
  position: Readonly<Ref<JackpotStepPosition>>;
  run(): void;
}

export interface JackpotHostHandlers {
  /** 管理端末の「次へ」。本番画面の Enter キーと同じ進行。進められない画面では null。 */
  advance: JackpotAdvance | null;
  /** 管理端末の「前へ」。説明画面のスライドを1つ戻す。戻る操作が無い画面では渡さない。 */
  back?(): void;
  /** ルーレット/スロットを止める。管理端末、またはホストが許可した参加者から届く。 */
  stopRoulette(): void;
  /**
   * 管理端末の「この人を飛ばす(不在)」。`memberId` は、押した時点で管理端末が見ていた当選者(ホストの当選者と違えば、古い画面の操作なので無視する)。
   * 飛ばせない場面の画面(説明・デモ抽選など)では渡さない。
   */
  skipWinner?(memberId: string | null): void;
}

export interface JackpotHost {
  /** いまの抽選の状態を公開する。canStop の間だけ参加者のスマホに停止ボタンが出る。 */
  publish(state: JackpotPublished): void;
  /**
   * 進行のステップを実行し始めたときに呼ぶ。直前に公開した状態を、busy・止められない・参加者の操作なしで公開し直し、
   * 演出中に止める/進めるボタンが押せるまま残らないようにする。当選者・賞品は増やさない(ネタバレしない)。
   * まだ何も公開していなければ何もしない。
   */
  hold(): void;
}

export interface JackpotHostOptions {
  /**
   * 景品抽選で、当選した参加者が停止できるか(本抽選画面設定)。公開のたびに読むので、設定の変更はその場で効く。
   * false のときは参加者に停止ボタンを出さず、参加者からの stopRoulette も無視する。管理端末とホスト画面の Enter は変わらない。
   */
  participantStop?: () => boolean;
}

const NAMESPACE = JACKPOT_NS;

/**
 * 最後に公開した画面(インスタンス)。画面の切り替えで、古い画面の後片付けが新しい画面の公開を消さないよう、
 * 自分が最後に公開したときだけ公開を取り下げる。
 */
let owner: symbol | null = null;

/**
 * 本抽選画面(ホスト端末)で使う。セッションのホストとして接続している場合だけ、
 * 管理端末/参加者からの jackpot.* コマンドを受け付け、抽選の状態を公開する。
 * ホストとして接続していない端末(単独で動かしている場合)では何もしない。
 *
 * 必ずコンポーネントの setup() の同期実行中に呼ぶ(コンポーネントの破棄時に後片付けを登録するため)。
 */
export function useJackpotHost(handlers: JackpotHostHandlers, options: JackpotHostOptions = {}): JackpotHost {
  const participantStop = options.participantStop ?? (() => true);
  if (!container.isRegistered(HostAgent)) return { publish: () => undefined, hold: () => undefined };
  const agent = container.resolve(HostAgent);
  let canStop = false;
  let last: JackpotPublished | null = null;
  /** 受け付けた進行の操作の数(hold のたびに増える)。公開する状態に載せて、管理端末が受け付けられたかを確かめられるようにする。 */
  let acks = 0;
  const withAck = (state: JackpotPublished): JackpotPublished => (acks > 0 ? { ...state, ack: acks } : state);
  const self = Symbol("jackpot-host");
  /** 画面を離れた後。破棄された画面の進行が遅れて公開しても、次の画面の公開を上書きしない。 */
  let disposed = false;

  const screenInstanceId = container.resolve(CryptoIdGenerator).nextId();
  const { advance } = handlers;
  const stepped = advance && {
    nextStep: computed(() => ({ screenInstanceId, ...advance.position.value })),
    advance: () => advance.run()
  };

  const off = agent.router.register(NAMESPACE, (command) => {
    switch (command.type) {
      case "back":
        handlers.back?.();
        break;
      case "skipWinner":
        handlers.skipWinner?.(typeof (command.payload as { memberId?: unknown } | undefined)?.memberId === "string" ? (command.payload as { memberId: string }).memberId : null);
        break;
      case "stopRoulette":
        // 止められる場面でだけ受け付ける。参加者の押下が遅れて届いても、次の場面を誤って進めない。
        if (canStop && (command.issuerRole !== "client" || participantStop())) handlers.stopRoulette();
        break;
      default:
        break;
    }
  }, stepped);

  onScopeDispose(() => {
    disposed = true;
    off();
    // 別の画面が公開し直していたら(切り替えの順序が前後しても)、その公開を消さない
    if (owner !== null && owner !== self) return;
    owner = null;
    void agent.clearSlice(NAMESPACE);
  });

  return {
    publish(published) {
      if (disposed) return;
      const state = withAck(published);
      last = state;
      owner = self;
      if (state.page !== "main-draw") {
        canStop = false;
        void agent.publishSlice(NAMESPACE, state, []);
        return;
      }
      canStop = state.canStop;
      // メンバー抽選は管理者が進行する。景品抽選の停止は、当選した本人だけが送れる(宛先を当選者に絞る。管理者は常に可)。
      const winnerId = state.canStop && state.stage === "prize" && participantStop() ? state.memberId : null;
      void agent.publishSlice(NAMESPACE, state, winnerId ? [{ key: JACKPOT_STOP_COMMAND, memberIds: [winnerId] }] : []);
    },
    hold() {
      if (disposed || !last) return;
      canStop = false;
      acks++;
      last = withAck({ ...last, busy: true, canStop: false });
      void agent.publishSlice(NAMESPACE, last, []);
    }
  };
}
