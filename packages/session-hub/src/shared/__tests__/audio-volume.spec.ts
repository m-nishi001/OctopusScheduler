import { describe, expect, it } from "vitest";
import { AUDIO_NS, DEFAULT_AUDIO_VOLUMES, parseVolumePatch, readAudioVolumes } from "../audio-volume";

describe("parseVolumePatch", () => {
  it("変える項目だけを取り出し、0〜100 の整数に丸める(余分な項目は捨てる)", () => {
    expect(parseVolumePatch({ master: 150, venue: -3, effect: 40.4, muted: true, x: 1 })).toEqual({ master: 100, venue: 0, effect: 40, muted: true });
  });

  it("形が違う項目がある・1つも無いときは null", () => {
    for (const value of [null, 3, [], {}, { x: 1 }, { master: "50" }, { master: Number.NaN }, { muted: 1 }]) {
      expect(parseVolumePatch(value)).toBeNull();
    }
  });
});

describe("readAudioVolumes", () => {
  it("公開が無ければ既定値", () => {
    expect(readAudioVolumes(null)).toEqual(DEFAULT_AUDIO_VOLUMES);
    expect(readAudioVolumes({ [AUDIO_NS]: "x" })).toEqual(DEFAULT_AUDIO_VOLUMES);
  });

  it("壊れた項目だけ既定値にする", () => {
    expect(readAudioVolumes({ [AUDIO_NS]: { master: 30, venue: "?", muted: true } })).toEqual({ ...DEFAULT_AUDIO_VOLUMES, master: 30, muted: true });
  });
});
