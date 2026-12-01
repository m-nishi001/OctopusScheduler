import { inject, injectable } from "tsyringe";
import { JackpotRepository } from "../../model/jackpot-repository";
import { MemberRepository } from "../../model/member/member-repository";

/** サーバーの景品・画面設定・素材と、メンバーの当選しやすさ・抽選対象を、この端末の控えに取り込む。失敗は例外。 */
@injectable()
export class PullJackpotUseCase {
  constructor(
    @inject(JackpotRepository) private readonly jackpot: JackpotRepository,
    @inject(MemberRepository) private readonly members: MemberRepository
  ) {}

  async execute(): Promise<void> {
    await Promise.all([this.jackpot.pull(), this.members.pull()]);
  }
}
