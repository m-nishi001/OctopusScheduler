import "reflect-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { container } from "tsyringe";
import { JackpotRepository } from "@model/jackpot-repository";
import { ScreenSettingsService } from "@control/screen-config/screen-settings-service";
import { FakeSoundBackend } from "@octopus/client-common/audio/fake-sound-backend";
import { SoundSystem } from "@octopus/client-common/audio/sound-system";
import { createTestContext } from "./draw-context.test-helper";
import { kakuhenPrizeSteps } from "./kakuhen-session";
import { useLotteryBgm } from "./use-lottery-bgm";

// 確変の景品抽選を、本物の抽選BGM(useLotteryBgm)と音の中心(SoundSystem)で最後まで進め、
// ルーレットが回っている各時点で「実際に何が鳴っているか」を見る(呼び出しの回数は見ない)
const sound = vi.hoisted(() => ({ system: null as unknown as SoundSystem }));
vi.mock("@octopus/composables/use-sound", () => ({ useSound: () => sound.system }));

const SAMPLE_MS = 100;
/** 設定と素材の読み込みにかかる時間(実際の端末の保存先の読み込み・デコードの代わり)。 */
const LOAD_MS = 300;

type Phase = "dummy-full" | "dummy-decel" | "final-full" | "final-decel";

describe("確変の景品抽選で、回転中に鳴っているBGM", () => {
  let backend: FakeSoundBackend;
  beforeEach(() => {
    vi.useFakeTimers();
    backend = new FakeSoundBackend();
    sound.system = new SoundSystem(backend);
    const later = <T>(value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), LOAD_MS));
    container.clearInstances();
    container.registerInstance(ScreenSettingsService, { fetchScreenSetting: () => later({ prizeLotteryBgms: ["lottery.mp3"] }) } as unknown as ScreenSettingsService);
    container.registerInstance(JackpotRepository, { blobOf: () => later(new Blob(["x"])) } as unknown as JackpotRepository);
  });
  afterEach(() => vi.useRealTimers());

  /** 確変の景品抽選を通しで進め、回転の区間ごとに `SAMPLE_MS` おきの「鳴っている曲」を返す。 */
  async function run(bgms: { bgm1: string; bgm2: string }) {
    const winner = { id: "p1", name: "p1", order: 1, image: "img1", image2: "img2", winningImage1: "win1", winningImage2: "win2", ...bgms };
    const ctx = createTestContext({ sound: sound.system, loadBgmBlob: async () => new Blob(["y"]), prizeLotteryBgm: useLotteryBgm("prizeLotteryBgms") });
    ctx.prizes.value = [winner, { id: "p2", name: "p2", order: 2 }];
    ctx.prizeRes.value = { winnerPrizeId: "p1", dummyWinnerPrizeId: null, dummyPrizeIds: ["p2"], drawId: "d1" } as any;
    ctx.result.value = { wonPrize: winner, wonMember: { id: "m1" } } as any;

    const heard: Record<Phase, Array<string | null>> = { "dummy-full": [], "dummy-decel": [], "final-full": [], "final-decel": [] };
    let phase: Phase | null = null;
    let spins = 0;
    const playing = () => sound.system.screen.state.tracks.find((t) => t.status === "playing")?.key ?? null;
    const sampler = setInterval(() => phase && heard[phase].push(playing()), SAMPLE_MS);
    ctx.prizeAnim.value.startSpin = vi.fn(() => {
      phase = spins++ === 0 ? "dummy-full" : "final-full";
    });
    ctx.prizeAnim.value.stopSpin = vi.fn(async (sec: number) => {
      phase = spins === 1 ? "dummy-decel" : "final-decel";
      await new Promise((resolve) => setTimeout(resolve, sec * 1000));
      phase = null;
    });

    for (const s of kakuhenPrizeSteps(ctx)) {
      const done = s.run();
      await vi.advanceTimersByTimeAsync(s.pause ? 3000 : 0); // 操作待ち: ダミーの回転は、操作があるまで続く
      let finished = false;
      void done.then(() => (finished = true));
      while (!finished) await vi.advanceTimersByTimeAsync(SAMPLE_MS);
    }
    clearInterval(sampler);
    return { heard, plays: () => backend.calls.filter((c) => c.startsWith("play:")).length };
  }

  it("当選BGMがあるとき: 利用者が止めるダミーは景品抽選BGM → 当選BGM。操作なしの2回目は、回り始めから確変の当選BGMが1回の再生で鳴り続ける", async () => {
    const { heard, plays } = await run({ bgm1: "dummy.mp3", bgm2: "win.mp3" });

    expect(heard["dummy-full"].slice(-5)).toEqual(Array(5).fill("lottery.mp3"));
    expect(heard["dummy-decel"].slice(0, 4)).toEqual(Array(4).fill("dummy.mp3"));
    // 全速の回転(約1秒)の始めから終わりまで鳴っている
    expect(heard["final-full"].length).toBeGreaterThanOrEqual(9);
    expect(heard["final-full"]).toEqual(heard["final-full"].map(() => "win.mp3"));
    // 減速の始めから、当選BGMのフェードが始まるまで(既定4秒の停止のうち 2.5 秒)。そのあとは消える(止まった後は無音)
    expect(heard["final-decel"].slice(0, 24)).toEqual(Array(24).fill("win.mp3"));
    expect(heard["final-decel"].slice(27).every((k) => k === null)).toBe(true);
    // 鳴らし始めは、景品抽選BGM(ダミー)・ダミーの当選BGM・確変の当選BGM の各1回だけ(停止の開始で鳴らし直さない・重ならない)
    expect(plays()).toBe(3);
  });

  it("当選BGMが空のとき: 利用者が止めるダミーは止まるまで景品抽選BGM。操作なしの2回目は、景品抽選BGMを流さず無音", async () => {
    const { heard, plays } = await run({ bgm1: "", bgm2: "" });

    expect(heard["dummy-decel"].slice(0, 39)).toEqual(Array(39).fill("lottery.mp3"));
    const final = [...heard["final-full"], ...heard["final-decel"]];
    expect(final.length).toBeGreaterThanOrEqual(49);
    expect(final).toEqual(final.map(() => null));
    expect(plays()).toBe(1);
  });
});
