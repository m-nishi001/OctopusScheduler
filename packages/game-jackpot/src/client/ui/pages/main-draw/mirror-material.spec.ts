import { describe, expect, it } from "vitest";
import { RehearsalDrawStore } from "@control/draw/rehearsal-draw-store";
import { readMirrorResult } from "./mirror-material";
import type { JackpotCue } from "@model/mirror-cue";

const members = [{ id: "m1", name: "一郎" }, { id: "m2", name: "二郎" }];
const prizes = [{ id: "p1", name: "景品", order: 1 }];
const cue = (patch: Partial<JackpotCue> = {}): JackpotCue => ({ screen: "s", demoDraw: false, drawId: "d1", take: 0, presses: 1, counts: null, round: 0, ...patch });

describe("readMirrorResult", () => {
  it("本番の抽選は、保存先の結果を抽選IDで読む(無ければ例外)", async () => {
    const store = new RehearsalDrawStore();
    await expect(readMirrorResult(store, cue(), members, prizes)).rejects.toThrow("見つかりません");
    await store.commit({ drawId: "d1", wonMember: members[1], wonPrize: prizes[0], isKakuhen: false, createdAt: 1 });
    expect((await readMirrorResult(store, cue(), members, prizes)).wonMember?.id).toBe("m2");
  });

  it("メモリだけの抽選は、合図の当選を使い、副ホストの置き場にも入れる(引き直しは置き換える)", async () => {
    const store = new RehearsalDrawStore();
    const preview = { memberId: "m1", prizeId: "p1", isKakuhen: false };
    await readMirrorResult(store, cue({ preview }), members, prizes);
    expect((await store.results()).map((r) => r.wonMember?.id)).toEqual(["m1"]);
    await readMirrorResult(store, cue({ preview: { ...preview, memberId: "m2" }, take: 1 }), members, prizes);
    expect((await store.results()).map((r) => r.wonMember?.id)).toEqual(["m2"]);
    await expect(readMirrorResult(store, cue({ preview: { ...preview, memberId: "zz" } }), members, prizes)).rejects.toThrow();
  });
});
