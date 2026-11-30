import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { applyLifecyclePolicy, ensureBootstrapSecrets, ensureBuiltIfSourceExists, ensureLifecycle, ensureLifecycleAsync, generateAdminPassword, isTransientAuthError, lifecycleArgs, lifecycleRemoveArgs, parseArgs, parseDeployUrl, removeLegacyLifecycleAsync, renderBucketNotEmptyHelp, renderDeploySummary, renderTimings, resolveDeployUrl, runWithRetry, runWithRetryAsync } from "./cf-env.js";
import { ENVIRONMENTS } from "./lib/environments.js";

const { dev, staging, prod } = ENVIRONMENTS;

test("parseDeployUrl: デプロイ出力から workers.dev の URL を取り出す", () => {
  const out = "Uploaded octopus-scheduler-staging\nDeployed octopus-scheduler-staging triggers\n  https://octopus-scheduler-staging.example-sub.workers.dev\nCurrent Version ID: x";
  assert.equal(parseDeployUrl(out), "https://octopus-scheduler-staging.example-sub.workers.dev");
  assert.equal(parseDeployUrl("no url"), null);
});

test("resolveDeployUrl: 独自ドメインを優先し、無ければデプロイ出力の workers.dev", () => {
  const output = "  https://app.example-sub.workers.dev";
  assert.equal(resolveDeployUrl({ domain: "app.example.test", output }), "https://app.example.test");
  assert.equal(resolveDeployUrl({ domain: null, output }), "https://app.example-sub.workers.dev");
  assert.equal(resolveDeployUrl({ domain: null, output: "no url" }), null);
});

test("renderDeploySummary: 初回は URL / ID / Password の3行と、再表示できない注意を出す", () => {
  assert.deepEqual(renderDeploySummary({ url: "https://x.workers.dev", password: "Abc123" }).split("\n"), [
    "",
    "URL: https://x.workers.dev",
    "ID: admin",
    "Password: Abc123",
    "※パスワードは再表示されません。控え損ねたら teardown して deploy し直してください。",
    "",
  ]);
});

test("renderDeploySummary: 登録済みなら変更なしと表示し、注意は出さない。URL が取れなければ案内する", () => {
  assert.deepEqual(renderDeploySummary({ url: "https://x.workers.dev", password: null }).split("\n"), ["", "URL: https://x.workers.dev", "ID: admin", "Password: (設定済み・変更なし)", ""]);
  assert.match(renderDeploySummary({ url: null, password: null }), /URL: \(デプロイ出力から取得できませんでした/);
});

test("generateAdminPassword: 20文字の英数字で、毎回違う", () => {
  const passwords = Array.from({ length: 50 }, () => generateAdminPassword());
  for (const password of passwords) assert.match(password, /^[A-Za-z0-9]{20}$/);
  assert.equal(new Set(passwords).size, passwords.length);
});

test("generateAdminPassword: 62文字すべてが候補になる", () => {
  let i = 0;
  const all = generateAdminPassword(62, (max) => {
    assert.equal(max, 62);
    return i++;
  });
  assert.equal(new Set(all).size, 62);
  assert.match(all, /^[A-Za-z0-9]+$/);
});

test("parseArgs: --skip-build だけを受け付ける", () => {
  assert.deepEqual(parseArgs([]), { skipBuild: false });
  assert.deepEqual(parseArgs(["--skip-build"]), { skipBuild: true });
  for (const arg of ["--no-seed", "--with-results", "--yes", "https://x.dev"]) assert.throws(() => parseArgs([arg]), /不明な引数/);
});

test("ensureBuiltIfSourceExists: ソース(apps/)があり、--skip-build でないときだけビルドする", () => {
  const run = ({ source, skipBuild }) => {
    const built = [];
    const result = ensureBuiltIfSourceExists({ root: "/repo", skipBuild, exists: (path) => source && path === join("/repo", "apps"), runBuild: (root) => built.push(root) && 0 });
    return { result, built };
  };
  assert.deepEqual(run({ source: true, skipBuild: false }), { result: true, built: ["/repo"] });
  assert.deepEqual(run({ source: true, skipBuild: true }), { result: false, built: [] });
  assert.deepEqual(run({ source: false, skipBuild: false }), { result: false, built: [] });
  assert.throws(() => ensureBuiltIfSourceExists({ root: "/repo", exists: () => true, runBuild: () => 1 }), /npm run build に失敗/);
});

test("ensureBootstrapSecrets: パスワードの Secret が未登録のときだけ、採番して登録した値を返す", () => {
  const run = (names) => {
    const puts = [];
    const password = ensureBootstrapSecrets({ list: () => JSON.stringify(names.map((name) => ({ name, type: "secret_text" }))), put: (...args) => puts.push(args) }, () => "generated");
    return { password, puts };
  };
  assert.deepEqual(run([]), { password: "generated", puts: [["OCTOPUS_BOOTSTRAP_ADMIN_PASSWORD", "generated"]] });
  assert.deepEqual(run(["OCTOPUS_BOOTSTRAP_ADMIN_PASSWORD"]), { password: null, puts: [] });
});

test("ensureBootstrapSecrets: 一覧を取得できなければ、登録せずに例外にする", () => {
  const puts = [];
  const list = () => {
    throw new Error("fetch failed");
  };
  assert.throws(() => ensureBootstrapSecrets({ list, put: (...args) => puts.push(args) }), /確認できなかったため、登録していません[\s\S]*fetch failed/);
  assert.deepEqual(puts, []);
});

test("lifecycleArgs: dev のバケットに1日で自動削除するルールを付ける", () => {
  const args = lifecycleArgs("b");
  assert.deepEqual(args.slice(0, 5), ["r2", "bucket", "lifecycle", "add", "b"]);
  assert.equal(args[args.indexOf("--expire-days") + 1], "1");
  assert.ok(args.includes("--force"));
});

test("ensureLifecycle: 既にルールがある失敗は無視し、それ以外は例外にする", () => {
  const fail = (message) => () => {
    throw new Error(message);
  };
  assert.doesNotThrow(() => ensureLifecycle(fail("A rule with this name already exists"), "b"));
  // 実際の Cloudflare の文言(実環境で確認)
  assert.doesNotThrow(() => ensureLifecycle(fail("Invalid Lifecycle Configuration: Rule IDs must be unique. [code: 10061]"), "b"));
  assert.throws(() => ensureLifecycle(fail("Authentication error"), "b"), /Authentication/);
  let called;
  ensureLifecycle((a) => (called = a), "b");
  assert.deepEqual(called, lifecycleArgs("b"));
});

test("isTransientAuthError: Cloudflare の一時的な認証エラー(10000)だけを見分ける", () => {
  assert.ok(isTransientAuthError("Authentication error [code: 10000]"));
  assert.ok(!isTransientAuthError("Authentication error [code: 10001]"));
  assert.ok(!isTransientAuthError("Rule IDs must be unique"));
});

test("runWithRetry: 一時的な認証エラーなら待って再実行し、成功すれば結果を返す", () => {
  let calls = 0;
  const waits = [];
  const result = runWithRetry(
    () => {
      if (++calls < 3) throw Object.assign(new Error("x"), { stderr: "Authentication error [code: 10000]" });
      return "ok";
    },
    { sleep: (ms) => waits.push(ms) }
  );
  assert.equal(result, "ok");
  assert.equal(calls, 3);
  assert.deepEqual(waits, [2000, 4000]);
});

test("runWithRetry: 上限回数で諦め、それ以外のエラーは再実行せずそのまま投げる", () => {
  let calls = 0;
  const transient = () => {
    calls++;
    throw Object.assign(new Error("x"), { stderr: "Authentication error [code: 10000]" });
  };
  assert.throws(() => runWithRetry(transient, { attempts: 3, sleep: () => {} }), /x/);
  assert.equal(calls, 3);

  let other = 0;
  assert.throws(
    () =>
      runWithRetry(
        () => {
          other++;
          throw new Error("Rule IDs must be unique");
        },
        { sleep: () => {} }
      ),
    /unique/
  );
  assert.equal(other, 1);
});

test("ensureLifecycleAsync: 既にルールがある失敗は無視し、それ以外は例外にする", async () => {
  const fail = (message) => async () => {
    throw new Error(message);
  };
  await ensureLifecycleAsync(fail("A rule with this name already exists"), "b");
  await assert.rejects(() => ensureLifecycleAsync(fail("Authentication error"), "b"), /Authentication/);
  let called;
  await ensureLifecycleAsync(async (a) => (called = a), "b");
  assert.deepEqual(called, lifecycleArgs("b"));
});

test("runWithRetryAsync: 一時的な認証エラーのときだけ待って再実行する", async () => {
  let n = 0;
  const result = await runWithRetryAsync(
    async () => {
      if (++n < 2) throw new Error("Authentication error [code: 10000]");
      return "ok";
    },
    { sleep: async () => {} }
  );
  assert.equal(result, "ok");
  assert.equal(n, 2);
  let m = 0;
  await assert.rejects(
    () =>
      runWithRetryAsync(
        async () => {
          m++;
          throw new Error("boom");
        },
        { sleep: async () => {} }
      ),
    /boom/
  );
  assert.equal(m, 1);
});

test("renderTimings: ステップ名と秒数、全体を出す", () => {
  const out = renderTimings(
    [
      ["deploy", 12345],
      ["secret", 800],
    ],
    13000
  );
  assert.match(out, /deploy\s*: 12\.3s/);
  assert.match(out, /secret\s*: 0\.8s/);
  assert.match(out, /全体\s*: 13\.0s/);
});

test("lifecycleRemoveArgs: 旧 staging-autoclean ルールを外す", () => {
  assert.deepEqual(lifecycleRemoveArgs("b"), ["r2", "bucket", "lifecycle", "remove", "b", "--name", "staging-autoclean"]);
});

test("removeLegacyLifecycleAsync: ルールが無い失敗は無視し、それ以外は例外にする", async () => {
  const fail = (message) => async () => {
    throw new Error(message);
  };
  await removeLegacyLifecycleAsync(fail("Rule not found"), "b");
  await assert.rejects(() => removeLegacyLifecycleAsync(fail("Authentication error"), "b"), /Authentication/);
});

test("applyLifecyclePolicy: dev は追加、staging は旧ルール削除、prod は何もしない", async () => {
  const run = async (env) => {
    const calls = [];
    const policy = await applyLifecyclePolicy(async (a) => calls.push(a), env);
    return { policy, calls };
  };
  assert.deepEqual(await run(dev), { policy: "add", calls: [lifecycleArgs(dev.bucket)] });
  assert.deepEqual(await run(staging), { policy: "remove", calls: [lifecycleRemoveArgs(staging.bucket)] });
  assert.deepEqual(await run(prod), { policy: "none", calls: [] });
});

test("renderBucketNotEmptyHelp: バケット名と3つの手順を示し、自動削除の案内は対象の環境だけに出す", () => {
  for (const env of Object.values(ENVIRONMENTS)) {
    const out = renderBucketNotEmptyHelp(env);
    assert.ok(out.includes(env.bucket));
    for (const step of ["1. ", "2. ", "3. "]) assert.ok(out.includes(step));
    assert.ok(out.includes(`npm run teardown:${env.name}`));
    // 配布 ZIP には npm scripts が無いので、セットアップの削除メニューも案内する(dev はメニューに無い)
    assert.equal(out.includes("メニュー「3. 環境を削除する」"), env.name !== "dev");
    assert.equal(out.includes("1日で自動削除"), Boolean(env.autoclean));
  }
});
