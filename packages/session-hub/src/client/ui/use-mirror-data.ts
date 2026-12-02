import { computed, type ComputedRef } from "vue";
import { container } from "tsyringe";
import { HostAgent } from "../model/host-agent";
import { useConnectionState } from "./use-session-connection";

/**
 * 副ホストの画面で使う。主ホストが公開した状態(RoomState.data)を返す。画面は、これに合わせて自分の表示を進める。
 * 副ホストでない端末(主ホスト・プレビュー)では null。必ず setup() の同期実行中に呼ぶ。
 */
export function useMirrorData(): ComputedRef<Record<string, unknown> | null> | null {
  if (!container.isRegistered(HostAgent)) return null;
  const agent = container.resolve(HostAgent);
  if (!agent.mirroring) return null;
  const state = useConnectionState(agent.connection);
  return computed(() => state.value.roomState?.data ?? null);
}
