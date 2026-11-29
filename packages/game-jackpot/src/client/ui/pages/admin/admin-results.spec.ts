import "reflect-metadata";
import { describe, it, expect, beforeEach } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { container } from "tsyringe";
import { MemberPhotoCache } from "@octopus/accounts";
import { ISessionHubApiToken } from "@octopus/session-hub";
import type { JackpotState } from "@octopus/session-hub";
import AdminResults from "./admin-results.vue";
import { MemberRepository } from "@model/member/member-repository";
import { JackpotRepository } from "@model/jackpot-repository";
import { DrawStoreProvider } from "@control/draw/draw-store-provider";

/** 抽選が `count` 件の抽選状態。 */
const stateWith = (count: number): JackpotState => ({
  rev: 1,
  plan: null,
  excludedMemberIds: [],
  draws: Array.from({ length: count }, (_, i) => ({
    drawId: `d${i}`, memberId: `m${i}`, memberName: `人${i}`, prizeId: `p${i}`, prizeName: `景品${i}`, isKakuhen: false, atMs: 0, revealedAtMs: 0,
  })),
}) as unknown as JackpotState;

/** セッションごとの読み込みの応答は、テストが好きな順に返す。 */
const pending = new Map<string, (state: JackpotState) => void>();

beforeEach(() => {
  container.reset();
  pending.clear();
  container.registerInstance(ISessionHubApiToken, {
    listSessions: async () => [
      { id: "old", name: "先の会場", status: "open" },
      { id: "new", name: "後の会場", status: "open" },
    ],
    getJackpotState: ({ sessionId }: { sessionId: string }) => new Promise<JackpotState>((resolve) => pending.set(sessionId, resolve)),
  } as never);
  container.registerInstance(MemberRepository, { getMembers: async () => [] } as unknown as MemberRepository);
  container.registerInstance(JackpotRepository, { getPrizes: async () => [], blobOf: async () => null } as unknown as JackpotRepository);
  container.registerInstance(MemberPhotoCache, { get: () => undefined, ensure: async () => undefined } as unknown as MemberPhotoCache);
  container.registerInstance(DrawStoreProvider, {} as DrawStoreProvider);
});

describe("AdminResults", () => {
  it("保存先を切り替えたあとに、前の保存先の応答が遅れて届いても、選んでいる保存先の結果のまま", async () => {
    const wrapper = mount(AdminResults, { global: { stubs: { UiDialog: true } } });
    await flushPromises();
    // 開いた直後は、進行中の最初のセッションを読みに行っている(まだ返らない)
    await wrapper.get('[data-testid="results-source"]').setValue("new");

    pending.get("new")!(stateWith(1));
    await flushPromises();
    expect(wrapper.get('[data-testid="total-draws"]').text()).toBe("1");

    pending.get("old")!(stateWith(3));
    await flushPromises();
    expect(wrapper.get('[data-testid="total-draws"]').text()).toBe("1");
  });
});
