/**
 * データアップローダー(`upload-data.mjs`)の入口。シートが出力した7種のファイルを、決まった順にアプリへ投入する。
 * ビルドすると依存の無い1つのファイルになり、Node.js だけで動く(`scripts/build-uploader.mjs`)。
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import type { ImportMode } from "../../packages/table-io/src/table";
import { normalizeAppUrl } from "./app-url";
import { countReplaceDeletes, DELETING_CATEGORIES, importCategory } from "./categories";
import type { ImportContext } from "./categories";
import { CATEGORIES, discoverFiles } from "./file-discovery";
import type { Category, DirEntry, Discovery } from "./file-discovery";
import { createRemotePorts } from "./ports";
import { createPrompter } from "../lib/prompt.js";
import type { Prompter } from "../lib/prompt.js";
import { AuthError, createRemoteClient, InvalidCredentialsError, LoginLockedError } from "./remote-client";
import type { LoginMember, RemoteClient, RemoteClientOptions } from "./remote-client";

/** 対話でパスワードを間違えたとき、入力し直せる回数を含めた試行の上限。 */
export const MAX_LOGIN_ATTEMPTS = 3;

export const USAGE = `使い方: node upload-data.mjs [options]

  --url <URL>             アプリの公開 URL(省略時は config.json の appUrl → 対話入力)
  --dir <PATH>            7種のファイルがあるフォルダ(既定: 現在のフォルダ)
  --config <PATH>         config.json のパス(appUrl と mode を読む。引数が優先)
  --id <ADMIN_ID>         管理者 ID(環境変数 OCTOPUS_ADMIN_ID でも可。省略時は対話入力)
  --password <PW>         管理者パスワード(プロセス一覧に見えるので非推奨。
                          環境変数 OCTOPUS_ADMIN_PASSWORD か、伏せ字の対話入力を使ってください)
  --mode <upsert|replace> 取り込みモード(既定: upsert)。replace はファイルに無い項目を削除します
  --only <list>           指定した種類だけ投入する(カンマ区切り。例: members,quizzes)
  --yes                   実行前の確認を省く(自動化用)
  --help                  この説明を表示する

投入する順番とファイル名:
  assets.zip(または assets-1.zip, assets-2.zip …), events.zip, members.zip,
  jackpot-members.csv, prizes.zip, screens.zip, quizzes.zip
`;

export interface CliDeps {
  env?: Record<string, string | undefined>;
  print?: (line: string) => void;
  prompter?: Prompter;
  /** HTTP と時計の差し替え(テスト用)。 */
  client?: Pick<RemoteClientOptions, "fetch" | "sleep" | "now">;
}

interface Options {
  url?: string;
  dir: string;
  id?: string;
  password?: string;
  mode: ImportMode;
  only: ReadonlySet<Category>;
  yes: boolean;
}

type Outcome = { category: Category } & ({ state: "ok"; note: string } | { state: "failed"; note: string } | { state: "skipped"; note: string });

async function readConfig(path: string): Promise<{ appUrl?: string; mode?: string }> {
  let value: unknown;
  try {
    value = JSON.parse((await readFile(path, "utf8")).replace(/^\ufeff/, ""));
  } catch (e) {
    throw new Error(`設定ファイルを読めません: ${path}(${(e as Error).message})`);
  }
  const config = (value ?? {}) as { appUrl?: unknown; mode?: unknown };
  return {
    appUrl: typeof config.appUrl === "string" && config.appUrl.trim() ? config.appUrl : undefined,
    mode: typeof config.mode === "string" && config.mode.trim() ? config.mode.trim() : undefined,
  };
}

async function parseOptions(argv: readonly string[]): Promise<Options | "help"> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      url: { type: "string" },
      dir: { type: "string" },
      config: { type: "string" },
      id: { type: "string" },
      password: { type: "string" },
      mode: { type: "string" },
      only: { type: "string" },
      yes: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return "help";
  const config = values.config ? await readConfig(values.config) : {};
  const mode = values.mode ?? config.mode ?? "upsert";
  if (mode !== "upsert" && mode !== "replace") throw new Error(`mode は upsert か replace です: ${mode}`);
  const only = values.only === undefined ? [...CATEGORIES] : values.only.split(",").map((s) => s.trim()).filter(Boolean);
  const unknown = only.filter((c) => !(CATEGORIES as readonly string[]).includes(c));
  if (unknown.length > 0 || only.length === 0) {
    throw new Error(`--only に指定できるのは ${CATEGORIES.join(", ")} です: ${unknown.join(", ")}`);
  }
  return {
    url: values.url ?? config.appUrl,
    dir: resolve(values.dir ?? "."),
    id: values.id,
    password: values.password,
    mode,
    only: new Set(only as Category[]),
    yes: values.yes === true,
  };
}

async function listDirectory(dir: string): Promise<DirEntry[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => {
    throw new Error(`フォルダを読めません: ${dir}`);
  });
  return Promise.all(
    entries.map(async (e) => {
      const info = await stat(join(dir, e.name)).catch(() => null);
      return { name: e.name, size: info?.size ?? 0, mtimeMs: info?.mtimeMs ?? 0, isDirectory: info?.isDirectory() ?? e.isDirectory() };
    })
  );
}

const formatSize = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`;

const formatTime = (ms: number): string => {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** 全角を2文字分として、右を空白で埋める。 */
const padWide = (text: string, width: number): string => {
  const used = [...text].reduce((n, ch) => n + (ch.charCodeAt(0) > 0xff ? 2 : 1), 0);
  return text + " ".repeat(Math.max(1, width - used));
};

/** ログインする。同じ入力は送り直さない(続けて間違えるとロックされる)。 */
async function logIn(client: RemoteClient, options: Options, env: NonNullable<CliDeps["env"]>, prompter: Prompter, print: (line: string) => void): Promise<LoginMember> {
  const givenId = options.id ?? (env.OCTOPUS_ADMIN_ID || undefined);
  const givenPassword = options.password ?? (env.OCTOPUS_ADMIN_PASSWORD || undefined);
  for (let attempt = 1; ; attempt++) {
    const id = givenId ?? (await prompter.ask("管理者 ID: "))?.trim();
    const password = givenPassword ?? (await prompter.ask("管理者パスワード: ", { mask: true }));
    if (!id || !password) throw new Error("管理者 ID とパスワードを入力してください");
    try {
      return await client.login(id, password);
    } catch (e) {
      if (e instanceof LoginLockedError) throw new Error("失敗が続いたためロックされています。15 分ほど待ってから実行してください");
      if (!(e instanceof InvalidCredentialsError)) throw e;
      // 入力し直せるのは、パスワードを対話で入力したときだけ
      const retry = prompter.interactive && givenPassword === undefined && attempt < MAX_LOGIN_ATTEMPTS;
      if (!retry) throw new Error("管理者 ID かパスワードが違います");
      print("管理者 ID かパスワードが違います。もう一度入力してください");
    }
  }
}

async function run(options: Options, deps: Required<Pick<CliDeps, "env" | "print" | "prompter">> & Pick<CliDeps, "client">): Promise<number> {
  const { env, print, prompter } = deps;
  const entries = await listDirectory(options.dir);
  const discovery = discoverFiles(entries);
  const targets = CATEGORIES.filter((c) => options.only.has(c) && discovery.found.has(c));

  print(`フォルダ: ${options.dir}`);
  print("");
  print("検出されたファイル:");
  print(`  ${padWide("対象", 18)}${padWide("ファイル名", 24)}${padWide("サイズ", 12)}更新日時`);
  for (const category of targets) {
    for (const file of discovery.found.get(category)!) {
      print(`  ${padWide(category, 18)}${padWide(file.name, 24)}${padWide(formatSize(file.size), 12)}${formatTime(file.mtimeMs)}`);
    }
  }
  if (discovery.ignored.length > 0) print(`警告: 次のファイルは対象外のため無視します: ${discovery.ignored.join(", ")}`);
  if (targets.length === 0) {
    print("投入するファイルがありません。シートで出力したファイルがあるフォルダを指定してください");
    return 1;
  }
  print("");

  const url = options.url ?? (await prompter.ask("アプリの公開 URL: "));
  if (!url?.trim()) throw new Error("アプリの公開 URL を指定してください");
  const baseUrl = normalizeAppUrl(url);
  const client = createRemoteClient({ ...deps.client, baseUrl, log: (m) => print(`  ${m}`) });
  print(`接続先: ${baseUrl}`);
  await client.checkReachable();
  const member = await logIn(client, options, env, prompter, print);
  // ログインしたあとは、どの終わり方でもログアウトする
  try {
    if (!member.isAdmin) throw new Error("管理者のアカウントでログインしてください");
    return await upload(options, discovery, targets, client, member, print, prompter);
  } finally {
    await client.logout();
  }
}

/** ログインしたあとの本体: 確認して、順に投入し、結果を表示する。 */
async function upload(
  options: Options,
  discovery: Discovery,
  targets: readonly Category[],
  client: RemoteClient,
  member: LoginMember,
  print: (line: string) => void,
  prompter: Prompter
): Promise<number> {

  const filesOf = (category: Category): Promise<File[]> =>
    Promise.all(
      discovery.found.get(category)!.map(async (f) => new File([(await readFile(join(options.dir, f.name))) as BlobPart], f.name))
    );
  let lastProgress = "";
  const context: ImportContext = {
    ports: createRemotePorts(client),
    currentUserId: member.id,
    mode: options.mode,
    progress: (message) => {
      // 件数の表示は、種類が変わるときだけ出す(1件ごとには出さない)
      const kind = message.replace(/\(\d+\/\d+\)/, "");
      if (kind !== lastProgress) print(`  ${kind}`);
      lastProgress = kind;
    },
  };

  if (options.mode === "replace") {
    print("モード: replace(ファイルに無い項目を削除します。members では人が削除されます)");
    for (const category of targets) {
      if (!DELETING_CATEGORIES.includes(category) || discovery.problems.has(category)) continue;
      const count = await countReplaceDeletes(category, await filesOf(category), context);
      print(`  ${category}: ${count === null ? "削除の件数を確認できません" : `${count} 件を削除`}`);
    }
  } else {
    print("モード: upsert(追加と更新だけ。削除しません)");
  }
  if (!options.yes) {
    const answer = await prompter.ask("開始しますか? [Enter/Y で開始、それ以外で中止]: ");
    if (answer === null || !["", "y", "yes"].includes(answer.trim().toLowerCase())) {
      print("中止しました。何も書き込んでいません");
      return 1;
    }
  }

  const outcomes: Outcome[] = [];
  let aborted = false;
  for (const category of CATEGORIES) {
    const skip = (note: string) => outcomes.push({ category, state: "skipped", note });
    if (!options.only.has(category)) skip("--only の対象外");
    else if (!discovery.found.has(category)) skip("ファイルなし");
    else if (aborted) skip("認証エラーのため中止");
    else {
      print("");
      print(`[${category}] 投入しています`);
      lastProgress = "";
      try {
        const problem = discovery.problems.get(category);
        if (problem) throw new Error(problem);
        const result = await importCategory(category, await filesOf(category), context);
        outcomes.push({ category, state: "ok", note: [result.summary, ...result.details].join(" / ") });
        print(`[${category}] 成功`);
      } catch (e) {
        const note = (e as Error).message;
        outcomes.push({ category, state: "failed", note });
        print(`[${category}] 失敗: ${note}`);
        if (e instanceof AuthError) aborted = true;
      }
      if (client.authFailed) aborted = true;
    }
  }

  // 開いている画面へ、取り込んだ種類を一度だけ知らせる(失敗しても投入結果は変えない)
  const imported = [...new Set(outcomes.filter((o) => o.state === "ok").map((o) => (o.category === "jackpot-members" ? "members" : o.category)))];
  if (imported.length > 0 && !aborted) {
    try {
      await client.rpc("sessionHub_notifyDataUpdated", { categories: imported });
    } catch (e) {
      print(`画面への更新通知に失敗しました(投入は完了しています): ${(e as Error).message}`);
    }
  }

  print("");
  print("結果:");
  const labels = { ok: "成功", failed: "失敗", skipped: "スキップ" } as const;
  for (const o of outcomes) print(`  ${padWide(o.category, 18)}${labels[o.state]}（${o.note.replace(/\n/g, "\n    ")}）`);
  if (aborted) print("認証エラーのため、残りの投入を中止しました");
  if (outcomes.some((o) => o.state === "failed")) {
    print("直してからもう一度実行してください。成功した分は繰り返しても重複しません");
    return 1;
  }
  print("すべて完了しました");
  return 0;
}

/** コマンドを実行して、終了コードを返す。 */
export async function runCli(argv: readonly string[], deps: CliDeps = {}): Promise<number> {
  const print = deps.print ?? ((line: string) => console.log(line));
  let prompter = deps.prompter;
  try {
    const options = await parseOptions(argv);
    if (options === "help") {
      print(USAGE);
      return 0;
    }
    prompter ??= createPrompter();
    return await run(options, { env: deps.env ?? process.env, print, prompter, client: deps.client });
  } catch (e) {
    print(`エラー: ${(e as Error).message}`);
    return 1;
  } finally {
    if (!deps.prompter) prompter?.close();
  }
}

/** このファイルが `node` で直接起動されたか。 */
function startedDirectly(): boolean {
  try {
    return !!process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (startedDirectly()) {
  void runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
