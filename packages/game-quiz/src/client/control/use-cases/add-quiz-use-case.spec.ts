import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import { AddQuizUseCase } from "./add-quiz-use-case";

describe("AddQuizUseCase", () => {
  it("画面が決めた id のまま保存する(呼ぶたびに新しい id を作らない)", async () => {
    const saveQuiz = vi.fn(async () => undefined);
    const useCase = new AddQuizUseCase({ saveQuiz } as never);
    const dto = { id: "fixed-id", title: "t", question: "q", timeLimit: 30, options: [], bgm: null };
    await useCase.execute(dto);
    await useCase.execute(dto);
    expect(saveQuiz.mock.calls.map((c: unknown[]) => (c[0] as { id: string }).id)).toEqual(["fixed-id", "fixed-id"]);
  });
});
