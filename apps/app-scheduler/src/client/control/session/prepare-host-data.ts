import { container } from "tsyringe";
import { PullQuizzesUseCase } from "@octopus/game-quiz";
import { AssetRepository } from "@model/asset/asset-repository";

export interface PrepareResult {
  ok: boolean;
  /** 失敗した項目の説明(成功分は含めない)。 */
  errors: string[];
}

/**
 * 音楽・スクリーンの素材の控えと中身を、小さいものから先に取っておく(指示が来たときに待たないため)。
 * 結果は待たない。失敗しても進行は止めず、警告に残すだけ(指示が来たら `AssetSource.ensure` が取り直す)。
 */
function prefetchMedia(): void {
  void (async () => {
    try {
      await container.resolve(AssetRepository).pull();
    } catch (error) {
      console.warn("素材の先読みに失敗しました", error);
    }
  })();
}

/** 素材の一覧と中身を取り込み、終わるまで待つ(ライブ反映用。失敗は警告に残し、表示中の内容を維持する)。 */
export async function pullHostAssets(): Promise<void> {
  try {
    await container.resolve(AssetRepository).pull();
  } catch (error) {
    console.warn("素材の最新化に失敗(表示中の内容を維持)", error);
  }
}

let inFlight: Promise<PrepareResult> | null = null;

/**
 * ホスト端末(投影用PC)に、各ゲームのデータを Drive から取り込む。
 *
 * 投影する端末は、設定(賞品・クイズ・画面・素材)を作った端末とは限らない。ホストとして
 * セッションに入った時点で取り込んでおけば、管理端末の遠隔操作ですぐ本番画面を開ける。
 * クイズもジャックポットも pull だけ(サーバーが正)。
 * あわせて、音楽・スクリーンの素材の取り込みを始める(待たない)。
 * 同時に何度呼ばれても1回分にまとめる。
 */
export function prepareHostData(): Promise<PrepareResult> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    prefetchMedia();
    const errors: string[] = [];
    const run = async (label: string, fn: () => Promise<void>): Promise<void> => {
      try {
        await fn();
      } catch (e) {
        errors.push(`${label}: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    await Promise.all([
      // ジャックポットのパッケージは必要になったときに読み込む(ホストのデータ準備でだけ使うため)。
      run("ジャックポット", async () => {
        const { PullJackpotUseCase } = await import("@octopus/game-jackpot");
        await container.resolve(PullJackpotUseCase).execute();
      }),
      run("クイズ", () => container.resolve(PullQuizzesUseCase).execute()),
    ]);
    return { ok: errors.length === 0, errors };
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}
