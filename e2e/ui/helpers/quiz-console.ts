import type { Page } from "@playwright/test";
import { expect } from "../fixtures";

const SCREEN_LABELS = { intro: "イントロ", entry: "エントリー受付", play: "出題中", answer: "正解発表", result: "結果発表" } as const;

export type QuizScreen = keyof typeof SCREEN_LABELS;

export async function expectQuizConsole(admin: Page, screen: QuizScreen): Promise<void> {
  await expect(admin.getByTestId("quiz-state"), `管理端末が、クイズの ${screen} の画面の公開を受け取る`).toContainText(SCREEN_LABELS[screen], { timeout: 60_000 });
}

export async function expectQuizStep(admin: Page, kind: "answering" | "closed" | "ranking" | "prizeOpen"): Promise<void> {
  await expect(admin.getByTestId("quiz-state"), `管理端末が、段階 ${kind} を受け取る`).toHaveAttribute("data-step", new RegExp(`"kind":"${kind}"`), { timeout: 60_000 });
}

export async function expectRankingFinished(host: Page): Promise<void> {
  await expect(host.locator("[data-ranking-finished]"), "会場の順位発表が終わる").toHaveAttribute("data-ranking-finished", "true", { timeout: 60_000 });
}
