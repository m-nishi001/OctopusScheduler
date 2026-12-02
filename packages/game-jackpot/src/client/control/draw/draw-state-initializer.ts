import { injectable, inject } from "tsyringe";
import { PrizeReservationService } from "../../model/draw/prize-reservation-service";
import type { Prize } from "../../model/prize/prize";
import { isDrawablePrize } from "../../model/prize/prize";
import { isKakuhenPrize } from "../../model/prize/prize-kakuhen";
import { AUTO_KAKUHEN_PLAN } from "../../model/draw/kakuhen-plan";
import type { KakuhenPlan } from "../../model/draw/kakuhen-plan";
import type { DrawPlan, DrawStore } from "./draw-store";
import { NoAvailablePrizesError } from "../../model/errors";

/** 抽選の準備。確変対応ONの景品を取り置き、その数だけ確変にする回を決めて、抽選の保存先に確変の予定として残す。 */
@injectable()
export class DrawStateInitializer {
  constructor(
    @inject(PrizeReservationService)
    private prizeReservationService: PrizeReservationService
  ) {}

  /**
   * 確変の予定を `plan`(画面設定)に従って決め、保存先に残す。
   * すでに保存先にあるとき(抽選の途中・再開・同じセッションの2回目のイベント)は何もしない。
   * つまり、予定はセッションで最初の1回で確定する(リセットするまで変わらない)。
   * 当選対象の景品が1件も無ければ、予定を残さずに NoAvailablePrizesError。
   */
  async initialize(store: DrawStore, prizes: Prize[], plan: KakuhenPlan = AUTO_KAKUHEN_PLAN): Promise<DrawPlan> {
    const existing = await store.plan();
    if (existing) return existing;
    // 予定は一度残すと上書きされない。景品が届いていないうちに空の予定を残すと、届いたあとも確変が無いままになる
    if (!prizes.some(isDrawablePrize)) throw new NoAvailablePrizesError("抽選できる景品がありません。景品を登録して(同期を終えて)から、抽選画面を開き直してください");

    // 確変の回に当てる景品は、確変対応ONで当選対象で未当選のものだけ。取り置くので、通常の抽選では当たらない(OFFの景品だけが当たる)
    const won = new Set((await store.results()).map((r) => r.wonPrize?.id).filter(Boolean));
    // 確変なし(決め方「なし」)なら、取り置かない。確変対応ありの景品も、ふつうの景品として通常の演出で当たる
    const reservedPrizeIds = plan.mode === "none" ? [] : prizes.filter((p) => isDrawablePrize(p) && isKakuhenPrize(p) && !won.has(p.id)).map((p) => p.id);
    // おまかせは実際に抽選する回(当選対象の景品の数)から選ぶ。当選対象でない景品まで数えると、引かれない回が選ばれて最後の回に偏る
    const turns = plan.mode === "auto" ? prizes.filter(isDrawablePrize).length : prizes.length;
    const kakuhenTimings = this.prizeReservationService.calculateKakuhenTimings(turns, plan, reservedPrizeIds.length);
    return store.ensurePlan(kakuhenTimings, reservedPrizeIds);
  }
}
