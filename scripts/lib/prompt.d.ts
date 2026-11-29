export interface Prompter {
  /** 端末から対話で入力できるか。 */
  readonly interactive: boolean;
  /** 質問して1行読む。入力が終わっていれば null。`mask` なら入力を `*` で表示する。 */
  ask(question: string, options?: { mask?: boolean }): Promise<string | null>;
  close(): void;
}

/** 標準入力・標準出力を使う入力係を作る。 */
export function createPrompter(input?: NodeJS.ReadStream, output?: NodeJS.WritableStream): Prompter;
