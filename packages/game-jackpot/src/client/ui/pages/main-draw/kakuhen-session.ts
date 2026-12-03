import type { PrizeDto } from "@control/prize/dto/prize-dto";
import { delay, step, type Step } from "./action-queue";
import { DrawStateError, type DrawContext } from "./draw-context";
import { KAKUHEN_TIMINGS } from "./kakuhen-timings";
import { autoStoppedSpinSteps, operatorStoppedSpinSteps, type PrizeSpin } from "./prize-spin";
import type { RouletteItem } from "./roulette/roulette-image-loader";
import type { RoulettePrizeDto } from "./roulette/roulette-prize-preparer";
import { shuffleArray } from "./shuffle-array";
import { waitForWindowEvent } from "./wait-for-window-event";
import { throwIfCancelled } from "./cancellation";

/** 確変の本抽選で当たる景品の見せ方(画像2のセクター・当選画像は「当選画像2」)。ルーレットの複製と、当選ダイアログの景品が共通で使う。 */
export function kakuhenFinalPrize(winner: PrizeDto): PrizeDto {
  return { ...winner, image: winner.image2, winningImage1: winner.winningImage2 || winner.image2, winningImage2: undefined };
}

/**
 * 確変(kakuhen)の景品抽選の2段階演出(1サイクルにつき1つ作る)。
 *
 * 回転が2回。1回目は利用者が止め、ダミー当選景品(dummyWinnerPrizeId。無ければ本物の景品の画像1の複製)で止まる。
 * メッセージを挟んで、2回目は操作なしで本物の景品(画像2の複製)のセクターに止まる。
 * 段階をまたいで持つ状態はこのインスタンスだけが持つ(サイクルが途中で中断しても次に残らない)。
 */
export class KakuhenSession {
  private dummy: RoulettePrizeDto | null = null;
  private final: RoulettePrizeDto | null = null;
  /** 複製を入れたルーレットの表示用データ。 */
  private prepared: RouletteItem[] | null = null;
  /** 複製を入れる前の景品一覧(本抽選のあとに元へ戻す)。 */
  private originalPrizes: RoulettePrizeDto[] | null = null;
  /** ダミーの当選ダイアログを出している間だけ退避する本来の当選景品。 */
  private shelvedPrize: PrizeDto | null = null;

  constructor(private readonly ctx: DrawContext) {}

  /** 演出の待ち。打ち切られたら即やめる。 */
  private sleep(ms: number): Promise<void> {
    return delay(ms / 1000, this.ctx.signal);
  }

  /** 1回目(ダミー)の回転。ダミー当選景品のセクターに止める。 */
  readonly dummySpin: PrizeSpin = {
    prepare: () => this.prepareDummyRoulette(),
    winningBgm: () => this.dummy?.bgm1,
    stopSec: () => this.ctx.prizeStopSec,
    target: () => this.dummy?.id || null,
  };

  /** 2回目(本抽選)の回転。本物の景品の複製のセクターに止め、止まったら元の景品一覧へ戻す。 */
  readonly finalSpin: PrizeSpin = {
    prepare: () => this.sleep(KAKUHEN_TIMINGS.FINAL_DRAW_PRE_SPIN_BUFFER_MS),
    winningBgm: () => this.requireFinal().bgm2,
    stopSec: () => this.ctx.prizeStopSec,
    target: () => this.finalTarget(),
    settled: () => this.restoreOriginalPrizes(this.requireFinal()),
  };

  /** 当選景品(本物)の複製と、ダミー用の景品だけをルーレットに流す。 */
  private async prepareDummyRoulette(): Promise<void> {
    const { ctx } = this;
    const prizes = ctx.prizes.value;
    const prizeRes = ctx.prizeRes.value;
    this.originalPrizes = prizes.slice();

    // 当選景品(本物)と、ダミー用の景品だけをルーレットに流す。
    // 1回目は dummyWinnerPrizeId の景品(名前・画像)で止まる。♪ダミー当選は確変景品の行の bgm1(景品シートの出力と同じ)。
    // ダミーの指定が無い(null)・見つからないときは、本物の景品の複製(画像1)で止まる。
    const winner = prizes.find((x) => x.id === prizeRes?.winnerPrizeId);
    const designated = prizes.find((x) => x.id === prizeRes?.dummyWinnerPrizeId && x.id !== winner?.id);
    const shown: RoulettePrizeDto[] = [];
    if (winner) {
      this.final = { ...kakuhenFinalPrize(winner), id: `${winner.id}__k2`, originalPrizeId: winner.id };
      if (designated) {
        this.dummy = {
          ...designated,
          id: `${designated.id}__k1`,
          originalPrizeId: designated.id,
          winningImage1: designated.winningImage1 || designated.image,
          winningImage2: undefined,
          bgm1: winner.bgm1,
        };
      } else {
        this.dummy = {
          ...winner,
          id: `${winner.id}__k1`,
          originalPrizeId: winner.id,
          winningImage1: winner.winningImage1 || winner.image,
          winningImage2: undefined,
        };
      }
      shown.push(this.dummy, this.final);
    }
    for (const id of prizeRes?.dummyPrizeIds || []) {
      const p = prizes.find((x) => x.id === id);
      if (p) shown.push(p);
    }

    this.prepared = await ctx.preparePrizes(shuffleArray(shown));
    throwIfCancelled(ctx.signal);
    const anim = ctx.prizeAnim.value;
    try {
      if (anim?.updatePrizes) await anim.updatePrizes(this.prepared);
    } catch (e) {
      console.warn("[Kakuhen] failed to update animation items", e);
    }
    // アニメーション側が内部アイテムを作り終えるのを待つ(止めるときに複製セクターを見つけられるように)
    await this.sleep(KAKUHEN_TIMINGS.ANIMATION_ITEM_SYNC_WAIT_MS);
  }

  private requireFinal(): RoulettePrizeDto {
    if (!this.final) throw new DrawStateError("確変の本抽選の景品がありません(ダミー抽選が完了していません)");
    return this.final;
  }

  /** 本物の複製のセクター。見つからないときは、最後のセクター。 */
  private async finalTarget(): Promise<string | null> {
    const final = this.requireFinal();
    const items = this.ctx.prizeAnim.value?.stopSpin ? await this.syncAnimationItems() : [];
    if (items.length > 0 && !items.some((it) => it.id === final.id)) {
      console.warn("[Kakuhen] final prize not found in animation items; stopping on the last item");
      return items[items.length - 1].id;
    }
    return final.id ?? null;
  }

  async showMessage(): Promise<void> {
    await waitForWindowEvent(
      "kakuhen.finished",
      KAKUHEN_TIMINGS.MESSAGE_FINISHED_FALLBACK_MS,
      () => {
        this.ctx.kakuhenOverlayVisible.value = true;
      },
      this.ctx.signal
    );
    await this.sleep(KAKUHEN_TIMINGS.MESSAGE_HOLD_MS);
  }

  async hideMessage(): Promise<void> {
    await waitForWindowEvent(
      "kakuhen.dismissed",
      KAKUHEN_TIMINGS.MESSAGE_DISMISSED_FALLBACK_MS,
      () => {
        this.ctx.kakuhenOverlayVisible.value = false;
      },
      this.ctx.signal
    );
    await this.sleep(KAKUHEN_TIMINGS.POST_DISMISS_BUFFER_MS);
  }

  /** ダミー(画像1)の当選ダイアログを出す。ダイアログが見る当選景品をダミーに差し替える。 */
  async showDummyPrizeDialog(): Promise<void> {
    const { ctx } = this;
    const result = ctx.result.value;
    if (result) {
      this.shelvedPrize = result.wonPrize;
      result.wonPrize = this.dummy as PrizeDto | null;
      if (this.dummy) ctx.setSelectedPrize(this.dummy as PrizeDto);
    }
    ctx.showPrizeWinningDialog.value = true;
    await this.sleep(KAKUHEN_TIMINGS.DUMMY_PRIZE_DIALOG_DISPLAY_MS);
  }

  closeDummyPrizeDialog(): void {
    const { ctx } = this;
    ctx.showPrizeWinningDialog.value = false;
    const shelved = this.shelvedPrize;
    this.shelvedPrize = null;
    if (ctx.result.value) ctx.result.value.wonPrize = shelved;
    if (shelved) ctx.setSelectedPrize(shelved);
  }

  /** アニメーションの内部アイテムを確変用に合わせ、現在のアイテムを返す(失敗しても進行は止めない)。 */
  private async syncAnimationItems(): Promise<Array<{ id: string }>> {
    const anim = this.ctx.prizeAnim.value;
    try {
      if (anim?.updatePrizes) {
        const items = this.prepared ?? (this.originalPrizes ? await this.ctx.preparePrizes(this.originalPrizes) : null);
        if (items) await anim.updatePrizes(items);
      }
      return anim?.getInternalItems?.() ?? [];
    } catch {
      return [];
    }
  }

  /** 複製を取り除いた元の景品一覧へ戻し、最終ダイアログには画像2だけの景品を見せる。 */
  private async restoreOriginalPrizes(final: RoulettePrizeDto): Promise<void> {
    const { ctx } = this;
    const original = this.originalPrizes;
    if (!original) return;
    throwIfCancelled(ctx.signal);
    const restoredItems = await ctx.preparePrizes(original);
    try {
      await ctx.prizeAnim.value?.updatePrizes?.(restoredItems);
    } catch (e) {
      console.warn("[Kakuhen] failed to restore animation items", e);
    }
    ctx.setSelectedPrize(final as PrizeDto);
    const winnerId = final.originalPrizeId || final.id;
    const winner = original.find((p) => p.id === winnerId);
    if (winner && ctx.result.value) {
      ctx.result.value.wonPrize = {
        ...winner,
        image: undefined,
        winningImage1: undefined,
        winningImage2: winner.winningImage2,
      } as PrizeDto;
    }
    this.originalPrizes = null;
    this.prepared = null;
  }
}

/** 確変の景品抽選のステップ(利用者が止めるダミー抽選 → メッセージ → 操作なしで止まる本抽選)。 */
export function kakuhenPrizeSteps(ctx: DrawContext): Step[] {
  const k = new KakuhenSession(ctx);
  return [
    ...operatorStoppedSpinSteps(ctx, "stopKakuhenDummyDraw", k.dummySpin),
    step(() => k.showDummyPrizeDialog()),
    step(() => k.showMessage()),
    step(() => k.hideMessage()),
    step(() => k.closeDummyPrizeDialog()),
    ...autoStoppedSpinSteps(ctx, KAKUHEN_TIMINGS.FINAL_SPIN_FULL_SPEED_MS, k.finalSpin),
  ];
}
