import { injectable, inject } from "tsyringe";
import { ServerRecord, VersionedRecordCache, NO_BLOBS } from "@octopus/sync-engine";
import type { VersionedRecord } from "@octopus/infrastructures/interfaces";
import { AccountsRepository } from "@octopus/accounts";
import type { Member as DirectoryMember } from "@octopus/accounts";
import type { Member } from "./member";
import type { JackpotMemberExtra } from "./jackpot-member-extra";
import { DEFAULT_ELIGIBLE } from "./eligibility";
import { decodeMemberExtras, importMemberExtras, putMemberExtra, resetMemberExtra } from "./member-extras";
import type { ExtraRow } from "./member-extras";
import type { MemberExtraData } from "../schema-migration";
import { MEMBER_EXTRAS_KIND, SAVE_TIMEOUT_MS } from "../jackpot-record-kinds";
import { assertDeviceReady } from "../jackpot-device-ready";
import { IJackpotGameApiToken } from "../../../server/jackpot-api-contract";
import type { JackpotGameApi } from "../../../server/jackpot-api-contract";

const byId = (data: MemberExtraData): Map<string, JackpotMemberExtra> => new Map(data.extras.map((e) => [e.memberId, e] as const));

/**
 * jackpot固有のメンバーリポジトリ。
 *
 * メンバーのid/nameは `@octopus/accounts` が持つ共有マスタから取得し、jackpot固有の設定(当選しやすさ・抽選対象)とマージする。
 * 固有の設定の正はサーバーの「一覧1件」(版付き)で、この端末(IndexedDB)は pull と保存の成功で更新する控え。
 * 保存は常にサーバーの最新に、画面で変えた人の変えた項目だけを当てる。
 */
@injectable()
export class MemberRepository {
  private readonly record: ServerRecord<MemberExtraData>;

  constructor(
    @inject(AccountsRepository) private readonly directory: AccountsRepository,
    @inject(IJackpotGameApiToken) jackpotApi: JackpotGameApi
  ) {
    this.record = new ServerRecord<MemberExtraData>({
      kind: MEMBER_EXTRAS_KIND,
      cache: new VersionedRecordCache<MemberExtraData>("jackpot-game", "MemberExtraData"),
      local: NO_BLOBS.local,
      remote: {
        record: {
          read: async () => (await jackpotApi.getMemberExtras()).json,
          save: (args) => jackpotApi.saveMemberExtras(args, { timeout: SAVE_TIMEOUT_MS }),
        },
        blobs: NO_BLOBS.remote,
      },
      decode: decodeMemberExtras,
      hashesOf: () => [],
      ready: () => assertDeviceReady(MEMBER_EXTRAS_KIND),
    });
  }

  private toMember(directoryMember: DirectoryMember, extra?: JackpotMemberExtra): Member {
    return {
      id: directoryMember.id,
      name: directoryMember.name,
      weight: extra?.weight,
      eligible: extra?.eligible ?? DEFAULT_ELIGIBLE,
      photo: directoryMember.photo,
    };
  }

  /** サーバーの設定を、この端末の控えに取り込む。失敗は例外。 */
  pull(): Promise<void> {
    return this.record.pull();
  }

  /**
   * 控えの設定を、memberId をキーにした Map で返す。一度も受け取っていなければサーバーから取り込む。
   * 取り込めなければ例外(設定が無いと取り違えて、対象外の人を抽選に入れないため)。
   */
  async readExtras(): Promise<Map<string, JackpotMemberExtra>> {
    return byId((await this.record.cached())?.data ?? (await this.record.readLatest()).data);
  }

  /** サーバーの最新の設定と版(取込のプレビュー用。控えにも反映する)。 */
  async readLatestExtras(): Promise<VersionedRecord<Map<string, JackpotMemberExtra>>> {
    const { version, data } = await this.record.readLatest();
    return { version, data: byId(data) };
  }

  async getMembers(): Promise<Member[]> {
    const [directoryMembers, extras] = await Promise.all([this.directory.listMembers(), this.readExtras()]);
    return directoryMembers.map((m) => this.toMember(m, extras.get(m.id)));
  }

  async getMemberById(id: string): Promise<Member | null> {
    return (await this.getMembers()).find((m) => m.id === id) ?? null;
  }

  /**
   * メンバーを追加する。`member.id` は画面を開いた時点で決めた id で、失敗したあとに同じ id で押し直せる。
   * 名簿にいなければ名簿に追加し、いれば(名前が違うときだけ名簿を直して)固有の設定を保存する。
   */
  async addMember(member: Member): Promise<Member> {
    const existing = (await this.directory.listMembers()).find((m) => m.id === member.id);
    if (!existing) await this.directory.addMember({ id: member.id, name: member.name });
    else if (existing.name !== member.name) await this.directory.updateMember({ id: member.id, name: member.name });
    await this.record.commit((latest) => putMemberExtra(latest, member.id, undefined, member));
    return { ...member, photo: existing?.photo };
  }

  /** `seen`(画面に表示していた内容)から `next` に変えた項目だけを保存する。名前は、変えたときだけ名簿に書く。 */
  async updateMember(seen: Member, next: Member): Promise<void> {
    if (next.name !== seen.name) await this.directory.updateMember({ id: seen.id, name: next.name });
    await this.record.commit((latest) => putMemberExtra(latest, seen.id, seen, next));
  }

  /**
   * 表示していたメンバーのジャックポット固有の設定を初期値に戻す(1回の書き込み。1人でも他の人が変えていたら全部中止する)。
   * 共有マスタ（名簿）からは削除しない。メンバーは名簿にいる限り、ジャックポットのメンバーでもある。
   */
  async resetMembers(seen: readonly Member[]): Promise<void> {
    await this.record.commit((latest) => seen.reduce((data, m) => resetMemberExtra(data, m.id, m), latest));
  }

  /**
   * 取込: 名簿にいるメンバーの設定を、id をキーにまとめて保存する(省略した項目は今の値を保つ)。
   * プレビューで読んだ版(`previewVersion`)のままのときだけ。名簿にいない id は何もせず、その id を返す。
   */
  async importExtras(previewVersion: number, rows: readonly ExtraRow[]): Promise<{ updated: number; unknown: string[] }> {
    const known = new Set((await this.directory.listMembers()).map((m) => m.id));
    const changes = rows.filter((r) => known.has(r.id));
    if (changes.length > 0) await this.record.commit((latest, version) => importMemberExtras(latest, version, previewVersion, changes));
    return { updated: changes.length, unknown: rows.filter((r) => !known.has(r.id)).map((r) => r.id) };
  }
}
