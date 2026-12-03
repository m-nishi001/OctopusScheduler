import { container } from "tsyringe";
import { nextTick } from "vue";
import { START_LOCATION, type Router } from "vue-router";
import {
  HostAgent,
  PORTAL_EVENT_CLOSE_ENTRY,
  PORTAL_EVENT_END,
  PORTAL_EVENT_NS,
  isAllowedHostPath,
  readExpectedPath,
} from "@octopus/session-hub";
import { isGameFinishRoute, isGameRoute, toExecutePath } from "../router/execute-path";
import type { SoundSystem } from "@octopus/client-common/audio/sound-system";
import { AudioControl, SoundSystemToken } from "../media/audio";
import { EventReturn } from "./event-return";
import { registerEventHost } from "./event-host";
import { registerMirrorFollow } from "./mirror-follow";
import { registerMediaCommands } from "../media/host-media-commands";
import { registerMediaSyncPublisher } from "../media/media-sync-publisher";
import { registerPlaybackPublisher } from "../media/playback-publisher";
import { registerAudioVolumeSync } from "../media/audio-volume-sync";
import { prepareHostData } from "./prepare-host-data";
import { refreshHostData } from "./refresh-host-data";
import { buildSessionSlice } from "@model/session/host-ready";

/** 管理端末の `session.navigate` で受け取るペイロード。 */
interface NavigatePayload {
  path?: unknown;
}

/** ホスト自身が、管理端末から届いたときと同じ経路でイベントのコマンドを処理する。 */
async function dispatchEventCommand(agent: HostAgent, type: string): Promise<void> {
  await agent.router.dispatch({
    seq: 0,
    requestId: `game-finish-${type}`,
    game: PORTAL_EVENT_NS,
    type,
    payload: undefined,
    issuedBy: agent.connection.state.deviceId ?? "host",
    issuerRole: "host",
    atMs: Date.now(),
  });
}

/** ゲームの出入りで、場内BGMを止めて続きから再開するための部品(テストで差し替える)。 */
export interface HostAgentSetupDeps {
  sound: () => Pick<SoundSystem, "enterGame" | "leaveGame"> | null;
  eventReturn: EventReturn;
}

function defaultDeps(): HostAgentSetupDeps {
  return {
    sound: () => (container.isRegistered(SoundSystemToken) ? container.resolve<SoundSystem>(SoundSystemToken) : null),
    eventReturn: new EventReturn(),
  };
}

/**
 * ホスト端末のエージェントをアプリに組み込む。
 *   - 保存済みの入室情報があれば復帰する(リロード・誤操作からの自動復帰)
 *   - 管理端末からの画面遷移コマンド(`session.navigate`)を実行する。許可リスト外のパスは
 *     ホスト側で必ず拒否する(管理画面を投影画面に開かせない)
 *   - 管理端末の音楽・スクリーンの指示(`media.*`)を受け、ホストで再生・表示する。素材が変わった番号と再生の失敗は、状態 `media` として公開する
 *   - 管理端末のイベント開始/終了/中断(`event.*`)を受け、参加者ポータルに出すイベントを公開する(中断はロビーへ戻す)
 *   - ゲーム以外の画面からゲームの画面へ入るとき、開始前の画面を覚え、背景BGMを一時停止する。
 *     ゲームの終了画面からゲーム以外の画面(開始前の画面。無ければロビー)へ戻ったら、エントリー受付を締め切ってイベントを終了する(運営の手動操作を不要にする)。
 *     終了画面に入った時点では終了しない(クイズの順位発表はイベントとクイズの状態が生きている間に行う)
 *   - ゲームを出たら(終了画面を通らなくても)、BGMを止めた位置から再開し、覚えた画面は捨てる
 *   - expectedPath 付きのコマンドは、ホストの現在の画面と違えば破棄する(古い画面を見て押された主ボタンの取り違え防止)
 *   - 鳴っている曲を、状態 `playback` として公開する(曲が変わったときと、ホストとして入室したとき)
 *   - 公開された音量(状態 `audio`)を、音の中心に反映する
 *   - 画面遷移のたびに、いまの画面(`session.path`)を状態として公開する
 *   - サーバーの更新通知(`dataUpdated`)と管理端末の `session.refreshData` で、ホストのデータを取り込み直す(`refreshHostData`)
 *   - 副ホスト(読み取り専用のミラー)は、公開された画面に合わせて移る(`registerMirrorFollow`)。書き込みは HostAgent が止める
 */
export function setupHostAgent(router: Router, deps: HostAgentSetupDeps = defaultDeps()): HostAgent {
  const agent = container.resolve(HostAgent);
  // 最新化の準備状態(操作端末の開始ボタンが見る)。最新化から画面を開き終えるまでの間だけ false。画面(`session.path`)と同じ状態で公開する。
  // 開き終えるまで false にするのは、画面が変わる前に次の開始操作が届いて、順序が入れ替わるのを防ぐため。
  let busy = 0;
  const publishSession = () => {
    if (agent.active) void agent.publishSlice("session", buildSessionSlice(router.currentRoute.value.fullPath, busy === 0));
  };
  const whilePreparing = async <T>(work: () => Promise<T>): Promise<T> => {
    busy++;
    publishSession();
    try {
      return await work();
    } finally {
      busy--;
      publishSession();
    }
  };
  agent.setReturnPathSource(() => deps.eventReturn.take());

  // サーバーの「データが更新された」通知(WebSocket)で、該当カテゴリを取り込み直す(主ホスト・副ホストとも)
  agent.connection.subscribeDataUpdated((categories) => void refreshHostData(categories));

  // 副ホストの画面を主ホストに合わせる(副ホストでない間は何もしない)
  registerMirrorFollow(agent, router);

  // 管理端末が「見ていた画面」(expectedPath)を付けてきた操作は、ホストがもう別の画面なら破棄する。
  // 遅れて届いた主ボタンが、次の画面の操作として扱われて画面を飛ばすのを防ぐ。付いていない操作は従来どおり通す。
  agent.router.setGuard((command) => {
    const expected = readExpectedPath(command.payload);
    return expected === null || expected === router.currentRoute.value.fullPath;
  });

  // ゲームの画面へ移るときは、開く前に最新のデータを取り込む(復帰時の取り込みが続いていれば、それと同じ1回分を待つ)。
  // 管理端末の指示・直接URL・Enter のどれで移るときも通る。失敗しても本番は止めず、そのまま開く(失敗の表示と再試行は開始前の画面が持つ)。
  // 準備中(session.ready=false)は、画面を開き終える(afterEach)まで続ける。guard が終わった時点で戻すと、画面が変わる前に次の開始操作が届くため。
  const guarded = new WeakSet<object>(); // 準備中として数えた遷移(afterEach は、中断・上書きされた遷移でも1回呼ばれる)
  router.beforeResolve(async (to, from) => {
    if (!agent.active || !isGameRoute(to) || to.path === from.path) return;
    guarded.add(to);
    busy++;
    publishSession();
    try {
      const result = await prepareHostData();
      if (!result.ok) console.warn("最新データの取り込みに失敗したまま画面を開きます", result.errors);
    } catch (error) {
      console.warn("最新データの取り込みに失敗したまま画面を開きます", error);
    }
  });

  agent.router.register("session", async (command) => {
    if (command.type === "refreshData") {
      // 管理端末の［ホストを最新化］。全カテゴリを取り込み直す(主ホスト・副ホストとも)
      await refreshHostData();
      return;
    }
    if (command.type !== "navigate") return;
    const path = (command.payload as NavigatePayload | null)?.path;
    if (!isAllowedHostPath(path)) return;
    // ゲームの画面は /execute 配下に登録されている。/execute への振り替えはルーターが行う(execute-path.ts)。
    // router.resolve はリダイレクトを辿らないので、/execute への振り替えは自分で行ってから比べる。
    const target = router.resolve(toExecutePath(path)).fullPath;
    if (router.currentRoute.value.fullPath === target) return;
    // 最新データの取り込みは、下の router guard が行う(直接URLやEnterでの遷移も同じ経路を通る)。
    await router.push(path);
  }, null);

  // 参加者ポータルに出すイベント(管理端末の `event.start` / `event.end` / `event.abort`)
  registerEventHost(agent, {
    leaveToLobby: async () => {
      const lobby = agent.lobbyPath;
      if (!lobby) return;
      await router.push(lobby);
      await nextTick(); // 離れた画面の後片付け(タイマー・音・公開の取り下げ)が済むまで待つ
    },
  });

  // 管理端末の音楽・スクリーンの指示(`media.*`)。再生できなかったら、管理端末へ知らせる。
  // あわせて、ホストの素材の控えが変わったことを公開する(管理端末が一覧を読み直す)。
  const mediaSync = registerMediaSyncPublisher(agent);
  registerMediaCommands(agent, undefined, mediaSync.reportFailure);
  // ホストが実際に鳴らしている曲を、状態 `playback` として公開する(管理端末の「いま流れているもの」)。映っている画面は、下の `session.path` から導く。
  registerPlaybackPublisher(agent, () => container.resolve(AudioControl));
  // 会場の音量は、公開された状態 `audio` を見て反映する(反映する道はこれ1本)
  registerAudioVolumeSync(agent, () => (container.isRegistered(SoundSystemToken) ? container.resolve<SoundSystem>(SoundSystemToken) : null));

  router.afterEach((to, from) => {
    if (guarded.delete(to)) busy--;
    if (!agent.active) return; // プレビューなど、ホストとして接続していないときは何もしない
    void agent.publishSlice("session", buildSessionSlice(to.fullPath, busy === 0));
    const enteringGame = !isGameRoute(from) && isGameRoute(to);
    const leavingGame = isGameRoute(from) && !isGameRoute(to);
    if (enteringGame && from !== START_LOCATION) {
      deps.eventReturn.capture(from.fullPath);
      void deps.sound()?.enterGame();
    }
    if (leavingGame) {
      if (isGameFinishRoute(from)) {
        // 締切(エントリー者の一覧を保存)のあとにイベントを終了する。どちらも繰り返し実行しても安全。
        void dispatchEventCommand(agent, PORTAL_EVENT_CLOSE_ENTRY)
          .then(() => dispatchEventCommand(agent, PORTAL_EVENT_END))
          .catch((error) => console.warn("ゲーム終了時のイベント終了に失敗しました", error));
      }
      deps.eventReturn.clear();
      void deps.sound()?.leaveGame();
    }
  });

  // リロード後に自動でホストへ復帰したときも、各ゲームのデータを取り込み直す(失敗しても本番の進行は止めない)。
  if (agent.restore()) void whilePreparing(prepareHostData).catch((error) => console.warn("最新データの取り込みに失敗しました", error));
  return agent;
}
