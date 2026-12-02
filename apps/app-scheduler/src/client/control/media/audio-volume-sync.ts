import { readAudioVolumes, type HostAgent } from "@octopus/session-hub";
import type { SoundSystem } from "@octopus/client-common/audio/sound-system";

/**
 * ホスト(会場の画面)の端末が、ルーム状態の `audio`(会場の音量)を音の中心に反映する。反映する道はここ1本で、
 * 管理端末の指示も、リロード後の復元も、公開された状態を通る。状態が一度も公開されていない間は何もしない。
 */
export function registerAudioVolumeSync(
  agent: Pick<HostAgent, "connection">,
  /** 音の中心。ホストとして入室するまで取り出さない(ホストでない端末で、音の部品を作らないため)。 */
  getSound: () => Pick<SoundSystem, "setVolumeConfig"> | null
): () => void {
  let applied = "";
  return agent.connection.subscribe((state) => {
    // 管理端末と参加者の端末は、音を出さない
    if (state.role === null || state.role === "admin" || state.role === "client" || !state.roomState) return;
    const volumes = readAudioVolumes(state.roomState.data);
    const key = JSON.stringify(volumes);
    if (key === applied) return;
    const sound = getSound();
    if (!sound) return;
    applied = key;
    sound.setVolumeConfig(volumes);
  });
}
