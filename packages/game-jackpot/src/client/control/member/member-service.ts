import { injectable, inject } from "tsyringe";
import { MemberRepository } from "../../model/member/member-repository";
import type { MemberDto } from "./dto/member-dto";
import { fromMember, toMember } from "./dto/member-dto";

/** 抽選の対象メンバーの取得・追加・更新と、ジャックポット固有の設定を初期値に戻す操作。 */
@injectable()
export class MemberService {
  constructor(@inject(MemberRepository) private readonly repo: MemberRepository) {}

  async fetchMembers(): Promise<MemberDto[]> {
    const members = await this.repo.getMembers();
    return members.map(fromMember);
  }

  /** `member.id` は画面を開いた時点で決めた id(失敗したあとの押し直しが二重にならない)。 */
  async addMember(member: MemberDto): Promise<MemberDto> {
    return fromMember(await this.repo.addMember(toMember(member)));
  }

  /** `seen`(画面に表示していた内容)から `next` に変えた項目だけを保存する。 */
  updateMember(seen: MemberDto, next: MemberDto): Promise<void> {
    return this.repo.updateMember(toMember(seen), toMember(next));
  }

  /** 表示していた人の設定を初期値に戻す(名簿からは消さない)。 */
  resetMembers(seen: readonly MemberDto[]): Promise<void> {
    return this.repo.resetMembers(seen.map(toMember));
  }
}
