import type { UnloadedFiles } from "../../model/quiz";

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
}

export interface AddQuizDto {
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
}

export interface DeleteQuizDto {
  ids: string[];
}
