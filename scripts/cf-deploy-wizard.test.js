// ウィザードの流れを、偽の wrangler・子プロセス・入力で確かめる(Cloudflare には接続しない)。
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { isLoggedIn, isR2NotEnabled, missingBuildFiles, parseWizardArgs, runWizard } from "./cf-deploy-wizard.js";
import { BUILT_FILES } from "./lib/deploy-files.js";

const ROOT = "/repo";

/**
 * 偽の依存。answers は入力への答え(順に使う。尽きたら null)。whoami は呼ぶたびの出力。
 * calls に、wrangler・子プロセス・質問を実行順に残す。
 */
function fakeDeps({ answers = [], interactive = true, whoami = ["logged in as someone"], r2 = { ok: true, output: "" }, built = true, source = false, exit = {}, env = {} } = {}) {
  const calls = [];
  const lines = [];
  const files = new Set([...(built ? BUILT_FILES.map((p) => join(ROOT, p)) : []), ...(source ? [join(ROOT, "apps")] : [])]);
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
    node: (args) => record("node", args, exit.node),
  };
  return { deps, calls, output: () => lines.join("\n") };
}
const of = (calls, kind) => calls.filter((c) => c[0] === kind).map((c) => c.slice(1));
const cfEnv = join(ROOT, "scripts", "cf-env.js");
const NOT_LOGGED_IN = "You are not authenticated. Please run `wrangler login`.";

test("parseWizardArgs: コマンドと指定を読み、不明なものは拒否する", () => {
  assert.equal(parseWizardArgs([]).command, null);
  assert.deepEqual(parseWizardArgs(["delete", "staging"]), { command: "delete", target: "staging", rebuild: false, checkOnly: false, help: false });
  assert.throws(() => parseWizardArgs(["delete", "staging", "--yes"]), /不明な引数/);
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
  assert.equal(missingBuildFiles(ROOT, () => false).length, 9);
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

for (const name of ["staging", "prod"]) {
  test(`${name}: パスワードを聞かずに deploy を起動し、URL の貼り付け先は起動の前に案内する`, async () => {
    const { deps, calls, output } = fakeDeps();
    const printedBeforeStart = [];
    const node = deps.node;
    deps.node = (args, options) => {
      printedBeforeStart.push(output());
      return node(args, options);
    };
    assert.equal(await runWizard([name], deps), 0, output());
    assert.deepEqual(of(calls, "wrangler"), [["whoami"], ["r2", "bucket", "list"]]);
    assert.deepEqual(of(calls, "node"), [[cfEnv, name, "deploy", "--skip-build"]]);
    assert.deepEqual(of(calls, "ask"), []);
    assert.match(printedBeforeStart[0], /アプリの公開URL/);
    assert.match(printedBeforeStart[0], /パスワードは変わりません/);
    // 最後の URL / ID / Password は cf-env.js が出すので、起動のあとには何も足さない
    assert.equal(output(), printedBeforeStart[0]);
  });
}

test("未ログインなら案内して login し、ログインできなければ先へ進まない", async () => {
  const ok = fakeDeps({ whoami: [NOT_LOGGED_IN, "logged in"] });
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
    const { deps, calls, output } = fakeDeps({ built, source: true });
    assert.equal(await runWizard(argv, deps), 0, output());
    assert.deepEqual(of(calls, "npm"), expected);
  }
  const broken = fakeDeps({ built: false, source: true, exit: { npm: 1 } });
  assert.equal(await runWizard(["prod"], broken.deps), 1);
  assert.deepEqual(of(broken.calls, "npm"), [["ci"]]);
});

test("構築に失敗したら終了コードを返し、対処を案内する", async () => {
  const { deps, output } = fakeDeps({ exit: { node: 3 } });
  assert.equal(await runWizard(["staging"], deps), 3);
  assert.match(output(), /構築に失敗しました/);
});

for (const name of ["staging", "prod"]) {
  test(`delete ${name}: 何も聞かずに teardown を起動する(prod の確認は cf-env.js が行う)`, async () => {
    const { deps, calls, output } = fakeDeps();
    assert.equal(await runWizard(["delete", name], deps), 0, output());
    assert.deepEqual(of(calls, "ask"), []);
    assert.deepEqual(of(calls, "node"), [[cfEnv, name, "teardown"]]);
  });
}

test("login: ログイン済みなら、望んだときだけログアウトしてログインし直す", async () => {
  const keep = fakeDeps({ answers: [""] });
  assert.equal(await runWizard(["login"], keep.deps), 0);
  assert.deepEqual(of(keep.calls, "wranglerInteractive"), []);

  const again = fakeDeps({ answers: ["y"] });
  assert.equal(await runWizard(["login"], again.deps), 0);
  assert.deepEqual(of(again.calls, "wranglerInteractive"), [["logout"], ["login"]]);
});

test("メニュー: 番号で操作し、0 か入力の終わりで抜ける", async () => {
  const { deps, calls, output } = fakeDeps({ answers: ["9", "2", "3", "2", "3", "", "0"] });
  assert.equal(await runWizard([], deps), 0, output());
  assert.deepEqual(of(calls, "node"), [
    [cfEnv, "staging", "deploy", "--skip-build"],
    [cfEnv, "staging", "teardown"],
  ]);
  assert.match(output(), /0〜4 の番号/);

  const eof = fakeDeps();
  assert.equal(await runWizard([], eof.deps), 0);
  assert.deepEqual(of(eof.calls, "wrangler"), []);
});
