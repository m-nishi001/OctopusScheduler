import type { HostAgent } from "@octopus/session-hub";
import { eventBus } from "@octopus/client-common/events/event-bus";
import { ASSET_RECORD_KIND } from "@model/asset/asset-repository";
import { MEDIA_NS } from "@model/media/media-command";
import type { HostMediaSlice } from "@model/media/media-catalog";

/**
 * ホストの素材の控えが変わったことと、直近の再生の失敗を、ルーム状態の `media` に公開する
 * (管理端末は番号 `rev` が変わったら、サーバーの一覧を読み直す)。
 * 公開するのは、ホストとして入室したとき(前のホストが公開していた分を、必ず上書きする)、素材の控えが変わったとき、再生に失敗したとき。
 * `rev` は入室のたびに現在時刻から始める(ホストが替わっても、前のホストの番号と重ならない)。
 */
export function registerMediaSyncPublisher(
  agent: Pick<HostAgent, "active" | "connection" | "publishSlice">,
  now: () => number = Date.now
): { reportFailure(assetId: string): void; dispose(): void } {
  let rev = 0;
  let lastError: HostMediaSlice["lastError"];

  const publish = (): void => {
    if (!agent.active) return;
    rev += 1;
    const slice: HostMediaSlice = { rev, ...(lastError ? { lastError } : {}) };
    void agent.publishSlice(MEDIA_NS, slice);
  };

  let wasHost = false;
  const unsubscribe = agent.connection.subscribe((state) => {
    const isHost = state.phase === "connected" && state.role === "host";
    if (isHost && !wasHost) {
      rev = now();
      publish();
    }
    wasHost = isHost;
  });
  const onRecordsChanged = ({ kind }: { kind: string }) => {
    if (kind === ASSET_RECORD_KIND) publish();
  };
  eventBus.on("records:changed", onRecordsChanged);

  return {
    reportFailure(assetId) {
      lastError = { assetId, at: now() };
      publish();
    },
    dispose() {
      unsubscribe();
      eventBus.off("records:changed", onRecordsChanged);
    },
  };
}
