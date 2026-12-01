import { ref, computed } from "vue";
import { container } from "tsyringe";
import { MemberRepository } from "@model/member/member-repository";
import { MemberService } from "@control/member/member-service";
import { AccountsRepository, MemberPhotoCache } from "@octopus/accounts";
import type { Member as DirectoryMember } from "@octopus/accounts";
import { DEFAULT_ELIGIBLE } from "@model/member/eligibility";
import type { MemberDto } from "@control/member/dto/member-dto";

export interface MemberFormInput {
  /** 追加するメンバーの id(既存の共有メンバーに紐付けるならその id、新規はダイアログを開いた時点で決めた id)。 */
  id: string;
  name: string;
  /** メンバー抽選の当選しやすさ(1〜10)。省略時は既定値。 */
  weight?: number;
  /** ジャックポットの抽選の対象か。省略時は既定(対象)。 */
  eligible?: boolean;
}

/** メンバーの管理画面の状態と操作(一覧・選択・追加・更新・設定を初期値に戻す)。保存の失敗は例外。 */
export function useMembers(
  memberRepoArg?: MemberRepository,
  memberServiceArg?: MemberService,
  directoryRepoArg?: AccountsRepository
) {
  const memberRepo = memberRepoArg || container.resolve(MemberRepository);
  const memberService = memberServiceArg || container.resolve(MemberService);
  const directoryRepo =
    directoryRepoArg || container.resolve(AccountsRepository);
  const photos = container.resolve(MemberPhotoCache);

  const members = ref<MemberDto[]>([]);
  /** 共有マスタに登録済みだが、まだこのゲームに紐付けていないメンバー。 */
  const availableDirectoryMembers = ref<DirectoryMember[]>([]);
  const selectedMembers = ref<string[]>([]);

  /** 写真が読み込めるたびに進める(一覧の再描画のきっかけ)。 */
  const photoTick = ref(0);

  const isAllSelected = computed({
    get: () =>
      members.value.length > 0 &&
      selectedMembers.value.length === members.value.length,
    set: (val: boolean) => {
      selectedMembers.value = val ? members.value.map((m) => m.id) : [];
    },
  });

  /** 顔写真の表示用URL(共通の名簿の写真。読み込み前・写真なしは空)。 */
  const getMemberImageSrc = (member: any) => {
    void photoTick.value;
    return photos.get(member.photo) ?? "";
  };

  const fetchAvailableDirectoryMembers = async () => {
    try {
      const allDirectoryMembers = await directoryRepo.listMembers();
      const attachedIds = new Set(members.value.map((m) => m.id));
      availableDirectoryMembers.value = allDirectoryMembers.filter(
        (m) => !attachedIds.has(m.id)
      );
    } catch (error) {
      console.error("Failed to fetch available directory members:", error);
      availableDirectoryMembers.value = [];
    }
  };

  const fetchMembers = async () => {
    try {
      const fetchedMembers = await memberRepo.getMembers();
      members.value = fetchedMembers;
      void photos.ensure(fetchedMembers.map((m) => m.photo)).then(() => photoTick.value++);
      await fetchAvailableDirectoryMembers();
    } catch (error) {
      console.error("Failed to fetch members:", error);
      members.value = [];
    }
  };

  const addMember = async (input: MemberFormInput): Promise<void> => {
    await memberService.addMember({
      id: input.id,
      name: input.name,
      weight: input.weight,
      eligible: input.eligible ?? DEFAULT_ELIGIBLE,
    });
  };

  /** `seen` は編集を始めたときに表示していた内容。 */
  const updateMember = async (seen: MemberDto, input: MemberFormInput): Promise<void> => {
    await memberService.updateMember(seen, { ...seen, name: input.name, weight: input.weight, eligible: input.eligible ?? seen.eligible });
  };

  /** 表示していた人の設定を初期値に戻し、選択から外す。 */
  const resetMembers = async (rows: readonly MemberDto[]): Promise<void> => {
    if (!rows.length) return;
    await memberService.resetMembers(rows);
    const done = new Set(rows.map((row) => row.id));
    selectedMembers.value = selectedMembers.value.filter((id) => !done.has(id));
  };

  return {
    members,
    availableDirectoryMembers,
    selectedMembers,
    isAllSelected,
    getMemberImageSrc,
    fetchMembers,
    addMember,
    updateMember,
    resetMembers,
  };
}
