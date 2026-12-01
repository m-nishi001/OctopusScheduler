import type { UnloadedFiles } from "../../model/quiz";
import type { QuizItem } from "../../model/quiz-record";

export interface QuizSettings {
  correctBgm: Blob | null;
  prizeImage: Blob | null;
  prizeName: string | null;
  prizeBgm: Blob | null;
  introBgm: Blob | null;
  rankingBgm: Blob | null;
}

export interface QuizDto {
  id: string;
  title: string;
  question: string;
  correctNo?: number;
  timeLimit: number;
  options: {
    no: number;
    text: string;
    color: string;
    image: Blob | null;
    unloadedImage?: string;
  }[];
  bgm: Blob | null;
  settings?: QuizSettings;
  unloaded?: UnloadedFiles;
  /** 表示している内容を読んだときの一覧の1件(保存・削除の前提)。追加中のクイズには無い。 */
  seen?: QuizItem;
}

export interface AddQuizDto {
  /** 追加の画面を開いた時点で決める(保存をやり直しても、同じクイズになる)。 */
  id: string;
  title: string;
  question: string;
  correctNo?: number;
  timeLimit: number;
  options: {
    no: number;
    text: string;
    color: string;
    image: Blob | null;
    unloadedImage?: string;
  }[];
  bgm: Blob | null;
  settings?: QuizSettings;
}

export interface UpdateQuizDto {
  id: string;
  title: string;
  question: string;
  correctNo?: number;
  timeLimit: number;
  options: {
    no: number;
    text: string;
    color: string;
    image: Blob | null;
    unloadedImage?: string;
  }[];
  bgm: Blob | null;
  settings?: QuizSettings;
  unloaded?: UnloadedFiles;
  seen?: QuizItem;
}

export interface DeleteQuizDto {
  /** 消すクイズの、表示していた内容。 */
  items: QuizItem[];
}
