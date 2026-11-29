/** 対話入力。端末(TTY)では伏せ字の入力ができ、端末でなければ標準入力を1行ずつ読む。 */
import { createInterface } from "node:readline";
import type { Interface } from "node:readline";

export interface Prompter {
  /** 端末から対話で入力できるか。 */
  readonly interactive: boolean;
  /** 質問して1行読む。入力が終わっていれば null。`mask` なら入力を `*` で表示する。 */
  ask(question: string, options?: { mask?: boolean }): Promise<string | null>;
  close(): void;
}

type Input = NodeJS.ReadStream;
type Output = NodeJS.WritableStream;

function askMasked(input: Input, output: Output, question: string): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let value = "";
    input.setEncoding("utf8");
    // 質問を出す前に端末の表示を止める(出した直後の入力や貼り付けが、そのまま画面に出ないように)
    input.setRawMode(true);
    output.write(question);
    input.resume();
    const finish = (): void => {
      input.removeListener("data", onData);
      input.setRawMode(false);
      input.pause();
      output.write("\n");
    };
    const onData = (chunk: string): void => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") {
          finish();
          return resolve(value);
        }
        if (ch === "\u0003") {
          finish();
          return reject(new Error("中止しました"));
        }
        if (ch === "\u007f" || ch === "\b") {
          if (value.length > 0) {
            value = [...value].slice(0, -1).join("");
            output.write("\b \b");
          }
        } else if (ch >= " ") {
          value += ch;
          output.write("*");
        }
      }
    };
    input.on("data", onData);
  });
}

/** 標準入力・標準出力を使う入力係を作る。 */
export function createPrompter(input: Input = process.stdin, output: Output = process.stdout): Prompter {
  const interactive = Boolean(input.isTTY);
  // 端末でないときは、先読みされた行を失わないように、1つの読み取り口を使い続ける
  let reader: Interface | null = null;
  let lines: AsyncIterator<string> | null = null;
  return {
    interactive,
    async ask(question, options = {}) {
      if (!interactive) {
        reader ??= createInterface({ input, crlfDelay: Infinity });
        lines ??= reader[Symbol.asyncIterator]();
        output.write(question);
        const next = await lines.next();
        output.write("\n");
        return next.done ? null : next.value;
      }
      if (options.mask) return askMasked(input, output, question);
      const one = createInterface({ input, output });
      return new Promise((resolve) => {
        let answered = false;
        one.on("close", () => {
          if (!answered) resolve(null);
        });
        // Ctrl+C は入力の終わりとして扱う(中止の後始末を通すため。受け取らないと、答えを待ったまま終了する)
        one.on("SIGINT", () => one.close());
        one.question(question, (answer) => {
          answered = true;
          one.close();
          resolve(answer);
        });
      });
    },
    close() {
      reader?.close();
    },
  };
}
