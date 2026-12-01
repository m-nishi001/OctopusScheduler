/**
 * 会場の音量(RoomState.data の `audio` 名前空間)。主ホストが保存して公開し(サーバーの記録が正)、
 * ホスト端末はこの公開された値だけを見て音に反映する。管理端末は、変えた項目だけを `media.volume` で送る。
 * 公開する大きさは約 90 バイト(`MAX_STATE_BYTES` の内数)。
 */
export const AUDIO_NS = "audio";

/** 音量の項目。master は全体、ほかは場内BGM(venue)・ゲーム画面BGM(screen)・効果音(effect)・動画(video)。 */
export const VOLUME_KEYS = ["master", "venue", "screen", "effect", "video"] as const;
export type VolumeKey = (typeof VOLUME_KEYS)[number];

/** 各項目は 0〜100 の整数。`muted` は全体の消音。 */
export type AudioVolumes = Record<VolumeKey, number> & { muted: boolean };

export const DEFAULT_AUDIO_VOLUMES: Readonly<AudioVolumes> = { master: 100, muted: false, venue: 100, screen: 100, effect: 100, video: 100 };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const toLevel = (v: number): number => Math.round(Math.max(0, Math.min(100, v)));

/** 変更する項目だけを取り出す。数は 0〜100 の整数に丸める。形が違う項目があるか、1つも無ければ null。 */
export function parseVolumePatch(value: unknown): Partial<AudioVolumes> | null {
  if (!isRecord(value)) return null;
  const patch: Partial<AudioVolumes> = {};
  for (const key of VOLUME_KEYS) {
    const level = value[key];
    if (level === undefined) continue;
    if (typeof level !== "number" || !Number.isFinite(level)) return null;
    patch[key] = toLevel(level);
  }
  if (value.muted !== undefined) {
    if (typeof value.muted !== "boolean") return null;
    patch.muted = value.muted;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

/** 公開された状態から、いまの音量を読む。無い・壊れている項目は既定値(100・消音なし)。 */
export function readAudioVolumes(data: Record<string, unknown> | null | undefined): AudioVolumes {
  const raw = data?.[AUDIO_NS];
  const volumes: AudioVolumes = { ...DEFAULT_AUDIO_VOLUMES };
  if (!isRecord(raw)) return volumes;
  for (const key of VOLUME_KEYS) {
    const level = raw[key];
    if (typeof level === "number" && Number.isFinite(level)) volumes[key] = toLevel(level);
  }
  if (typeof raw.muted === "boolean") volumes.muted = raw.muted;
  return volumes;
}
