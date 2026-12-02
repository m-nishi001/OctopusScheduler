import { computed, shallowRef } from "vue";
import { container } from "tsyringe";
import { usePull } from "@octopus/composables/use-pull";
import { AssetRepository } from "@model/asset/asset-repository";
import { AppEventRepository } from "@model/app-event/app-event-repository";

/** 素材の控え(一覧と中身)と、予定イベントのキャッシュを、サーバーの最新にする。サーバーには書かない。 */
async function pullAdminData(): Promise<void> {
  // 予定イベントの取得の失敗は、refresh が握りつぶす(次の周期で取り直す)
  await Promise.all([container.resolve(AssetRepository).pull(), container.resolve(AppEventRepository).refresh()]);
}

const running = shallowRef<ReturnType<typeof usePull> | null>(null);

/**
 * 管理者としてログインしている間の、定期の取り込みを始める(すでに動いていれば何もしない)。
 * どの画面にいても続くように、`App.vue` が呼ぶ(画面の中で呼ぶと、その画面が外れたときに止まる)。
 */
export function startAdminPull(): void {
  running.value ??= usePull(pullAdminData);
}

/** 定期の取り込みを止める(ログアウトしたとき)。 */
export function stopAdminPull(): void {
  running.value?.cleanup();
  running.value = null;
}

/** 取り込みの状態(各画面が読む)。始まっていなければ、失敗していない扱い。 */
export function useAdminPull() {
  return {
    failed: computed(() => running.value?.failed.value ?? false),
    retry: async () => running.value?.retry(),
  };
}
