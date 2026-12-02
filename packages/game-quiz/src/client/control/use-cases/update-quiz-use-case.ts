import { injectable, inject } from "tsyringe";
import type { UpdateQuizDto } from "../dto/quiz-dto";
import type { UploadProgress } from "@octopus/sync-engine";
import { Quiz } from "../../model/quiz";
import { QuizService } from "../../model/quiz-service";

/** クイズを更新する。 */
@injectable()
export class UpdateQuizUseCase {
  constructor(@inject(QuizService) private quizService: QuizService) {}

  async execute(dto: UpdateQuizDto, onProgress?: (p: UploadProgress) => void): Promise<void> {
    const updatedQuiz = {
      id: dto.id,
      title: dto.title,
      question: dto.question,
      options: dto.options.map((o) => ({
        no: o.no,
        text: o.text,
        color: o.color,
        image: o.image,
        unloadedImage: o.unloadedImage,
      })),
      unloaded: dto.unloaded,
      timeLimit: dto.timeLimit,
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

    const quizInstance = new Quiz(updatedQuiz);

    await this.quizService.saveQuiz(quizInstance, dto.seen, onProgress);
  }
}
