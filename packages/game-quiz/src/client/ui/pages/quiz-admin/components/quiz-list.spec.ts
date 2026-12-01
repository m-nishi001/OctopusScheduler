import "reflect-metadata";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick } from "vue";
import type { App } from "vue";
import { container } from "tsyringe";

const confirm = vi.fn(async (_options: { message: string }) => true);
vi.mock("vue-router", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@octopus/ui-kit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@octopus/ui-kit")>()),
  useConfirm: () => ({ confirmDelete: async () => true, confirm: (options: { message: string }) => confirm(options) }),
}));

import QuizList from "./quiz-list.vue";
import { GetAllQuizzesUseCase } from "../../../../control/use-cases/get-all-quizzes-use-case";
import { AddQuizUseCase } from "../../../../control/use-cases/add-quiz-use-case";
import { UpdateQuizUseCase } from "../../../../control/use-cases/update-quiz-use-case";
import { DeleteQuizUseCase } from "../../../../control/use-cases/delete-quiz-use-case";
import { PullQuizzesUseCase } from "../../../../control/use-cases/pull-quizzes-use-case";
import { QuizRepository } from "../../../../model/quiz-repository";
import { StaleEditError } from "@octopus/sync-engine";

const dto = (id: string, title = `クイズ${id}`) => ({
  id,
  title,
  question: "?",
  correctNo: 1,
  timeLimit: 30,
  options: [],
  bgm: null,
  seen: { id, entry: { id, title }, media: {} },
});
/** この端末の控えの一覧(保存と削除は、成功したときだけ反映する)。 */
let cached: ReturnType<typeof dto>[] = [];
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
    await nextTick();
  }
};

let app: App | undefined;
let host: HTMLElement | undefined;
const execute = vi.fn();
const pull = vi.fn(async () => undefined);
const buttons = () => Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"));
const buttonText = () => buttons().map((b) => (b.textContent ?? "").replace(/\s+/g, ""));
const byText = (text: string) => buttons().find((b) => (b.textContent ?? "").replace(/\s+/g, "").includes(text))!;

async function mountList() {
  host = document.createElement("div");
  document.body.appendChild(host);
  app = createApp(QuizList);
  app.mount(host);
  await settle();
}

beforeEach(() => {
  cached = [dto("a"), dto("b"), dto("c")];
  confirm.mockClear();
  pull.mockReset().mockResolvedValue(undefined);
  execute.mockReset().mockResolvedValue(undefined);
  container.register(GetAllQuizzesUseCase, { useValue: { execute: async () => [...cached] } as never });
  const add = async (quiz: { id: string; title: string }) => {
    await execute(quiz);
    cached.push(dto(quiz.id, quiz.title));
  };
  const remove = async (args: { items: { id: string }[] }) => {
    await execute(args);
    cached = cached.filter((q) => !args.items.some((i) => i.id === q.id));
  };
  container.register(AddQuizUseCase, { useValue: { execute: add } as never });
  container.register(UpdateQuizUseCase, { useValue: { execute } as never });
  container.register(DeleteQuizUseCase, { useValue: { execute: remove } as never });
  container.register(PullQuizzesUseCase, { useValue: { execute: pull } as never });
  container.register(QuizRepository, { useValue: { readRecord: async () => ({ quizzes: [], media: {} }) } as never });
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  document.body.innerHTML = "";
});

describe("QuizList", () => {
  it("ツールバーはメンバーと同じ並び: 追加 / CSVダウンロード / 素材も含める(ZIP) / CSVから取り込む / n件", async () => {
    await mountList();
    const toolbar = document.body.querySelector(".ui-toolbar")!.textContent!.replace(/\s+/g, "");
    expect(toolbar.indexOf("追加")).toBeLessThan(toolbar.indexOf("CSVダウンロード"));
    expect(toolbar.indexOf("CSVダウンロード")).toBeLessThan(toolbar.indexOf("素材も含める(ZIP)"));
    expect(toolbar.indexOf("素材も含める(ZIP)")).toBeLessThan(toolbar.indexOf("CSVから取り込む"));
    expect(toolbar.indexOf("CSVから取り込む")).toBeLessThan(toolbar.indexOf("3件"));
    expect(buttonText()).not.toContain("選択を削除(0)");
  });

  it("行を選ぶと「選択を削除(n)」が出て、確認のあと選んだ行(表示していた内容)をまとめて1回で消す", async () => {
    await mountList();
    const checks = document.body.querySelectorAll<HTMLInputElement>("tbody input[type=checkbox]");
    checks[0].click();
    await settle();
    checks[2].click();
    await settle();
    expect(buttonText().some((t) => t.includes("選択を削除(2)"))).toBe(true);
    byText("選択を削除(2)").click();
    await settle();
    expect(execute).toHaveBeenCalledExactlyOnceWith({ items: [dto("a").seen, dto("c").seen] });
    expect(document.body.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(buttonText().some((t) => t.includes("選択を削除"))).toBe(false);
  });

  it("追加の保存中にもう一度保存しても、追加は1回だけ。id はモーダルを開いた時点で決まる", async () => {
    let release!: () => void;
    execute.mockImplementation(() => new Promise<void>((resolve) => (release = resolve)));
    const randomUUID = vi.spyOn(crypto, "randomUUID").mockReturnValue("00000000-0000-4000-8000-000000000001");
    await mountList();
    byText("追加").click();
    await settle();
    const submit = () => document.body.querySelector("#quiz-form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    submit();
    submit();
    await settle();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0]).toMatchObject({ id: "00000000-0000-4000-8000-000000000001" });
    const save = document.body.querySelector<HTMLButtonElement>('button[form="quiz-form"]')!;
    expect(save.disabled).toBe(true);
    expect(byText("キャンセル").disabled).toBe(true);

    release();
    await settle();
    expect(document.body.querySelector("#quiz-form")).toBeNull();
    expect(document.body.querySelectorAll("tbody tr")).toHaveLength(4);
    randomUUID.mockRestore();
  });

  it("保存に失敗したらモーダルは開いたままで、もう一度保存すると同じ id で送る", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    execute.mockRejectedValueOnce(new Error("boom"));
    await mountList();
    byText("追加").click();
    await settle();
    const submit = () => document.body.querySelector("#quiz-form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    submit();
    await settle();
    expect(document.body.querySelector("#quiz-form")).not.toBeNull();
    submit();
    await settle();
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[1][0].id).toBe(execute.mock.calls[0][0].id);
    expect(document.body.querySelector("#quiz-form")).toBeNull();
  });

  const dialogTitle = () => document.body.querySelector<HTMLInputElement>("#quiz-form input");
  const openEdit = async () => {
    document.body.querySelector<HTMLButtonElement>('tbody button[aria-label="編集"]')!.click();
    await settle();
  };
  const submit = () => document.body.querySelector("#quiz-form")!.dispatchEvent(new Event("submit", { cancelable: true }));

  it("通信に失敗したら、入力を残したまま理由を出す(上書きのボタンは出さない)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    execute.mockRejectedValueOnce(new Error("offline"));
    await mountList();
    await openEdit();
    submit();
    await settle();
    const notice = document.body.querySelector('[data-testid="quiz-save-error"]')!;
    expect(notice.textContent).toContain("保存できませんでした。通信を確認して、もう一度保存してください");
    expect(notice.querySelector("button")).toBeNull();
    expect(dialogTitle()!.value).toBe("クイズa");
  });

  it("他の人が更新していたら閉じずに知らせ、「最新を読み込む」は確認してから入力欄を最新にする。次の保存は最新が前提", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    execute.mockRejectedValueOnce(new StaleEditError());
    await mountList();
    await openEdit();
    submit();
    await settle();
    const notice = document.body.querySelector('[data-testid="quiz-save-error"]')!;
    expect(notice.textContent).toContain("他の人が更新しました。上書きはしていません");

    cached = [dto("a", "他の人の題"), dto("b"), dto("c")];
    notice.querySelector("button")!.click();
    await settle();
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: "入力は破棄されます。続けますか?" }));
    expect(pull).toHaveBeenCalledOnce();
    expect(dialogTitle()!.value).toBe("他の人の題");
    expect(document.body.querySelector('[data-testid="quiz-save-error"]')).toBeNull();

    submit();
    await settle();
    expect(execute.mock.calls[1][0].seen).toEqual(dto("a", "他の人の題").seen);
  });

  it("「CSVから取り込む」で取込ダイアログが開き、置き換えのチェックと素材フォルダの欄がある", async () => {
    await mountList();
    byText("CSVから取り込む").click();
    await settle();
    expect(document.body.querySelector('[data-testid="table-import-table"]')).not.toBeNull();
    expect(document.body.querySelector('[data-testid="table-import-media"]')).not.toBeNull();
    expect(document.body.querySelector('[data-testid="table-import-replace"]')).not.toBeNull();
  });
});
