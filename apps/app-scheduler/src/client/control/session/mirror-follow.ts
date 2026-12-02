import type { Router } from "vue-router";
import { isAllowedHostPath, lobbyPath, type HostAgent } from "@octopus/session-hub";

/** 副ホストで、ゲームの画面では効かせない入力。クリックの前の pointerdown は、音の制限の解除に使うので止めない。 */
const BLOCKED_EVENTS = ["keydown", "click"] as const;

/**
 * 副ホスト(読み取り専用のミラー)の画面を、主ホストの画面に合わせる。副ホストでない間は何もしない。
 *   - 主ホストが公開する画面(`session.path`)が変わったら、同じ画面へ移る(管理端末の指示・主ホストの操作・自動の遷移のどれでも)。
 *     主ホストがロビーなら、副ホスト用のロビー(`?mirror=1`)を出す。
 *   - 画面が自分で次へ進もうとしても(演出の終わりの自動遷移など)、主ホストがまだ進んでいなければ止める。
 *   - ゲームの画面では、キー操作とクリックを画面に届けない(この端末の操作で進行がずれないように)。
 * 戻り値は解除関数。
 */
export function registerMirrorFollow(agent: HostAgent, router: Router, target: Window = window): () => void {
  /** 主ホストの画面にあたる、この端末の画面。まだ分からなければ null。 */
  const primaryScreen = (): string | null => {
    const { roomState, session } = agent.connection.state;
    const path = (roomState?.data?.session as { path?: unknown } | undefined)?.path;
    if (!session || !isAllowedHostPath(path)) return null;
    return path === lobbyPath(session.id) ? `${path}?mirror=1` : path;
  };

  let followed: string | null = null;
  const unsubscribe = agent.connection.subscribe(() => {
    if (!agent.mirroring) {
      followed = null;
      return;
    }
    const path = primaryScreen();
    if (path === null || path === followed) return;
    followed = path;
    if (router.currentRoute.value.fullPath !== path) {
      void router.push(path).catch((error) => console.warn("[Mirror] failed to follow the primary host", error));
    }
  });

  const removeGuard = router.beforeEach((to, from) => {
    // 止めるのは、ゲームの画面から別のゲームの画面への遷移だけ。セッション一覧・副ホストのロビーとの行き来や、開き直しは自由
    if (!agent.mirroring || !isAllowedHostPath(from.fullPath) || !isAllowedHostPath(to.fullPath)) return true;
    const path = primaryScreen();
    return path === null || to.fullPath === path;
  });

  const block = (event: Event): void => {
    if (!agent.mirroring || !isAllowedHostPath(router.currentRoute.value.fullPath)) return;
    event.stopPropagation();
    event.preventDefault();
  };
  for (const type of BLOCKED_EVENTS) target.addEventListener(type, block, true);

  return () => {
    unsubscribe();
    removeGuard();
    for (const type of BLOCKED_EVENTS) target.removeEventListener(type, block, true);
  };
}
