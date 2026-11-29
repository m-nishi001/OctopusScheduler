// ウィザードの流れを、偽の wrangler・子プロセス・入力で確かめる(Cloudflare には接続しない)。
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { isLoggedIn, isR2NotEnabled, missingBuildFiles, parseWizardArgs, runWizard } from "./cf-deploy-wizard.js";
import { BUILT_FILES } from "./lib/deploy-files.js";

const ROOT = "/repo";
const PASSWORD = "password-1234";
const URL_FILE = join(ROOT, ".wrangler", "staging-url");

/**
 * 偽の依存。answers は入力への答え(順に使う。尽きたら null)。whoami は呼ぶたびの出力。
 * calls に、wrangler・子プロセス・質問を実行順に残す。
 */
function fakeDeps({ answers = [], interactive = true, whoami = ["logged in as someone"], r2 = { ok: true, output: "" }, built = true, source = false, exit = {}, env = {} } = {}) {
  const calls = [];
  const lines = [];
  const files = new Set([...(built ? BUILT_FILES.map((p) => join(ROOT, p)) : []), URL_FILE, ...(source ? [join(ROOT, "apps")] : [])]);
  const record = (kind, args, code) => {
    calls.push([kind, ...args]);
    return Promise.resolve(code ?? 0);
  };
  const deps = {
    root: ROOT,
    env,
    print: (line) => lines.push(line),
    prompter: {
      interactive,
      ask: async (question, options) => {
        calls.push(["ask", question, options?.mask === true]);
        return answers.length > 0 ? answers.shift() : null;
      },
      close() {},
    },
    exists: (path) => files.has(path),
    readText: (path) => (path === URL_FILE ? "https://app.example.workers.dev\n" : ""),
    wrangler: async (args) => {
      calls.push(["wrangler", ...args]);
      if (args[0] === "whoami") return { ok: true, output: whoami.length > 1 ? whoami.shift() : whoami[0] };
      return r2;
    },
    wranglerInteractive: (args) => record("wranglerInteractive", args, exit.login),
    npm: (args) => {
      if (args[0] === "run") for (const p of BUILT_FILES) files.add(join(ROOT, p));
      return record("npm", args, exit.npm);
    },
    node: (args, options) => {
      deps.childEnv = options.env;
      return record("node", args, exit.node);
    },
  };
  return { deps, calls, output: () => lines.join("\n") };
}
const of = (calls, kind) => calls.filter((c) => c[0] === kind).map((c) => c.slice(1));
const cfEnv = join(ROOT, "scripts", "cf-env.js");
const NOT_LOGGED_IN = "You are not authenticated. Please run `wrangler login`.";

test("parseWizardArgs: コマンドと指定を読み、不明なものは拒否する", () => {
  assert.equal(parseWizardArgs([]).command, null);
  assert.deepEqual(parseWizardArgs(["delete", "staging", "--yes"]), { command: "delete", target: "staging", rebuild: false, checkOnly: false, yes: true, help: false });
  assert.throws(() => parseWizardArgs(["dev"]), /不明なコマンド/);
  assert.throws(() => parseWizardArgs(["delete", "dev"]), /削除する環境/);
  assert.throws(() => parseWizardArgs(["delete"]), /削除する環境/);
  assert.throws(() => parseWizardArgs(["prod", "extra"]), /余分な引数/);
  assert.throws(() => parseWizardArgs(["--password=x"]), /不明な引数/);
});

test("判定: 未ログインは成功の終了でも分かる。R2 の未有効化を見分ける", () => {
  assert.equal(isLoggedIn({ ok: true, output: NOT_LOGGED_IN }), false);
  assert.equal(isLoggedIn({ ok: false, output: "" }), false);
  assert.equal(isLoggedIn({ ok: true, output: "You are logged in" }), true);
  assert.ok(isR2NotEnabled("Please enable R2 through the Cloudflare Dashboard. [code: 10042]"));
  assert.ok(!isR2NotEnabled("fetch failed"));
  assert.equal(missingBuildFiles(ROOT, () => false).length, 8);
});

test("--help と --check-only は Cloudflare に接続しない", async () => {
  for (const [argv, built, code] of [
    [["--help"], false, 0],
    [["--check-only"], true, 0],
    [["--check-only"], false, 1],
    [["--check-only", "--rebuild"], false, 1],
  ]) {
    const { deps, calls } = fakeDeps({ built, source: true });
    assert.equal(await runWizard(argv, deps), code, argv.join(" "));
    assert.deepEqual(calls, []);
  }
});

test("staging: 確認してから --no-seed で起動し、パスワードは環境変数だけで渡して URL を表示する", async () => {
  const { deps, calls, output } = fakeDeps({ answers: [PASSWORD, PASSWORD] });
  assert.equal(await runWizard(["staging"], deps), 0, output());
  assert.deepEqual(of(calls, "wrangler"), [["whoami"], ["r2", "bucket", "list"]]);
  assert.deepEqual(of(calls, "node"), [[cfEnv, "staging", "up", "--no-seed"]]);
  assert.equal(deps.childEnv.OCTOPUS_BOOTSTRAP_ADMIN_PASSWORD, PASSWORD);
  assert.deepEqual(of(calls, "ask").map(([, mask]) => mask), [true, true]);
  assert.ok(!JSON.stringify(calls).includes(PASSWORD));
  assert.ok(!output().includes(PASSWORD));
  assert.match(output(), /https:\/\/app\.example\.workers\.dev/);
  assert.match(output(), /アプリの公開URL/);
  assert.match(output(), /パスワードは変わりません/);
});

test("prod: 引数を足さずに起動する。環境変数のパスワードがあれば聞かない", async () => {
  const { deps, calls, output } = fakeDeps({ interactive: false, env: { OCTOPUS_BOOTSTRAP_ADMIN_PASSWORD: PASSWORD } });
  assert.equal(await runWizard(["prod"], deps), 0, output());
  assert.deepEqual(of(calls, "node"), [[cfEnv, "prod", "up"]]);
  assert.deepEqual(of(calls, "ask"), []);
});

test("パスワード: 短い・不一致は入力し直し、続けて失敗したら構築しない", async () => {
  const retry = fakeDeps({ answers: ["short", PASSWORD, "different-1234", PASSWORD, PASSWORD] });
  assert.equal(await runWizard(["prod"], retry.deps), 0, retry.output());
  assert.equal(of(retry.calls, "node").length, 1);

  for (const options of [{ answers: ["a", "b", "c", PASSWORD, PASSWORD] }, { answers: [] }, { interactive: false }, { env: { OCTOPUS_BOOTSTRAP_ADMIN_PASSWORD: "short" } }]) {
    const { deps, calls } = fakeDeps(options);
    assert.equal(await runWizard(["prod"], deps), 1);
    assert.deepEqual(of(calls, "node"), []);
  }
});

test("未ログインなら案内して login し、ログインできなければ先へ進まない", async () => {
  const ok = fakeDeps({ whoami: [NOT_LOGGED_IN, "logged in"], answers: [PASSWORD, PASSWORD] });
  assert.equal(await runWizard(["prod"], ok.deps), 0, ok.output());
  assert.deepEqual(of(ok.calls, "wranglerInteractive"), [["login"]]);
  assert.match(ok.output(), /Allow/);

  const failed = fakeDeps({ whoami: [NOT_LOGGED_IN] });
  assert.equal(await runWizard(["prod"], failed.deps), 1);
  assert.deepEqual(of(failed.calls, "wrangler"), [["whoami"], ["whoami"]]);
  assert.deepEqual(of(failed.calls, "node"), []);
});

test("R2 が未有効なら、有効化を案内して終了する", async () => {
  const { deps, calls, output } = fakeDeps({ r2: { ok: false, output: "Please enable R2 through the Cloudflare Dashboard. [code: 10042]" } });
  assert.equal(await runWizard(["prod"], deps), 1);
  assert.match(output(), /R2 を有効化してから/);
  assert.deepEqual(of(calls, "node"), []);
});

test("軽量 ZIP(apps が無い)では、不足も --rebuild もビルドせずに取り直しを案内する", async () => {
  for (const [argv, built] of [
    [["prod"], false],
    [["prod", "--rebuild"], true],
  ]) {
    const { deps, calls, output } = fakeDeps({ built });
    assert.equal(await runWizard(argv, deps), 1);
    assert.match(output(), /配布 ZIP を取り直してください/);
    assert.deepEqual(of(calls, "npm"), []);
    assert.deepEqual(of(calls, "node"), []);
  }
});

test("ソースがあれば、不足か --rebuild のときだけ npm ci と build をする", async () => {
  for (const [argv, built, expected] of [
    [["prod"], true, []],
    [["prod"], false, [["ci"], ["run", "build"]]],
    [["prod", "--rebuild"], true, [["ci"], ["run", "build"]]],
  ]) {
    const { deps, calls, output } = fakeDeps({ built, source: true, answers: [PASSWORD, PASSWORD] });
    assert.equal(await runWizard(argv, deps), 0, output());
    assert.deepEqual(of(calls, "npm"), expected);
  }
  const broken = fakeDeps({ built: false, source: true, exit: { npm: 1 } });
  assert.equal(await runWizard(["prod"], broken.deps), 1);
  assert.deepEqual(of(broken.calls, "npm"), [["ci"]]);
});

test("構築に失敗したら終了コードを返し、完了の表示をしない", async () => {
  const { deps, output } = fakeDeps({ answers: [PASSWORD, PASSWORD], exit: { node: 3 } });
  assert.equal(await runWizard(["staging"], deps), 3);
  assert.doesNotMatch(output(), /アプリの公開URL/);
});

test("delete staging は Worker 名を入力するまで削除しない", async () => {
  for (const answer of ["", "staging", "octopus-scheduler", null]) {
    const { deps, calls } = fakeDeps({ answers: [answer] });
    assert.equal(await runWizard(["delete", "staging"], deps), 1, String(answer));
    assert.deepEqual(of(calls, "node"), []);
  }
  const typed = fakeDeps({ answers: ["octopus-scheduler-staging"] });
  assert.equal(await runWizard(["delete", "staging"], typed.deps), 0, typed.output());
  assert.deepEqual(of(typed.calls, "node"), [[cfEnv, "staging", "down"]]);
  assert.match(typed.output(), /octopus-scheduler-staging-assets/);
});

test("delete prod の確認は cf-env.js に任せる(--yes を付けても渡さない)", async () => {
  const { deps, calls } = fakeDeps();
  assert.equal(await runWizard(["delete", "prod", "--yes"], deps), 0);
  assert.deepEqual(of(calls, "ask"), []);
  assert.deepEqual(of(calls, "node"), [[cfEnv, "prod", "down"]]);
});

test("login: ログイン済みなら、望んだときだけログアウトしてログインし直す", async () => {
  const keep = fakeDeps({ answers: [""] });
  assert.equal(await runWizard(["login"], keep.deps), 0);
  assert.deepEqual(of(keep.calls, "wranglerInteractive"), []);

  const again = fakeDeps({ answers: ["y"] });
  assert.equal(await runWizard(["login"], again.deps), 0);
  assert.deepEqual(of(again.calls, "wranglerInteractive"), [["logout"], ["login"]]);
});

test("メニュー: 番号で操作し、0 か入力の終わりで抜ける", async () => {
  const { deps, calls, output } = fakeDeps({ answers: ["9", "2", PASSWORD, PASSWORD, "3", "2", "octopus-scheduler-staging", "3", "", "0"] });
  assert.equal(await runWizard([], deps), 0, output());
  assert.deepEqual(of(calls, "node"), [
    [cfEnv, "staging", "up", "--no-seed"],
    [cfEnv, "staging", "down"],
  ]);
  assert.match(output(), /0〜4 の番号/);

  const eof = fakeDeps();
  assert.equal(await runWizard([], eof.deps), 0);
  assert.deepEqual(of(eof.calls, "wrangler"), []);
});
