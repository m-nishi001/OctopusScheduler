# 開発中の通し動作確認

> **要点**
> - ローカルで通しを見るなら `npm run build && npm run dev:stack`(架空データ入りの実 workerd が立つ)
> - 本物の Cloudflare で見るなら `npm run deploy:dev` か `npm run deploy:staging`、終わったら必ず `teardown:dev` / `teardown:staging`(dev・staging・prod の3環境は互いに独立。Cloudflare 上の環境は空で、サンプルデータは入らない)
> - 自動テストは `npm run e2e`(ローカル)。Cloudflare 上の環境に向けるときは `BASE` を指定する
> - 実 ID・パスワードは使わない(公開リポジトリ)。テストデータは全て架空

## 前提

- Node.js 22。worktree で作業するときは、最初にその worktree で `npm ci`(`node_modules` は worktree ごとに必要)
- `dist/cloudflare/worker.js` が必要なので `npm run build`。サーバー側コードを触った後は `npm run build:force`
- Wrangler は 4 系(`npx -y wrangler@4`。スクリプトが自動で使う)。同梱の 3 系は WSL2 で固まることがある

## 1. ローカルで通しを見る(`dev:stack`)

```bash
npm run build
npm run dev:stack -- --port 8841     # --port 省略時は空きポート。--count 参加者数(既定20)、--reset で作り直し、--with-results でサンプルの結果も投入(`npm run dev:stack:results`)
```

起動すると URL とログイン情報が表示される。

| 項目 | 内容 |
| --- | --- |
| 管理者 | ID `admin` / パスワード `local-dev-password` |
| 参加者 | `test-user-01` 〜 `test-user-20`(架空) / 共通パスワード `local-dev-password` |
| 状態の保存先 | `.wrangler/dev-stack/`(worktree ごと。gitignore 済み。`--reset` で消える) |

- Ctrl-C で停止。**他のセッションが使っているポートと衝突しやすい**ので、`--port` で自分用を決め、起動後にそのポートが自分の wrangler か確認する
- ブラウザを役割ごとに分ける(同じブラウザの別ウィンドウ/タブに分けると取り違えやすい。ログイン状態はタブごとで、手で開いた新しいタブは未ログインになる)
  - 管理者: 通常ウィンドウで `/#/login` から管理者でログイン
  - ホスト(会場スクリーン): 別プロファイル/シークレットウィンドウ。幅 1920×1080 目安
  - 参加者: 別のシークレットウィンドウ、または DevTools のデバイスモード(390×844)
- 管理者のログイン済み状態にしたいときは、表示された管理者トークンを そのタブの `sessionStorage` の `octopus-session-token` に入れてリロード

### 参加者ポータルを試す（10人規模）

1. 管理者で `/#/sessions` を開き、セッションを作る →「ポータルに公開」を押す
2. ホスト用ウィンドウで「ホストとして開く」。管理者の「操作する」でコンソールを開く
3. 起動時に表示された「受付QR相当」のURLを、別のシークレットウィンドウ（スマホ幅）で開く → `/#/p` に着き、「接続中」になる。参加者を増やすときは、起動時に書き出される `.wrangler/dev-stack/participants.json`（全員分の受付QR相当URL）から選ぶ
4. コンソールの「参加者ポータルのイベント」に名前を入れて「イベントを開始」→ 全員の画面の上に「イベント発生中!」が出る。「イベントを終了」で消える
5. エントリー: 「イベントを開始」のあと「エントリー受付を開始」→ 参加者の画面に大きな「エントリー」ボタンが出る。「エントリー受付(バブル)」を押すと、ホストのウィンドウにバブルのステージが出て、押した人がポンと現れる。「締め切る」「再開」も試す
6. ジャックポット: 受付を締め切ったあと「ジャックポット: 抽選」を押し、「次へ」で進める。**既定の当選者は、このセッションにポータルから入室した、抽選対象のメンバー全員**（メンバーごとの「抽選対象」フラグで決まり、管理者かどうかは見ない。管理者でも ON なら入り、一般のメンバーでも OFF なら外れる。ジャックポットの準備>メンバーで切り替える。エントリーは要らない。コンソールの「ジャックポットの抽選の対象」で「エントリーした人だけ」に切り替えると、エントリーした人だけになる）
7. 自動で再現したいときは E2E: `node scripts/e2e-local.js ui -- e2e/ui/participant-portal.spec`（10人が別々のブラウザコンテキストで同時にログインし、イベントの開始/終了・途中参加・ホストのリロードを通す）。エントリーは `e2e/ui/participant-entry.spec`（10人が同時にエントリー → 会場のバブル・運営の一覧 → 重複・途中参加・締切・再開）。抽選への反映は `e2e/ui/participant-jackpot.spec`（対象を1人に絞ると当選者が決まるので、対象外の人が当選しないことを決定的に確認できる）。**絞り込みの文字列はファイルのパス全体への正規表現なので、worktree の名前に含まれない語を使う**

### 投入されるデータ

`dev:stack` は、起動時に次の架空データを入れ、ポータル公開済みのセッションまで用意する(`scripts/seed-test-data.js` / `seed-content.js` / `seed-session.js`)。Cloudflare の環境(`deploy:dev` / `deploy:staging` / `deploy:prod`)には、このデータは入らない(管理者だけの空の状態)。

| 種類 | 内容 |
| --- | --- |
| アカウント | 管理者 1 名 + 参加者 `test-user-01`〜(既定20名)と受付QR用のログインキー |
| クイズ | 5 問(豆知識・暦・果物・宇宙・富士山)。果物クイズは選択肢に画像、豆知識/果物は BGM と景品(名前・画像・BGM)つき |
| 景品 | 6 種(1等〜参加賞。ルーレット/スロット、景品ランクはばらつきあり)。画像 2 種・BGM 2 種つき |
| 画面設定 | オープニング・説明・抽選・デモ・結果・エンディング(文言・画像・BGM・SE) |
| 画像・音 | スクリプトが生成する小さな PNG / WAV(ネットワーク不要・著作権の問題なし。音は短い自作の旋律) |
| セッション | 「年末ジャックポット抽選会(試験環境)」を作成し、参加者ポータルに公開済み(寿命 12 時間。切れたら `npm run dev:stack -- --reset` で作り直す) |
| 結果(サンプル。**既定では投入しない**) | `npm run dev:stack:results`(`--with-results`)を使ったときだけ、参加者ポータルの「結果」タブが最初から埋まるよう、クイズ3ラウンドの順位と抽選5件の当選履歴を投入(`seed-demo-` で始まる ID。実際に出題した結果とは混ざらない)。`test-user-03` などでログインすると「あなたが当選!」の強調も見える。投入すると新しく始める抽選の結果と混ざってノイズになるため、通常は付けない |

- クイズ・景品・画面設定・画像/音は**ブラウザが管理画面を開いたときに R2 から取り込まれる**(同期)。新しいブラウザで、クイズ管理(`/#/quiz-admin`)とジャックポット管理(`/#/execute/jackpot-admin`)を一度開けば揃う。一覧(クイズ・景品・画面設定)のシードは、アプリの同期と同じ `{ updatedAt, data }` の形で、`updatedAt` は投入した時刻。**新しいほうが勝つ**ので、すでに自分のデータがあるブラウザは、シードより新しい編集を持っていればそちらが残り、古ければシードで置き換わる。迷ったら、シークレットウィンドウで試す。取り込みや失敗の記録は、ヘッダーの同期表示を押すと開ける詳細で確かめられる。
- ジャックポットのメンバーの「当選しやすさ」は同期の対象外のためシードできない(既定値 5)。抽選結果・クイズの回答は操作して作る。
- 結果つきで確認する E2E(`seeded-walkthrough`)は結果データありのシードが前提で、`npm run dev:stack:results` で起動した環境に向け、`E2E_SEEDED=1` に加えて `E2E_SEEDED_RESULTS=1` を付けたときだけ「結果タブ」のテストが動く。
- 利用マニュアルの画面写真(`docs/assets/images/*.webp`)の撮り直し: `npm run docs:shots -- --assets <人物・景品の写真のフォルダ>`(ビルド → ローカルの `dev-stack` を空きポートで起動 → `e2e/ui/manual-screenshots.spec.ts` で撮影 → 停止まで1コマンド。Cloudflare 上の環境には触れない)。写真は `person-*.jpg`(人物)と `wiki-*.jpg`(景品・果物)で、出典は `docs/markdown/manual/credits.md`。省略すると色つきの代用画像になる。`--only '^a-1'` で名前を絞れる。番号バッジ(赤い枠)は撮影時に重ねる。1回で約15分
- 確認用の E2E: `npm run dev:stack` で起動した環境に向けて `E2E_SEEDED=1 BASE=<dev:stack の URL> E2E_ADMIN_TOKEN=<dev:stack の管理者トークン> npx playwright test -c e2e/playwright.config.ts seeded-content`(画面の見た目は `E2E_SHOTS=<出力先>` でスクリーンショットに保存)

## 2. 自動テスト

| コマンド | 内容 |
| --- | --- |
| `npm test` | 単体テスト + `scripts/*.test.js` |
| `npm run build && npm run e2e` | ローカル workerd に対するスモーク + Playwright 複数端末 |
| `npm run build && npm run e2e -- ui` | 画面の通しだけ(初回は `npx playwright install chromium`) |

複数端末のテストは `e2e/ui/fixtures.ts` の `newDevice()` で端末(ブラウザコンテキスト)を増やして書く。待機は固定 sleep ではなく `expect(...).toBeVisible()` や `expect.poll` で状態を待つ。

無料枠の予算は `packages/session-hub` の `quota-budget.spec.ts` が強制する(想定最大でも無料枠の 30% 以内)。通信量を増やす変更は、ここが失敗しないことを確認する。

## 3. Cloudflare 上の環境(dev / staging / prod)の作成・削除

本物の Durable Object・WebSocket・レート制限の挙動を、会場を想定した複数端末で確認したいときに使う。環境は dev / staging / prod の3つで、Worker・D1・R2・Durable Object・レート制限がすべて別。どの環境も同じ手順で作る・作り直す・消すことができ、互いに影響しない(定義は `scripts/lib/environments.js`)。`dev:stack`(ローカルの workerd)と `deploy:dev`(Cloudflare 上の dev)は別物。

| 環境 | Worker(=サブドメイン) | D1 / R2 | 設定ファイル(gitignore) | テストデータ | R2 の自動削除 | 削除時の確認 |
| --- | --- | --- | --- | --- | --- | --- |
| dev | `octopus-scheduler-dev` | `octopus-scheduler-dev-db` / `-dev-assets` | `wrangler.dev.toml` | なし(管理者だけ) | 1日 | なし |
| staging | `octopus-scheduler-staging` | `octopus-scheduler-staging-db` / `-staging-assets` | `wrangler.staging.toml` | なし(管理者だけ) | なし | なし |
| prod | `octopus-scheduler` | `octopus-scheduler-db` / `-assets` | `wrangler.prod.toml` | なし(管理者だけ) | なし | Worker 名を手で入力 |

URL は `https://<Worker名>.<アカウントのサブドメイン>.workers.dev`。

```bash
npm run build                 # deploy は毎回 build するので省いてもよい
npm run deploy:dev            # D1/R2 作成 → wrangler.dev.toml 生成 → migrate → deploy → 管理者の作成(初回だけパスワードを表示)
npm run deploy:staging        # staging も同じ手順(dev と並べて立てても互いに影響しない)
# 表示された URL / ID / Password で確認する
npm run teardown:dev          # dev だけが消える。staging は動き続ける
npm run teardown:staging      # Worker / D1 / R2 を削除
```

| やりたいこと | dev | staging |
| --- | --- | --- |
| 作る・更新する(冪等) | `npm run deploy:dev` | `npm run deploy:staging` |
| 消す | `npm run teardown:dev` | `npm run teardown:staging` |

- 認証: `wrangler login` するか、`CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` を設定しておく
- **すべての環境が同じアカウントの無料枠を共有する**。普段は撤去しておき、確認する時間だけ立てる。人数・時間を絞る
- 管理者の ID は `admin` で固定。パスワードは初回のデプロイで自動生成され、最後に1回だけ表示される(Worker Secret に保存。再デプロイでは変わらない)。控え損ねたら `teardown` してから `deploy` し直す(データも消える)。詳しくは[Cloudflare へのデプロイ](deploy-cloudflare.md#手順)
- サンプルデータは Cloudflare の環境には入らない。確認用のデータが要るときは、ローカルの `npm run dev:stack` を使う
- `deploy:dev` / `deploy:staging` は冪等(再実行しても既存リソースを使い、マイグレーションとデプロイだけ行う)
- Playwright を向ける: 管理者トークンは deploy の出力に含まれない。`/rpc` の `accounts_login`(ID・パスワード)でログインして得たトークンを `E2E_ADMIN_TOKEN` に渡す
- R2 バケットは空でないと削除できない(wrangler に一覧・一括削除が無いため)。`teardown:<env>` は、AWS CLI の profile `r2`(S3 互換 API。設定は[開発環境を作る](dev-environment.md#r2-の-s3-キーバケットを空にする用))でバケットを空にしてから削除するので、1回で消える。profile が無いときの保険として、**dev のバケットだけ**「1日で自動削除」のルールを付けてある(翌日以降にもう一度 `teardown:dev` すれば消える)。staging と prod には自動削除を付けない(`deploy:staging` は、以前付けた `staging-autoclean` ルールが残っていれば外す)。staging で profile が無いときはダッシュボードの R2 → 該当バケット → Settings → Empty Bucket で空にしてから `teardown:staging` を実行する。バケットだけが残っていても、Worker は削除済みなので外からは到達できない
- `wrangler.<env>.toml`(リソース ID を含む)は gitignore 済み。コミットしない
- 独自ドメインを使うときだけ、ローカルの環境変数 `OCTOPUS_DOMAIN_DEV` / `OCTOPUS_DOMAIN_STAGING` / `OCTOPUS_DOMAIN_PROD` にドメインを入れる(設定ファイルに `routes` が出力される)。ドメインはリポジトリに書かない

### prod(本番)

`npm run deploy:prod` / `npm run teardown:prod` で、本番も同じように作り直し・削除ができる。ただし厳しく保護する(手順は[Cloudflare へのデプロイ](deploy-cloudflare.md))。

- `deploy:prod` は常に空の状態で作る(テストデータ用のオプションは無い)。初期管理者のパスワードは入力せず、初回だけ生成して表示する
- リソースがすでにあれば作り直さず、マイグレーションとデプロイだけ行う(本番の更新デプロイを兼ねる)。管理者のパスワードは変えない
- `teardown:prod` は標準入力で Worker 名を入力しないと止まる

## よくある失敗

| 症状 | 原因と対処 |
| --- | --- |
| `dist/cloudflare/worker.js がありません` / `dist は xxxx からビルドされていますが…` | `npm run build` を実行(`deploy:dev` / `deploy:staging` / `deploy:prod` と `dev:stack` は、dist が現在のソース=HEAD と未コミット差分のビルドでないと拒否する。`git pull` 後は必ず再ビルド。依存が変わったら先に `npm ci`)。未追跡の新規ファイルは判定に含まれない |
| ビルドが他パッケージの古い内容で通る/落ちる | worktree で `npm ci` していない、またはキャッシュ。`npm run build:force` |
| `wrangler dev` が起動しない/固まる | Wrangler 3 系を使っていないか。ポートが他セッションと衝突していないか(`--port` を変える) |
| 想定外のポートのアプリが開く | そのポートは別セッションの wrangler。cwd を確認して自分用ポートに変える |
| 参加者ログインが弾かれる | 同一 ID は 5 回失敗で 15 分ロック。`--reset` で作り直すか、時間を置く |
