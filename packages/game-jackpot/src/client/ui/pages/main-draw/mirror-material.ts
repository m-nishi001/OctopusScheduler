import type { DrawStore } from "@control/draw/draw-store";
import type { DrawResultDto } from "@control/draw/dto/draw-result-dto";
import type { MemberDto } from "@control/member/dto/member-dto";
import type { PrizeDto } from "@control/prize/dto/prize-dto";
import type { JackpotCue } from "@model/mirror-cue";
import { DrawStateError } from "./draw-context";

/**
 * 副ホストが、合図の抽選の当選者と景品を読む。本番の抽選は、保存先(サーバーの結果)を読み直して抽選 ID で引く。
 * リハーサル・デモ抽選は合図の内容を使い、結果の画面でも同じ当選者が出るように、副ホストのメモリの置き場にも入れる。
 */
export async function readMirrorResult(
  store: DrawStore,
  cue: JackpotCue,
  members: readonly MemberDto[],
  prizes: readonly PrizeDto[]
): Promise<DrawResultDto> {
  await store.load();
  const results = await store.results();
  const saved = results.find((r) => r.drawId === cue.drawId);
  if (!cue.preview) {
    if (!saved) throw new DrawStateError("主ホストの抽選結果が見つかりません");
    return saved;
  }
  const member = members.find((m) => m.id === cue.preview!.memberId);
  const prize = prizes.find((p) => p.id === cue.preview!.prizeId);
  if (!member || !prize) throw new DrawStateError("主ホストの当選者・景品が、この端末の名簿・景品一覧に見つかりません");
  const result: DrawResultDto = { drawId: cue.drawId!, wonMember: member, wonPrize: prize, isKakuhen: cue.preview.isKakuhen, createdAt: Date.now() };
  if (!saved) await store.commit(result);
  else if (saved.wonMember?.id !== member.id) await store.skipWinner(result.drawId, member);
  return result;
}
