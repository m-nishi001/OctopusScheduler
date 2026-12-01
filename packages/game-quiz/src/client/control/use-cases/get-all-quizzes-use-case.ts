import { injectable, inject } from "tsyringe";
import type { QuizDto } from "../dto/quiz-dto";
import { QuizService } from "../../model/quiz-service";

/** クイズの一覧を返す。 */
@injectable()
export class GetAllQuizzesUseCase {
  constructor(@inject(QuizService) private quizService: QuizService) {}

  async execute(): Promise<QuizDto[]> {
    const quizzes = await this.quizService.getAllQuizzes();
    return quizzes.map((quiz) => ({
      id: quiz.id,
      title: quiz.title,
      question: quiz.question,
      correctNo: (quiz as any).correctNo ?? 1,
      timeLimit: quiz.timeLimit,
      bgm: quiz.bgm,
      options: quiz.options.map((o) => ({
        no: o.no,
        text: o.text,
        color: o.color,
        image: o.image,
        unloadedImage: o.unloadedImage,
      })),
      unloaded: quiz.unloaded,
      seen: quiz.seen,
      settings: quiz.settings
        ? {
            correctBgm: quiz.settings.correctBgm,
            prizeImage: quiz.settings.prizeImage,
            prizeName: quiz.settings.prizeName ?? null,
            prizeBgm: quiz.settings.prizeBgm,
            introBgm: quiz.settings.introBgm,
            rankingBgm: quiz.settings.rankingBgm,
          }
        : undefined,
    }));
  }
}
