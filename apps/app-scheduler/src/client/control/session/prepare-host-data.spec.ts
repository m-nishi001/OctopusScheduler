import "reflect-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { container } from "tsyringe";
import { PullQuizzesUseCase } from "@octopus/game-quiz";
import { AssetRepository } from "@model/asset/asset-repository";
import { prepareHostData } from "./prepare-host-data";

vi.mock("@octopus/game-jackpot", () => ({ PullJackpotUseCase: class PullJackpotUseCase {} }));
import { PullJackpotUseCase } from "@octopus/game-jackpot";

const jackpotPull = { execute: vi.fn(async () => undefined) };

beforeEach(() => {
  container.clearInstances();
  container.registerInstance(PullQuizzesUseCase, { execute: vi.fn(async () => undefined) } as never);
  container.registerInstance(PullJackpotUseCase, jackpotPull as never);
});
afterEach(() => vi.restoreAllMocks());

describe("prepareHostData: クイズの取り込み", () => {
  it("取り込みに失敗したら、失敗した項目として返す", async () => {
    container.registerInstance(AssetRepository, { pull: async () => undefined } as never);
    container.registerInstance(PullQuizzesUseCase, { execute: async () => { throw new Error("offline"); } } as never);
    await expect(prepareHostData()).resolves.toEqual({ ok: false, errors: ["クイズ: offline"] });
  });
});

describe("prepareHostData: 素材の先読み", () => {
  it("素材の取り込み(pull)を始める。終わらなくても、prepareHostData は返る", async () => {
    const pull = vi.fn(() => new Promise<void>(() => undefined));
    container.registerInstance(AssetRepository, { pull } as never);
    await expect(prepareHostData()).resolves.toEqual({ ok: true, errors: [] });
    expect(pull).toHaveBeenCalledOnce();
  });

  it("取り込みに失敗しても握りつぶさず警告に残し、進行(結果)は止めない", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    container.registerInstance(AssetRepository, { pull: async () => { throw new Error("offline"); } } as never);
    await expect(prepareHostData()).resolves.toEqual({ ok: true, errors: [] });
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
  });
});

describe("prepareHostData: 同時呼び出し", () => {
  it("取り込み中に何度呼ばれても1回分にまとめ、同じ結果を待たせる(復帰時の取り込み中の遷移も同じ1回を待つ)", async () => {
    container.registerInstance(AssetRepository, { pull: async () => undefined } as never);
    let release!: () => void;
    jackpotPull.execute.mockClear();
    jackpotPull.execute.mockImplementationOnce(() => new Promise<undefined>((resolve) => { release = () => resolve(undefined); }));
    const first = prepareHostData();
    const second = prepareHostData();
    expect(second).toBe(first);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    release();
    await expect(first).resolves.toEqual({ ok: true, errors: [] });
    expect(jackpotPull.execute).toHaveBeenCalledOnce();
  });
});
