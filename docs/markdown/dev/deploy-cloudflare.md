# Cloudflare へのデプロイ

> **要点**
> - 認証して `npm run deploy:prod` を実行するだけ。ビルド・D1・R2 の作成も自動
> - 初回管理者の ID は `admin`（固定）。パスワードはデプロイが20文字の英数字で自動生成し、最後に1回だけ表示する（Worker Secret `OCTOPUS_BOOTSTRAP_ADMIN_PASSWORD` に保存。再デプロイでは変わらない）
> - 作ったものは `npm run teardown:prod`（Worker 名の入力が必要）でまとめて削除できる
> - コマンドを使わない場合は、[`deploy/setup-cloudflare`](#画面の案内に沿って構築するdeploysetup-cloudflare) のメニューで同じことができる
> - Cloudflare の環境はどれも空の状態（管理者だけ）で作られる。サンプルデータはローカルの `npm run dev:stack` だけ
> - 開発用・検証用の環境（`deploy:dev` / `deploy:staging`）は本番と完全に別。詳しくは[開発中の通し動作確認](dev-verification.md#3-cloudflare-上の環境dev--staging--prodの作成削除)
> - セッション機能は Durable Object + WebSocket で、無料プランで数百人まで動く

## まずこれだけ（早見表）

認証済み（`npx wrangler whoami` で自分のアカウントが出る）なら、毎回この順に実行するだけです。認証が切れていたら、先に[下の手順](#docker--コンテナ内で-wrangler-login-が完了しない)で `npx wrangler login --callback-host=0.0.0.0` を実行してください。

| やりたいこと | コマンド | 補足 |
| --- | --- | --- |
| 作る・更新する | `npm run deploy:prod` | 毎回 `npm run build` してからデプロイする。何度実行してもよい。リソースがあれば作り直さず、マイグレーションとデプロイだけ行う。初回だけ管理者のパスワードを生成して表示する。表示された URL が公開先（反映に数十秒） |
| 全部消す | `npm run teardown:prod` | 標準入力で Worker 名（`octopus-scheduler`）を入力しないと止まる。R2 は AWS CLI の profile `r2` で自動的に空にして削除する。profile が無いと空でない R2 で失敗する → 下の「削除」へ |

**全部消すときの流れ**: ① `npm run teardown:prod`(profile `r2` の設定は[開発環境を作る](dev-environment.md#r2-の-s3-キーバケットを空にする用)) → R2 で失敗したら ② ダッシュボードの R2 → `octopus-scheduler-assets` → Settings → **Empty Bucket** → ③ もう一度 ① を実行。

アカウントに初めてデプロイするときだけ、[R2 の有効化と課金通知](#初回だけ必要な手作業)が必要です。

## 画面の案内に沿って構築する（`deploy/setup-cloudflare`）

コマンドに慣れていない人向けに、Cloudflare のログインから構築・削除までをメニューで行えます。git は要りません。Node.js 22.12 以上が無ければ、公式の配布物を取得して SHA256 を照合し、フォルダ内の `.tools/` に置きます（管理者権限は不要。`.tools/` は消せば取り直します）。

| OS | 起動 |
| --- | --- |
| Windows | `deploy/setup-cloudflare.bat` をダブルクリック |
| macOS / Linux | `bash deploy/setup-cloudflare.sh`（ZIP を解凍すると実行権限が失われるので、`bash` を付けて起動する） |

| メニュー | 内容 |
| --- | --- |
| 1. 本番環境を構築・更新する | `prod` を作る・更新する |
| 2. 検証環境を構築・更新する | `staging` を作る・更新する |
| 3. 環境を削除する | `prod` / `staging` を削除する。`prod` は Worker 名を入力するまで進まない（`staging` は確認なしで削除する） |
| 4. ログイン状態を確認・再ログインする | `wrangler whoami` / `login` |

- どちらの環境も**空の状態**（管理者だけ。テストデータなし）で作ります。管理者の ID は `admin` で、パスワードは入力しません。初回の構築で自動生成し、最後に表示します。すでにある環境を更新しても、管理者のパスワードは変わりません。
- 構築の前に、ログイン（未ログインならブラウザが開く）、R2 が有効か、ビルド済みの一式があるかを確認します。ビルド済みの一式が無く、ソースがあるフォルダなら `npm ci && npm run build` を実行します。ビルドし直すときは `--rebuild` を付けます。
- 構築の前に、「最後に表示される URL を管理シートの「設定」シート「アプリの公開URL」欄に貼り付けてください（公開直後は数十秒開けないことがあります）」と案内します。
- 完了すると、アプリの URL・ID・パスワード（初回のみ）が表示されます（[詳細](#手順)）。
- メニューを使わず `... setup-cloudflare.sh staging` のように引数でも実行できます。引数の一覧は `--help`。`--check-only` は Node.js とビルド済みの一式の確認だけをして、Cloudflare に接続しません。Windows 版の `--no-pause` は、最後の Enter 待ちを省きます。

内部では `scripts/cf-deploy-wizard.js` が `scripts/cf-env.js <prod|staging> deploy` / `teardown` を起動します。wrangler は、依存がインストールされていればそれを使い、無ければ `package-lock.json` と同じ版を `npx` で取得します。

### 共有フォルダで配る（軽量 ZIP）

```
npm run build && npm run package:deploy
```

`deploy-bundle/octopus-scheduler-deploy.zip` ができます。受け取った人は、解凍して `deploy/setup-cloudflare` を起動するだけです。

- 入るのは、ビルド成果物（`dist/cloudflare/`）、マイグレーション、`wrangler.example.toml`、`deploy/`、構築に使う `scripts/` と、最小の `package.json` だけです（許可リストは `scripts/package-deploy-zip.js`）。`wrangler.<env>.toml`・`.dev.vars`・`.env*`・`.wrangler/`・`.tools/`・`node_modules/` は入りません。
- ビルド済み専用です。中ではビルドできないので、足りないファイルがあれば ZIP を取り直します。
- リポジトリ丸ごとを ZIP にしても、ビルド済みの一式があれば同じように動きます。ただし gitignore 対象の環境固有ファイル（設定ファイルや認証情報）が混ざることがあるので、**配るときは軽量 ZIP を使ってください**。
- 別の版の ZIP を解凍して構築すれば、同じ名前の環境が更新されます。

### アプリが `/tools/` で配るファイル

データの投入に使うファイルは、ビルドで `dist/cloudflare/assets/tools/` に入り、デプロイしたアプリの `<公開 URL>/tools/` から取得できます。利用者の PC には、アプリの URL を知っている起動スクリプトがこれらを取得して実行します。

| ファイル | 役割 |
| --- | --- |
| `upload-data.mjs` | データ（CSV / ZIP）をアプリに投入する。依存の無い1ファイル（`scripts/uploader/` から作る）。使い方は `--help` |
| `deploy-runner.ps1` / `deploy-runner.sh` | 下の3つと上のファイルを取得し、Node.js を用意して `upload-data.mjs` を起動する |
| `ensure-node.ps1` / `ensure-node.sh` / `node-version.txt` | 使う Node.js を用意する。取得する版は `node-version.txt` の1か所 |

runner より前の起動スクリプトとの契約は、次のとおりです。配布済みの起動スクリプトが動き続けるように、この契約は変えないでください。

- 起動スクリプトは、アプリの URL を検査してから `<URL>/tools/deploy-runner.{ps1,sh}` をファイルに保存して実行する（`iex` や `curl | bash` は使わない）。
- 環境変数 `OCTOPUS_APP_URL`（末尾の `/` なし）・`OCTOPUS_DEPLOY_DIR`（起動スクリプトのあるフォルダ）・`OCTOPUS_DATA_DIR`（データのあるフォルダ）を設定する。`OCTOPUS_DEPLOY_DIR` には `config.json` を置く。
- 利用者の引数はそのまま渡し、runner の終了コードを返す。

取得したスクリプトを実行し、管理者のパスワードを送るので、アプリの URL は `https://` だけを許可します（例外は `http://localhost` と `http://127.0.0.1`）。`user@host` の形は拒否し、取得時のリダイレクトは追いません。起動スクリプト・runner・`upload-data.mjs` のそれぞれで同じ判定をします。

## 手順

1. `npx wrangler login`、または環境変数 `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` で認証する（`wrangler` はリポジトリ内の依存なので、単体で呼ぶときは `npx` が必要。`npm run` 経由なら不要）
2. `npm run deploy:prod`（ビルドからデプロイまで。反映に数十秒かかり、その間は 404 や error 1042 が出ることがある）。最後に次の3行が表示される。

   ```
   URL: https://octopus-scheduler.<アカウントのサブドメイン>.workers.dev
   ID: admin
   Password: <20文字の英数字>
   ※パスワードは再表示されません。控え損ねたら teardown して deploy し直してください。
   ```

   - 初回（Worker Secret `OCTOPUS_BOOTSTRAP_ADMIN_PASSWORD` が未登録のとき）だけパスワードを生成して登録し、表示する。2回目以降の deploy は `Password: (設定済み・変更なし)` と表示し、注意書きは出ない。登録済みの値は上書きしない。
   - 登録済みかを確認できなければ何も登録せずに止まるので、もう一度実行する。値は標準入力で渡すので履歴・ファイルに残らない（[詳細](authentication.md)）
   - URL は、ローカルの環境変数 `OCTOPUS_DOMAIN_PROD` が設定されていればそのドメイン、無ければ workers.dev の URL。
   - **控え損ねたら**（再表示できない）: `npm run teardown:prod` で削除してから `npm run deploy:prod` し直す。新しいパスワードが生成される。ただし**全データ（管理者・セッション・参加者・クイズなど）も消える**。

### 初回だけ必要な手作業

- ダッシュボードで **R2 を有効化**する（カード登録が必要。従量課金は R2 のみで、自動停止の上限は無い）
- Billing の通知・使用量アラートを設定する
- 認証は `wrangler login`（OAuth）が簡単。API トークンを使う場合は環境変数で渡し、リポジトリに置かない

Wrangler は 4.36 以上が必要です（レート制限バインディングのため。`npm ci` で入ります）。

### Docker / コンテナ内で `wrangler login` が完了しない

ブラウザの認証後の戻り先（コンテナ内の `localhost:8976`）に、ホストのブラウザから届かないためです。コールバックの待ち受けを全インターフェースにして実行してください。

```
npx wrangler login --callback-host=0.0.0.0
```

これでも通らない場合は、API トークンを使います。`read -s` なら履歴に残りません。トークンはリポジトリやチャットに置かないでください。

```
read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN
export CLOUDFLARE_ACCOUNT_ID=<アカウントID>
npx wrangler whoami
```

## `deploy:prod` がやること（すべて冪等）

1. ソース（`apps/`）があれば `npm run build` を実行する（Turborepo のキャッシュが効くので、変更が無ければ速い）。配布 ZIP では同梱の `dist/cloudflare` を使う。どちらも dist が現在のソースのビルドでなければ拒否する
2. `scripts/setup-cloudflare.js`: D1 データベースと R2 バケットが無ければ作成し、`wrangler.example.toml` から `wrangler.prod.toml` を生成
3. `wrangler d1 migrations apply DB --remote`: `packages/infrastructures/migrations` を適用
4. `wrangler deploy`
5. `wrangler secret list` で確認して、パスワードの Worker Secret が未登録のときだけ、20文字の英数字を生成して登録し、URL・ID・パスワードを表示する

テストデータは入れません。`deploy:*` にはテストデータ用のオプションは無く、サンプルデータはローカルの `npm run dev:stack` だけです。`--skip-build` は、ウィザードがビルド済みのときだけ使う内部用のオプションです。

## 削除（作り直したいとき・使わない間）

`npm run teardown:prod` で、`deploy:prod` が作ったものをまとめて削除します。次の `deploy:prod` で、また一から作られます。実行すると削除対象を表示し、Worker 名を入力するまで進みません（確認は省略できません）。

- 削除するのは Worker（Durable Object と secret を含む）、D1、R2 バケット、ローカルの `wrangler.prod.toml` です。
- 管理者アカウントとセッションは R2 にあるため、バケットを消すと失われます。Worker Secret も一緒に消えるので、次の `deploy:prod` で新しいパスワードが生成されて表示されます。
- **R2 バケットは空でないと削除できません。** wrangler にバケットを空にするコマンドが無いため、削除スクリプトは AWS CLI の profile `r2`(S3 互換 API)で空にします。profile が無くて失敗したらダッシュボードの R2 → 対象バケット → Settings → Empty Bucket で空にし、同じコマンドをもう一度実行してください（削除済みのものはスキップされます）。本番のバケットには自動削除ルールを付けません。
- 公開だけ止めたい場合は、ダッシュボードの Workers → Settings → Domains & Routes で `workers.dev` を無効にすれば足ります（データは残ります）。

## 設定

環境ごとの名前は `scripts/lib/environments.js` の表で決まります（prod: Worker `octopus-scheduler`、D1 `octopus-scheduler-db`、R2 `octopus-scheduler-assets`）。環境変数 `CLOUDFLARE_D1_NAME` / `CLOUDFLARE_R2_BUCKET` による変更はできません。独自ドメインを使うときだけ、ローカルの環境変数 `OCTOPUS_DOMAIN_PROD` にドメインを入れると `wrangler.prod.toml` に `routes` が出力されます（ドメインはリポジトリに書かない）。

ルートフォルダの設定は不要です（R2 のキー接頭辞としてそのまま使われます）。

## 詳細

### 既存の設定ファイルを手で管理している場合

セッション機能に必要な設定を追記してください。`wrangler.example.toml` 末尾の `[[durable_objects.bindings]]`、`[[migrations]]`、`[[ratelimits]]` です。`[[ratelimits]]` が無いとレート制限は無効になります。無い場合は R2 版に自動でフォールバックしますが、大人数には向きません。

### 無差別アクセスへの備え（レート制限）

公開 URL は不特定多数から到達できるため、`/rpc` と `/ws` の入口で R2・D1・Durable Object に触る前にレート制限をかけます（`packages/infrastructures/src/cloudflare/rate-limit.ts`）。

| バインディング | 対象 | 既定の上限 |
| --- | --- | --- |
| `LOGIN_LIMITER` | `accounts_login`（総当たり対策） | 接続元 IP ごとに 60 回 / 60 秒（受付で参加者が会場の共有 IP から一斉にログインしても弾かれないよう、緩めにしてある） |
| `PUBLIC_LIMITER` | その他の `/rpc` と `/ws`（受付 QR の `accounts_loginWithKey` を含む） | 接続元 IP ごとに 1200 回 / 60 秒（会場の共有 IP を考慮して緩め） |

受付 QR のログインキーは約 244 ビットのランダム値で総当たりが成り立たないため、`accounts_loginWithKey` は専用の厳しい枠を使いません（ID 単位の失敗ロックはパスワードと共有）。

- 上限は `wrangler.example.toml` の `[[ratelimits]]` で変更できます。超過は 429 を返します。
- カウンタは Cloudflare のロケーションごとの結果整合で、厳密な上限ではありません。アカウント内で `namespace_id` を重複させないでください。
- 独自ドメイン（ゾーン）が無いため、Cloudflare Access や WAF のレート制限ルールは使っていません。ドメインを用意すれば管理系を Access で隠せます。
- アカウント側のロック（同一 ID 5 回失敗で 15 分）と組み合わせて使います。

### 無料枠

セッション機能は **セッション 1 件につき Durable Object 1 つ**（SQLite バックエンド＝無料プラン可）で、更新は WebSocket で push します。ポーリングだと参加者 300 人で無料枠（Workers 10 万リクエスト/日）を約 17 分で使い切るためです。

想定最大（参加者 300 人・2 時間のイベントを 1 日 2 回）でも無料枠の 30% 以内に収まることを、`packages/session-hub` の予算テストで固定しています。試算と設計ルールは [session-hub.md](session-hub.md#cloudflare-無料枠の予算) を参照してください。

### ローカルでの動作確認

`npm run build && npm run e2e` で、ローカルの実 workerd（`wrangler dev --local`）に対して Durable Object / WebSocket を含む通しの動作を確認できます。ダミー ID のローカル設定を一時ディレクトリに作るだけで、リモートには触れません。
