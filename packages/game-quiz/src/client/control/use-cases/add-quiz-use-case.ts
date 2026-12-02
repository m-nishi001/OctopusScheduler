import { injectable, inject } from "tsyringe";
import type { AddQuizDto } from "../dto/quiz-dto";
import type { UploadProgress } from "@octopus/sync-engine";
import { Quiz } from "../../model/quiz";
import { QuizService } from "../../model/quiz-service";

/** クイズを追加する。id は呼び出し側が決める(同じ id で呼び直しても、2件にならない)。 */
@injectable()
export class AddQuizUseCase {
  constructor(@inject(QuizService) private quizService: QuizService) {}

  async execute(dto: AddQuizDto, onProgress?: (p: UploadProgress) => void): Promise<void> {
    const quizData = {
      id: dto.id,
      title: dto.title,
      question: dto.question,
      timeLimit: dto.timeLimit,
      options: dto.options.map((o) => ({
        no: o.no,
        text: o.text,
        color: o.color,
        image: o.image,
      })),
      bgm: dto.bgm,
      correctNo: dto.correctNo ?? 1,
      settings: dto.settings
        ? {
            correctBgm: dto.settings.correctBgm ?? null,
            prizeImage: dto.settings.prizeImage ?? null,
            prizeName: dto.settings.prizeName ?? null,
            prizeBgm: dto.settings.prizeBgm ?? null,
            introBgm: dto.settings.introBgm ?? null,
            rankingBgm: dto.settings.rankingBgm ?? null,
          }
        : undefined,
    };

    await this.quizService.saveQuiz(new Quiz(quizData), undefined, onProgress);
  }
}
