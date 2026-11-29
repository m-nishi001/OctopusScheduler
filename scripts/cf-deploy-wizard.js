#!/usr/bin/env node
/**
 * Cloudflare 環境の構築・更新・削除を、対話メニューで行うウィザード。ふつうは deploy/setup-cloudflare.{bat,ps1,sh} から起動する。
 * 実際の作成・デプロイ・削除は scripts/cf-env.js(子プロセス)が行う。ここは、ログイン・R2・ビルド済みの確認と、入力の受け付けを担う。
 *
 * 作る環境は prod も staging も空の状態(管理者だけ。テストデータなし)。
 * 初期管理者のパスワードは子プロセスの環境変数で渡し、引数・ファイルには残さない。
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUILT_FILES } from "./lib/deploy-files.js";
import { getEnvironment } from "./lib/environments.js";
import { npmToolCommand } from "./lib/npm-cli.js";
import { createPrompter } from "./lib/prompt.js";
import { runWranglerAsync, wranglerCommand } from "./lib/wrangler.js";
import { planTargets } from "./teardown-cloudflare.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** ウィザードで扱う環境(dev は開発者が npm run dev:up で使う)。 */
const TARGETS = ["prod", "staging"];
const MIN_PASSWORD_LENGTH = 8;
const PASSWORD_ATTEMPTS = 3;

export const USAGE = `使い方: node scripts/cf-deploy-wizard.js [コマンド] [options]

コマンド(省略するとメニューを表示):
  prod                    本番環境を構築・更新する
  staging                 検証環境を構築・更新する
  delete <prod|staging>   環境を削除する
  login                   Cloudflare のログイン状態を確認・再ログインする

options:
  --rebuild               ビルドし直してから構築する(ソースがあるフォルダだけ)
  --check-only            ビルド済み一式の確認だけをする(Cloudflare に接続しない)
  --yes                   delete staging の確認を省く(prod の削除は常に Worker 名の入力が必要)
  --help                  この説明を表示する

初期管理者のパスワードは、環境変数 OCTOPUS_BOOTSTRAP_ADMIN_PASSWORD か、伏せ字の対話入力で受け取ります。
`;

export const MENU = `
何をしますか?
  1. 本番環境を構築・更新する (prod)
  2. 検証環境を構築・更新する (staging)
  3. 環境を削除する
  4. Cloudflare のログイン状態を確認・再ログインする
  0. 終了`;

export function parseWizardArgs(argv) {
  const out = { command: null, target: null, rebuild: false, checkOnly: false, yes: false, help: false };
  const positional = [];
  for (const arg of argv) {
    if (arg === "--rebuild") out.rebuild = true;
    else if (arg === "--check-only") out.checkOnly = true;
    else if (arg === "--yes") out.yes = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg.startsWith("-")) throw new Error(`不明な引数: ${arg}(--help で使い方を表示します)`);
    else positional.push(arg);
  }
  const [command = null, ...rest] = positional;
  if (command !== null && ![...TARGETS, "delete", "login"].includes(command)) throw new Error(`不明なコマンド: ${command}(--help で使い方を表示します)`);
  out.command = command;
  if (command === "delete") {
    out.target = rest.shift() ?? null;
    if (!TARGETS.includes(out.target)) throw new Error(`削除する環境を指定してください: delete <${TARGETS.join("|")}>`);
  }
  if (rest.length > 0) throw new Error(`余分な引数があります: ${rest.join(" ")}`);
  return out;
}

/** 足りないビルド成果物(ルートからの相対パス)。 */
export function missingBuildFiles(root, exists = existsSync) {
  return BUILT_FILES.filter((path) => !exists(join(root, path)));
}

/** `wrangler whoami` は未ログインでも成功で終わるので、出力の文言も見る。 */
export function isLoggedIn(result) {
  return result.ok && !/not authenticated/i.test(result.output);
}

/** アカウントで R2 がまだ有効になっていないときのエラーか。 */
export function isR2NotEnabled(text) {
  return /enable R2|code:\s*10042/i.test(text);
}

export function renderUrlBanner(env, url) {
  const line = "=".repeat(Math.max(60, (url?.length ?? 0) + 6));
  if (!url) {
    return ["", line, `  ${env.name} の構築が終わりました。`, "  公開 URL を取得できませんでした。Cloudflare ダッシュボードの Workers で確認してください。", line].join("\n");
  }
  return [
    "",
    line,
    `  ${env.name} の構築が終わりました。アプリの公開 URL:`,
    "",
    `   ${url}`,
    "",
    "  この URL を管理シートの「設定」シート「アプリの公開URL」欄に貼り付けてください。",
    "  (公開直後は、数十秒ほど開けないことがあります)",
    line,
  ].join("\n");
}

const errorText = (error) => `${error.stdout ?? ""}${error.stderr ?? ""}` || String(error.message ?? error);

/** 実際の wrangler・子プロセス・ファイルを使う依存(テストでは差し替える)。 */
export function defaultDeps() {
  const inherit = (file, args, { cwd = ROOT, env = process.env } = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn(file, args, { cwd, env, stdio: "inherit" });
      child.on("error", reject);
      child.on("exit", (code) => resolve(code ?? 1));
    });
  return {
    root: ROOT,
    env: process.env,
    print: (line) => console.log(line),
    prompter: createPrompter(),
    exists: existsSync,
    readText: (path) => readFileSync(path, "utf8"),
    // 出力を読み取る wrangler の実行
    wrangler: async (args) => {
      try {
        return { ok: true, output: await runWranglerAsync(args, { cwd: ROOT }) };
      } catch (error) {
        return { ok: false, output: errorText(error) };
      }
    },
    // 画面と入力をそのまま渡す実行(ログイン・構築・削除・ビルド)
    wranglerInteractive: (args) => {
      const [file, prefix] = wranglerCommand();
      return inherit(file, [...prefix, ...args]);
    },
    npm: (args) => {
      const [file, prefix] = npmToolCommand("npm");
      return inherit(file, [...prefix, ...args]);
    },
    node: (args, options) => inherit(process.execPath, args, options),
  };
}

function printWranglerFailure(deps, output) {
  deps.print(output.trim());
  if (/more than one account/i.test(output)) {
    deps.print("");
    deps.print("複数の Cloudflare アカウントがあります。使うアカウントの ID を環境変数 CLOUDFLARE_ACCOUNT_ID に設定して、もう一度実行してください。");
  }
}

async function login(deps) {
  deps.print("ブラウザが開くので Cloudflare にログインし、Allow を押してください。");
  if ((await deps.wranglerInteractive(["login"])) !== 0 || !isLoggedIn(await deps.wrangler(["whoami"]))) {
    deps.print("Cloudflare にログインできませんでした。インターネット接続を確認して、もう一度実行してください。");
    return false;
  }
  deps.print("Cloudflare にログインしました。");
  return true;
}

async function ensureLogin(deps) {
  deps.print("Cloudflare のログイン状態を確認しています(初回は準備に数分かかることがあります)...");
  return isLoggedIn(await deps.wrangler(["whoami"])) || login(deps);
}

async function ensureR2(deps) {
  deps.print("R2(ファイルの保存先)を確認しています...");
  const result = await deps.wrangler(["r2", "bucket", "list"]);
  if (result.ok) return true;
  if (isR2NotEnabled(result.output)) {
    deps.print("R2 がまだ有効になっていません。Cloudflare ダッシュボードで R2 を有効化してから、もう一度実行してください(無料枠あり。支払い方法の登録を求められます)。");
  } else {
    printWranglerFailure(deps, result.output);
    deps.print("R2 を確認できませんでした。");
  }
  return false;
}

async function ensureBuilt(deps, { rebuild }) {
  const missing = missingBuildFiles(deps.root, deps.exists);
  if (!rebuild && missing.length === 0) {
    deps.print("ビルド済みの一式を使います。");
    return true;
  }
  if (!deps.exists(join(deps.root, "apps"))) {
    deps.print("ビルド済み一式が見つかりません。配布 ZIP を取り直してください。");
    if (missing.length > 0) deps.print(`  足りないファイル: ${missing.join(", ")}`);
    else deps.print("  このフォルダにはソースが無いので、ビルドし直せません(--rebuild は使えません)。");
    return false;
  }
  deps.print("ビルドします(数分かかります)...");
  for (const args of [["ci"], ["run", "build"]]) {
    if ((await deps.npm(args)) !== 0) {
      deps.print(`npm ${args.join(" ")} に失敗しました。上の表示を確認してください。`);
      return false;
    }
  }
  const stillMissing = missingBuildFiles(deps.root, deps.exists);
  if (stillMissing.length > 0) deps.print(`ビルドしても足りないファイルがあります: ${stillMissing.join(", ")}`);
  return stillMissing.length === 0;
}

/** 初期管理者のパスワード。中止・失敗なら null。 */
async function askPassword(deps) {
  const given = deps.env.OCTOPUS_BOOTSTRAP_ADMIN_PASSWORD;
  if (given) {
    if (given.length >= MIN_PASSWORD_LENGTH) return given;
    deps.print(`OCTOPUS_BOOTSTRAP_ADMIN_PASSWORD は ${MIN_PASSWORD_LENGTH} 文字以上にしてください。`);
    return null;
  }
  if (!deps.prompter.interactive) {
    deps.print("端末から入力できないため、環境変数 OCTOPUS_BOOTSTRAP_ADMIN_PASSWORD で初期管理者のパスワードを指定してください。");
    return null;
  }
  for (let attempt = 0; attempt < PASSWORD_ATTEMPTS; attempt++) {
    const first = await deps.prompter.ask(`初期管理者のパスワード(${MIN_PASSWORD_LENGTH} 文字以上): `, { mask: true });
    if (first === null) return null;
    if (first.length < MIN_PASSWORD_LENGTH) {
      deps.print(`${MIN_PASSWORD_LENGTH} 文字以上にしてください。`);
      continue;
    }
    const second = await deps.prompter.ask("確認のため、もう一度: ", { mask: true });
    if (second === null) return null;
    if (first === second) return first;
    deps.print("2回の入力が一致しません。");
  }
  deps.print("パスワードを設定できませんでした。");
  return null;
}

async function deploy(deps, name, { rebuild }) {
  const env = getEnvironment(name);
  if (!(await ensureLogin(deps)) || !(await ensureR2(deps)) || !(await ensureBuilt(deps, { rebuild }))) return 1;

  deps.print("");
  deps.print(`${name} を空の状態(管理者だけ。テストデータなし)で構築・更新します。`);
  deps.print("すでに作ってある環境を更新するときも入力が必要ですが、管理者のパスワードは変わりません。");
  const password = await askPassword(deps);
  if (password === null) return 1;

  const args = [join(deps.root, "scripts", "cf-env.js"), name, "up", ...(env.seed ? ["--no-seed"] : [])];
  const code = await deps.node(args, { cwd: deps.root, env: { ...deps.env, OCTOPUS_BOOTSTRAP_ADMIN_PASSWORD: password } });
  if (code !== 0) {
    deps.print("");
    deps.print("構築に失敗しました。上の表示を確認して、もう一度実行してください(何度実行しても大丈夫です)。");
    deps.print("  ・workers.dev の登録を求められた場合: Cloudflare ダッシュボードの「Workers & Pages」を一度開いて、サブドメインを登録します");
    deps.print("  ・「dist は … からビルドされています」と出た場合: --rebuild を付けて実行します");
    return code;
  }
  const urlPath = join(deps.root, ".wrangler", `${name}-url`);
  deps.print(renderUrlBanner(env, deps.exists(urlPath) ? deps.readText(urlPath).trim() : null));
  deps.print(`  管理者 ID: ${deps.env.OCTOPUS_BOOTSTRAP_ADMIN_ID?.trim() || "admin"}`);
  return 0;
}

async function remove(deps, name, { yes }) {
  const env = getEnvironment(name);
  if (!(await ensureLogin(deps))) return 1;
  // Worker 名の入力確認は、prod は cf-env.js が行う。確認の無い環境はここで足す
  if (!env.confirmDown && !yes) {
    deps.print(`次の ${name} リソースを削除します(データは元に戻せません):`);
    for (const target of planTargets({ workerName: env.workerName, d1Name: env.d1Name, bucket: env.bucket, keepBucket: false })) deps.print(`  - ${target}`);
    const typed = await deps.prompter.ask(`続けるには Worker 名 "${env.workerName}" を入力してください: `);
    if (typed?.trim() !== env.workerName) {
      deps.print("中止しました。");
      return 1;
    }
  }
  return deps.node([join(deps.root, "scripts", "cf-env.js"), name, "down"], { cwd: deps.root, env: deps.env });
}

async function manageLogin(deps) {
  deps.print("Cloudflare のログイン状態を確認しています...");
  const current = await deps.wrangler(["whoami"]);
  if (!isLoggedIn(current)) return (await login(deps)) ? 0 : 1;
  deps.print(current.output.trim());
  const answer = await deps.prompter.ask("ログアウトして、ログインし直しますか? [y/N]: ");
  if (!["y", "yes"].includes(answer?.trim().toLowerCase())) return 0;
  await deps.wranglerInteractive(["logout"]);
  return (await login(deps)) ? 0 : 1;
}

async function askDeleteTarget(deps) {
  const answer = (await deps.prompter.ask("削除する環境(1: 本番 prod / 2: 検証 staging / それ以外: 戻る): "))?.trim().toLowerCase();
  return { 1: "prod", 2: "staging", prod: "prod", staging: "staging" }[answer] ?? null;
}

/** メニューを繰り返す。終了コードは最後に実行した操作のもの。 */
async function menu(deps, options) {
  let code = 0;
  for (;;) {
    deps.print(MENU);
    const choice = (await deps.prompter.ask("番号を入力してください: "))?.trim();
    if (choice === undefined || choice === "0") return code;
    try {
      if (choice === "1" || choice === "2") code = await deploy(deps, TARGETS[Number(choice) - 1], options);
      else if (choice === "3") {
        const target = await askDeleteTarget(deps);
        if (target) code = await remove(deps, target, { yes: false });
      } else if (choice === "4") code = await manageLogin(deps);
      else deps.print("0〜4 の番号を入力してください。");
    } catch (error) {
      deps.print(`エラー: ${error.message}`);
      code = 1;
    }
  }
}

/** 引数を解釈して実行し、終了コードを返す。 */
export async function runWizard(argv, deps) {
  try {
    const options = parseWizardArgs(argv);
    if (options.help) {
      deps.print(USAGE);
      return 0;
    }
    if (options.checkOnly) {
      const missing = missingBuildFiles(deps.root, deps.exists);
      if (missing.length === 0) {
        deps.print("確認できました: ビルド済みの一式が揃っています(Cloudflare には接続していません)。");
        return 0;
      }
      deps.print("ビルド済み一式が見つかりません。配布 ZIP を取り直すか、ソースがある場合は npm ci && npm run build を実行してください。");
      deps.print(`  足りないファイル: ${missing.join(", ")}`);
      return 1;
    }
    if (options.command === "delete") return await remove(deps, options.target, options);
    if (options.command === "login") return await manageLogin(deps);
    if (options.command) return await deploy(deps, options.command, options);
    return await menu(deps, options);
  } catch (error) {
    deps.print(`エラー: ${error.message}`);
    return 1;
  }
}

/** このファイルが `node` で直接起動されたか(シンボリックリンク経由の起動も含める)。 */
function startedDirectly() {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedDirectly()) {
  const deps = defaultDeps();
  try {
    process.exitCode = await runWizard(process.argv.slice(2), deps);
  } finally {
    deps.prompter.close();
  }
}
