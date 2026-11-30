#!/usr/bin/env node
/**
 * Cloudflare 上の環境(dev / staging / prod)の構築・更新・削除。環境ごとに Worker・D1・R2・Durable Object・レート制限が別。
 * 環境の定義は scripts/lib/environments.js(純粋なデータ表)。
 *
 *   npm run deploy:dev | deploy:staging | deploy:prod
 *       (ソースがあれば)ビルド → D1/R2 作成 → wrangler.<env>.toml 生成 → マイグレーション → デプロイ。作成と更新を兼ねる。
 *       どの環境も空の状態(管理者だけ)。管理者の ID は admin。パスワードは Worker Secret が未登録のときだけ自動採番して登録し、
 *       最後に URL / ID / Password を表示する(再表示できない。控え損ねたら teardown して deploy し直す)。登録済みの値は上書きしない。
 *       `--skip-build` は、呼び出し側(配布の対話ウィザード)がビルド済みのときに使う。
 *   npm run teardown:dev | teardown:staging | teardown:prod
 *       Worker / D1 / R2 を削除し、wrangler.<env>.toml も消す。prod だけは標準入力で Worker 名を入力しないと止まる。
 *
 * 認証は wrangler の通常の方法(`wrangler login` または CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID)。
 * 生成する wrangler.<env>.toml(リソースIDを含む)はコミットしない(gitignore 済み)。採番したパスワードはファイルに書かない。
 * ソース(apps/)があるフォルダでは deploy のたびに `npm run build` する(Turborepo のキャッシュが効くので、変更が無ければ速い)。
 * 無いフォルダ(配布 ZIP)では同梱の dist/cloudflare を使う。どちらも dist が現在のソース(HEAD と未コミット差分)の
 * ビルドでなければ拒否する(刻印は dist/cloudflare/build-info.json、scripts/lib/dist-stamp.js)。
 * git が使えないフォルダ(ZIP 展開)では鮮度は確かめず、ビルド成果物の有無だけを確かめる。
 *
 * 注意: R2 バケットが空でないと削除できない(wrangler に一覧・一括削除が無い)。そのため撤去時は、AWS CLI の
 * profile r2(S3 互換 API。docs/markdown/dev/dev-environment.md)でバケットを空にしてから削除する。profile が無いときの保険として、
 * dev のバケットだけは「1日で自動削除」のルールを付けてある(翌日以降にもう一度 teardown:dev すればよい)。
 * staging と prod には自動削除を付けない(deploy:staging は残っている旧ルールを外す)。
 */
import { spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { setup } from "./setup-cloudflare.js";
import { planTargets, teardown } from "./teardown-cloudflare.js";
import { assertDistReady, tryCurrentFingerprint } from "./lib/dist-stamp.js";
import { assertCommandAllowed, AUTOCLEAN_RULE, getEnvironment, isDownConfirmed, LEGACY_STAGING_RULE, lifecyclePolicy, requiresTypedConfirmation, resolveCustomDomain, toEnvTemplate } from "./lib/environments.js";
import { npmToolCommand } from "./lib/npm-cli.js";
import { emptyBucket } from "./lib/r2-s3.js";
import { runWrangler, runWranglerAsync } from "./lib/wrangler.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** 初期管理者の ID(アプリ側も固定。packages/accounts の BOOTSTRAP_ADMIN_ID と同じ値)。 */
const ADMIN_ID = "admin";
/** 初期管理者のパスワードを登録する Worker Secret の名前。 */
const PASSWORD_SECRET = "OCTOPUS_BOOTSTRAP_ADMIN_PASSWORD";
/** コピー&ペーストしやすいように、パスワードは英数字だけにする。 */
const PASSWORD_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** R2 バケットの自動削除ルール名。 */
export const LIFECYCLE_RULE = AUTOCLEAN_RULE;

/** 自動削除ルールの追加コマンド引数(dev だけ)。 */
export function lifecycleArgs(bucket) {
  return ["r2", "bucket", "lifecycle", "add", bucket, LIFECYCLE_RULE, "--expire-days", "1", "--force"];
}

/** 旧 staging の自動削除ルールの削除コマンド引数。 */
export function lifecycleRemoveArgs(bucket) {
  return ["r2", "bucket", "lifecycle", "remove", bucket, "--name", LEGACY_STAGING_RULE];
}

/** ルールが既にあって追加に失敗したのは問題ない。それ以外の失敗は例外にする。 */
export function ensureLifecycle(run, bucket) {
  try {
    run(lifecycleArgs(bucket));
  } catch (error) {
    if (!isLifecycleRuleExists(error)) throw error;
  }
}

/** ensureLifecycle の非同期版(`run` が Promise を返す)。 */
export async function ensureLifecycleAsync(run, bucket) {
  try {
    await run(lifecycleArgs(bucket));
  } catch (error) {
    if (!isLifecycleRuleExists(error)) throw error;
  }
}

/** 旧ルールが無くて削除に失敗したのは問題ない。それ以外の失敗は例外にする。 */
export async function removeLegacyLifecycleAsync(run, bucket) {
  try {
    await run(lifecycleRemoveArgs(bucket));
  } catch (error) {
    if (!isLifecycleRuleMissing(error)) throw error;
  }
}

/** 環境の方針(lifecyclePolicy)に従って自動削除ルールを整える。none なら何もしない。 */
export async function applyLifecyclePolicy(run, env) {
  const policy = lifecyclePolicy(env);
  if (policy === "add") await ensureLifecycleAsync(run, env.bucket);
  else if (policy === "remove") await removeLegacyLifecycleAsync(run, env.bucket);
  return policy;
}

function errorText(error) {
  return `${error.stderr ?? ""}${error.stdout ?? ""}${error.message ?? ""}`;
}

function isLifecycleRuleExists(error) {
  return /already exists|must be unique|duplicate/i.test(errorText(error));
}

function isLifecycleRuleMissing(error) {
  return /not found|does not exist|doesn't exist|no such|no lifecycle|no rule|10064/i.test(errorText(error));
}

/** `wrangler deploy` の出力から公開URLを取り出す。無ければ null。 */
export function parseDeployUrl(output) {
  const m = output.match(/https:\/\/[A-Za-z0-9.-]+\.workers\.dev/);
  return m ? m[0] : null;
}

/** deploy の最後に表示する URL / ID / Password。password が null なら、Secret は登録済みで変えていない。 */
export function renderDeploySummary({ url, password }) {
  const lines = [
    "",
    `URL: ${url ?? "(デプロイ出力から取得できませんでした。ダッシュボードで確認してください)"}`,
    `ID: ${ADMIN_ID}`,
    `Password: ${password ?? "(設定済み・変更なし)"}`,
  ];
  if (password) lines.push("※パスワードは再表示されません。控え損ねたら teardown して deploy し直してください。");
  lines.push("");
  return lines.join("\n");
}

/** 公開 URL。独自ドメインがあればそれ、無ければ `wrangler deploy` の出力の workers.dev(取れなければ null)。 */
export function resolveDeployUrl({ domain, output }) {
  return domain ? `https://${domain}` : parseDeployUrl(output);
}

/** Cloudflare API が一時的に返す認証エラー（再実行すると通る）。 */
export function isTransientAuthError(text) {
  return /Authentication error \[code: 10000\]/.test(text);
}

/** 一時的な認証エラーのときだけ、少し待って再実行する(最大 attempts 回)。それ以外の失敗はそのまま投げる。 */
export function runWithRetry(exec, { attempts = 3, sleep = sleepSync } = {}) {
  for (let i = 1; ; i++) {
    try {
      return exec();
    } catch (error) {
      const text = `${error.stderr ?? ""}${error.stdout ?? ""}${error.message ?? ""}`;
      if (i >= attempts || !isTransientAuthError(text)) throw error;
      sleep(2000 * i);
    }
  }
}

/** runWithRetry の非同期版。 */
export async function runWithRetryAsync(exec, { attempts = 3, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let i = 1; ; i++) {
    try {
      return await exec();
    } catch (error) {
      const text = `${error.stderr ?? ""}${error.stdout ?? ""}${error.message ?? ""}`;
      if (i >= attempts || !isTransientAuthError(text)) throw error;
      await sleep(2000 * i);
    }
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** 暗号学的乱数で、英数字のパスワードを作る。 */
export function generateAdminPassword(length = 20, nextInt = randomInt) {
  return Array.from({ length }, () => PASSWORD_CHARS[nextInt(PASSWORD_CHARS.length)]).join("");
}

/** コマンドより後ろの引数を解釈する。 */
export function parseArgs(argv) {
  const out = { skipBuild: false };
  for (const arg of argv) {
    if (arg === "--skip-build") out.skipBuild = true;
    else throw new Error(`不明な引数: ${arg}(--skip-build)`);
  }
  return out;
}

/** `npm run build` を画面にそのまま出して実行し、終了コードを返す。 */
function runNpmBuild(root) {
  const [file, prefix] = npmToolCommand("npm");
  const result = spawnSync(file, [...prefix, "run", "build"], { cwd: root, stdio: "inherit" });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

/** ソース(apps/)があるフォルダでは、デプロイの前にビルドする。配布 ZIP(ソース無し)では同梱の dist をそのまま使う。 */
export function ensureBuiltIfSourceExists({ root, skipBuild = false, runBuild = runNpmBuild, exists = existsSync }) {
  if (skipBuild || !exists(join(root, "apps"))) return false;
  if (runBuild(root) !== 0) throw new Error("npm run build に失敗しました。上の表示を確認してください。");
  return true;
}

/** 環境ごとの実行コンテキスト(設定ファイル・wrangler 実行関数)。 */
function contextOf(env) {
  const tomlPath = join(ROOT, env.tomlName);
  // 標準エラーも取り込む(一時的な認証エラーの判定と、失敗時の表示のため。失敗したときは呼び出し側が中身を出す)
  const run = (args) => runWithRetry(() => runWrangler(args, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] }));
  const runAsync = (args) => runWithRetryAsync(() => runWranglerAsync(args, { cwd: ROOT }));
  return { tomlPath, run, runAsync };
}

/**
 * Promise.all と違い、失敗があっても全部が終わるまで待ってから、最初に起きた失敗を投げる。
 * 途中で投げると、呼び出し側が終了したあとも wrangler が動き続け、利用者の再実行と重なる。
 */
export async function allSettledOrThrow(promises) {
  let failure = null;
  const values = await Promise.all(
    promises.map((promise) =>
      Promise.resolve(promise).catch((error) => {
        failure ??= { error };
      })
    )
  );
  if (failure) throw failure.error;
  return values;
}

/** 各ステップの所要時間を測って表示する(`label` の処理を実行して結果を返す)。 */
async function timed(label, timings, fn) {
  const start = Date.now();
  try {
    return await fn();
  } finally {
    timings.push([label, Date.now() - start]);
  }
}

export function renderTimings(timings, totalMs) {
  const lines = timings.map(([label, ms]) => `  ${label.padEnd(12)}: ${(ms / 1000).toFixed(1)}s`);
  return ["", "所要時間(並列実行のため合計は一致しません):", ...lines, `  ${"全体".padEnd(10)}: ${(totalMs / 1000).toFixed(1)}s`].join("\n");
}

/** `wrangler secret list --format json` の出力([{ name, type }])から名前を取り出す。形が違えば例外。 */
export function parseSecretNames(output) {
  const list = JSON.parse(output);
  if (!Array.isArray(list) || !list.every((secret) => typeof secret?.name === "string")) throw new Error(`secret list の出力の形式が想定と違います: ${output.trim()}`);
  return list.map((secret) => secret.name);
}

/**
 * ブートストラップ管理者のパスワードの Secret が未登録なら、採番して登録し、その値を返す。登録済みなら何も変えず null を返す。
 * D1/R2 の有無からは推測しない(作成のあと、登録の前に失敗した環境があり得る)。
 * 有無を確認できないときは、上書きしないように例外で止める。
 */
export function ensureBootstrapSecrets({ list, put }, generate = generateAdminPassword) {
  let names;
  try {
    names = parseSecretNames(list());
  } catch (error) {
    const message = [
      "管理者パスワードの Worker Secret が登録済みか確認できなかったため、登録していません(登録済みの値は変えていません)。",
      "デプロイは終わっています。インターネット接続と Cloudflare のログインを確認して、もう一度実行してください。",
      errorText(error).trim(),
    ].join("\n");
    throw new Error(message, { cause: error });
  }
  if (names.includes(PASSWORD_SECRET)) return null;
  const password = generate();
  put(PASSWORD_SECRET, password);
  return password;
}

/** Worker Secret を登録する(値は標準入力で渡すので履歴・ファイルに残らない)。 */
function putSecret(env, name, value) {
  runWithRetry(() => runWrangler(["secret", "put", name, "--config", env.tomlName], { cwd: ROOT, input: value, stdio: ["pipe", "pipe", "pipe"] }));
}

async function deployEnv(env, { skipBuild }) {
  const startedAt = Date.now();
  const timings = [];
  await timed("build", timings, () => ensureBuiltIfSourceExists({ root: ROOT, skipBuild }));
  assertDistReady({ distDir: join(ROOT, "dist"), fingerprint: tryCurrentFingerprint(ROOT) });
  const ctx = contextOf(env);
  const domain = resolveCustomDomain(env);
  const result = setup({
    run: ctx.run,
    readTemplate: () => toEnvTemplate(readFileSync(join(ROOT, "wrangler.example.toml"), "utf8"), env, { domain }),
    existingToml: existsSync(ctx.tomlPath) ? readFileSync(ctx.tomlPath, "utf8") : null,
    d1Name: env.d1Name,
    bucket: env.bucket,
  });
  if (result.toml !== null) {
    writeFileSync(ctx.tomlPath, result.toml);
    console.log(`${env.tomlName} を生成しました。${result.created.length ? `作成: ${result.created.join(", ")}` : "既存リソースを使用"}`);
  }

  // この3つは互いに依存しない(デプロイはマイグレーション済みでなくても行える)ので並列に流す
  const [, , deployOut] = await allSettledOrThrow([
    timed("lifecycle", timings, () => applyLifecyclePolicy(ctx.runAsync, env)),
    timed("migrations", timings, () => ctx.runAsync(["d1", "migrations", "apply", "DB", "--remote", "--config", env.tomlName])),
    timed("deploy", timings, () => ctx.runAsync(["deploy", "--config", env.tomlName])),
  ]);
  // 最初のログインより前に管理者のパスワードを反映しておく。Secret が登録済みなら上書きしない。
  const password = await timed("secret", timings, async () =>
    ensureBootstrapSecrets({ list: () => ctx.run(["secret", "list", "--config", env.tomlName, "--format", "json"]), put: (name, value) => putSecret(env, name, value) })
  );
  console.log(renderTimings(timings, Date.now() - startedAt));
  // 控える値なので、いちばん最後に出す
  console.log(renderDeploySummary({ url: resolveDeployUrl({ domain, output: deployOut }), password }));
}

/** R2 バケットが空でなく削除できなかったときの、手作業での対処手順。 */
export function renderBucketNotEmptyHelp(env) {
  return [
    "",
    "R2 バケットが空でないため削除できませんでした。次の手順で対処してください。",
    `  1. Cloudflare ダッシュボード → R2 → バケット ${env.bucket} を開く`,
    "  2. 中のオブジェクトを削除して空にする(画面からバケット自体を削除してもかまいません)",
    "  3. もう一度削除を実行する。削除済みのものはスキップされ、残ったローカル設定ファイルも片付きます",
    `     ・ソースがあるフォルダ: npm run teardown:${env.name}`,
    ...(env.name === "dev" ? [] : ["     ・配布 ZIP: セットアップ(deploy/setup-cloudflare)を起動して、メニュー「3. 環境を削除する」を選ぶ"]),
    "",
    "AWS CLI の profile r2 を設定すると、次からは自動で空にします(docs/markdown/dev/dev-environment.md)。",
    ...(env.autoclean ? ["このバケットはオブジェクトが1日で自動削除されるので、翌日以降に手順 3 だけを実行する方法もあります。"] : []),
  ].join("\n");
}

/** 標準入力で Worker 名を入力させる(prod の削除)。 */
async function askTypedConfirmation(env) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(`続けるには Worker 名 "${env.workerName}" を入力してください: `);
  } finally {
    rl.close();
  }
}

async function teardownEnv(env) {
  if (requiresTypedConfirmation(env)) {
    console.log(`次の ${env.name} リソースを削除します:`);
    for (const t of planTargets({ workerName: env.workerName, d1Name: env.d1Name, bucket: env.bucket, keepBucket: false })) console.log(`  - ${t}`);
    if (!isDownConfirmed(env, await askTypedConfirmation(env))) {
      console.log("中止しました。");
      process.exitCode = 1;
      return;
    }
  }
  const ctx = contextOf(env);
  const result = teardown({
    run: ctx.run,
    emptyBucket: (b) => emptyBucket(b),
    workerName: env.workerName,
    d1Name: env.d1Name,
    bucket: env.bucket,
    keepBucket: false,
    removeLocalToml: () => {
      if (existsSync(ctx.tomlPath)) rmSync(ctx.tomlPath);
      // 以前の版が URL を保存していたファイルが残っていれば消す
      rmSync(join(ROOT, ".wrangler", `${env.name}-url`), { force: true });
    },
    log: console.log,
  });
  if (result.bucketNotEmpty) console.log(renderBucketNotEmptyHelp(env));
  if (result.failed.length > 0) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const env = getEnvironment(process.argv[2]);
    const command = process.argv[3];
    assertCommandAllowed(env, command);
    const options = parseArgs(process.argv.slice(4));
    if (command === "deploy") await deployEnv(env, options);
    else await teardownEnv(env);
  } catch (e) {
    console.error(e.message);
    // 標準エラーを取り込んで実行したコマンドの失敗は、中身も見せる
    if (e.stderr) console.error(String(e.stderr));
    process.exit(1);
  }
}
