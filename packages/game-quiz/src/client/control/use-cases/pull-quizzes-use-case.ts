import { inject, injectable } from "tsyringe";
import { QuizService } from "../../model/quiz-service";

/** サーバーのクイズの一覧と素材を、この端末の控えに取り込む。失敗は例外。 */
@injectable()
export class PullQuizzesUseCase {
  constructor(@inject(QuizService) private quizService: QuizService) {}

  execute(): Promise<void> {
    return this.quizService.pull();
  }
}
