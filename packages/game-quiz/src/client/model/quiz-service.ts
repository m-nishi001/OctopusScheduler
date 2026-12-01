import { inject, injectable } from "tsyringe";
import type { UploadProgress } from "@octopus/sync-engine";
import type { Quiz } from "./quiz";
import type { QuizItem } from "./quiz-record";
import { QuizRepository } from "./quiz-repository";

/** クイズの取得・保存・削除(リポジトリへの窓口)。 */
@injectable()
export class QuizService {
  constructor(@inject(QuizRepository) private readonly quizRepo: QuizRepository) {}

  async getQuizById(id: string): Promise<Quiz | null> {
    return await this.quizRepo.getQuizById(id);
  }

  async getAllQuizzes(): Promise<Quiz[]> {
    return await this.quizRepo.getAllQuizzes();
  }

  async saveQuiz(quiz: Quiz, seen: QuizItem | undefined, onProgress?: (p: UploadProgress) => void): Promise<void> {
    return await this.quizRepo.saveQuiz(quiz, seen, onProgress);
  }

  async deleteQuizzes(items: readonly QuizItem[]): Promise<void> {
    return await this.quizRepo.deleteQuizzes(items);
  }

  /** サーバーの一覧と素材を、この端末の控えに取り込む。 */
  async pull(): Promise<void> {
    return await this.quizRepo.pull();
  }
}
