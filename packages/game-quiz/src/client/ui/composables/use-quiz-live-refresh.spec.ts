import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { defineComponent, ref } from "vue";
import { mount } from "@vue/test-utils";
import { hostDataBus } from "@octopus/composables";
import { container } from "tsyringe";
import { StartQuizUseCase } from "../../control/use-cases/start-quiz-use-case";
import type { QuizDto } from "../../control/dto/quiz-dto";
import { useQuizLiveRefresh } from "./use-quiz-live-refresh";

const dto = (title: string) => ({ id: "q1", title }) as unknown as QuizDto;

describe("useQuizLiveRefresh", () => {
  const emit = (c: string[]) => hostDataBus.emit("dataUpdated", c as never);
  const execute = vi.fn();
  const quiz = ref<QuizDto | null>(null);

  beforeEach(() => {
    vi.restoreAllMocks();
    execute.mockReset();
    quiz.value = dto("old");
    vi.spyOn(container, "resolve").mockReturnValue({ execute } as unknown as StartQuizUseCase);
  });

  const mounted: { unmount: () => void }[] = [];
  afterEach(() => mounted.splice(0).forEach((w) => w.unmount()));
  const mountIt = () => {
    const w = mount(defineComponent({ setup() { useQuizLiveRefresh(quiz, "q1"); return () => null; } }));
    mounted.push(w);
    return w;
  };

  it("quizzes の通知で quiz が差し替わる", async () => {
    execute.mockResolvedValue(dto("new"));
    mountIt();
    emit(["quizzes"]);
    await vi.waitFor(() => expect(quiz.value?.title).toBe("new"));
    expect(execute).toHaveBeenCalledWith("q1");
  });

  it("無関係なカテゴリでは読み直さない", () => {
    mountIt();
    emit(["members"]);
    expect(execute).not.toHaveBeenCalled();
  });

  it("失敗・消滅のときは古い quiz を保つ", async () => {
    mountIt();
    execute.mockRejectedValueOnce(new Error("x"));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    emit(["quizzes"]);
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    execute.mockResolvedValueOnce(null);
    emit(["assets"]);
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(quiz.value?.title).toBe("old");
  });

  it("unmount で購読を外す", async () => {
    mountIt().unmount();
    emit(["quizzes"]);
    await Promise.resolve();
    expect(execute).not.toHaveBeenCalled();
  });
});
