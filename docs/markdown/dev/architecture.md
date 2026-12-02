# アーキテクチャ

> **要点**
> - monorepo。ホストの Web アプリは `apps/app-scheduler` の 1 つだけ。機能は `packages/*` に分ける
> - 各機能パッケージは `client/`（画面）と `server/`（エンドポイント）を持ち、公開 API 以外には依存しない
> - GAS と Cloudflare の差は `packages/infrastructures` のポート＆アダプターに閉じ込める
> - クライアントとサーバーの通信は「エンドポイント契約」で型付けし、`npm run verify` で突き合わせる

## 構成

```text
apps/
└─ app-scheduler/        ホスト Web アプリ（設定画面・実行画面・ログインなど）

packages/
├─ accounts/             メンバー名簿・ログイン・セッション・認可
├─ session-hub/          ホスト／管理／参加者を結ぶセッション基盤
├─ participant-portal/   ログイン済み参加者のスマホ向けポータル（画面のみ。通信は session-hub）
├─ game-jackpot/         ジャックポット抽選
├─ game-quiz/            クイズ
├─ infrastructures/      GAS／Cloudflare の実装を差し替える層
├─ sync-engine/          版を確かめる保存と、端末の控えへの取り込み
├─ client-common/        クライアント共通サービス
├─ composables/          共通 composable（useCachedResource など）
└─ ui-kit/               共通 UI 部品・デザイントークン
```

## 設計ルール

| ルール | 内容 |
| --- | --- |
| モジュール境界 | `package.json`（workspaces）が境界。`tsconfig.json` はコンパイラ設定に徹する |
| 公開 API | 各パッケージの `src/index.ts`（と `/server`）だけを公開し、他パッケージは内部パスに依存しない |
| 機能パッケージの形 | `src/client`（画面）と `src/server`（エンドポイントと契約）。ゲームは「単体アプリ」と「ホストに合成される機能」の二役を公開 API で分けている |
| 環境差 | `infrastructures` の `interfaces/`（契約）に対し、`gas/` と `cloudflare/` が実装を持つ。機能側は環境を知らない |
| UI | 設定画面は `ui-kit` の部品だけで組む |
| データ取得 | 版付きのレコードは「端末の控えを表示 → pull で更新」、保存はサーバーの応答まで待つ(下の「保存と取り込み」)。参照だけの取得は `useCachedResource` / `useCachedCollection` |

## サーバー側のつながり

1. 各機能パッケージが `src/server/*-api-contract.ts` にエンドポイント名を、`endpoints.ts` に実装を置く。
2. GAS では `infrastructures/src/gas/index.ts` が各機能の `/server` を取り込み、esbuild が公開関数を生成して 1 つのバンドルにする。Cloudflare では `infrastructures/src/cloudflare/index.ts` が同じハンドラを Worker から呼ぶ。
3. `npm run verify` が、クライアントの呼び出し名とサーバーの公開関数が契約と一致しているかを検証する。
4. すべてのエンドポイントは `secure("admin" | "public", handler)` で認可を宣言する（[authentication.md](authentication.md)）。

## 主な部品の置き場

| もの | 置き場 |
| --- | --- |
| 予定イベント（音楽・スクリーン・画面遷移） | 保存形 `AppEventData`（`model/app-event/`）がそのまま実行時の型。種類ごとの違いは `control/app-event/app-event.ts` の表（実行 `RUNNERS`・新規の初期値 `EMPTY_FIELDS`）だけにある。編集は共通の `ScheduledEventDialog` と、種類ごとのフォーム `ui/pages/settings/app-events/events/*-form.vue` |
| エンドポイントの成功・失敗の変換 | `respond()`（`infrastructures/interfaces`）。各 `endpoints.ts` はこれで本体を包む |
| 複数のパッケージで使う小さな部品 | `client-common`（`blobToDataUrl`・日時）、`ui-kit`（`lockScroll` など） |
| セッション基盤の中核 | `session-hub/src/server/engine/`（`engine-core` / `engine-join` / `engine-feed` / `engine-commands` / `engine-rounds`。外からは `session-engine.ts` 経由）と、`server/room/`（`room-core`・`room-repo`・`room-types`）。詳しくは [session-hub.md](session-hub.md) |

## 保存

アセットや JSON は、環境を問わず `<module>/<kind>/<name>` のルート相対パスで保存します（例: `octopus-scheduler/assets/1_a.png`、`quiz-game/json/quiz-list.json`）。パスの組み立ては `packages/infrastructures/src/compositions/storage-paths.ts` に集約され、各環境のアダプタが実体に対応付けます。

| 種類 | GAS | Cloudflare |
| --- | --- | --- |
| 単純な値（名簿・設定など） | スクリプト プロパティ | R2（`__scalars__/` プレフィックスの下） |
| ファイル・JSON | Drive（ルートフォルダ配下） | R2（バケット直下の `<module>/<kind>/<name>`） |
| キャッシュ・ロック | CacheService・ScriptLock | D1（`cache_entries`・`locks` テーブル） |
| セッションルーム（当日の進行） | スクリプト プロパティ（KV） | Durable Object（`SESSION_ROOM`。1 セッション 1 つ） |

図解は [しくみ(図解)](../manual/architecture.md) を参照してください。

## 保存と取り込み（sync-engine）

正はサーバーで、端末（IndexedDB）は取り込み（pull）と保存の成功でだけ更新する控えです。端末の控えをサーバーへ送ることはありません。対象は、クイズ・ジャックポット（景品と画面設定）・当選しやすさ・素材の一覧の4つのレコードです（予定イベントは、操作を1回ずつサーバーへ送る別の方式）。

- **サーバー**は `{ "version": n, "data": … }` を `<module>/json/<名前>.json` に置き、版を振ります（0 はレコードなし）。形式が違う・読めない場合は、空と扱わず例外にします。
- 保存は `saveRecord({ baseVersion, json })` の形で、ロックの中で「版を比べる → 参照するファイルを確かめる → 書く → 外れたファイルを消す」を行います。戻り値は次の3つです。

| API | 戻り値 |
|---|---|
| `quizGame_saveRecord` / `jackpotGame_saveRecord` / `jackpotGame_saveMemberExtras` / `octopusScheduler_saveAssetRecord` | `{ result: "saved", version }`、`{ result: "conflict", json }`（何も書かない。最新を同梱）、`{ result: "missing-blobs", hashes }`（何も書かない） |

- **クライアント**は `ServerRecord`（`cached` / `readLatest` / `pull` / `commit`）を使います。`commit` は「最新を読む → 変更（純関数）を当てる → 足すファイルを上げる → 版を添えて保存」を行い、衝突したら最新に当て直します。表示していた内容（`seen`）と最新が違う項目は `StaleEditError` で中止します（`putItem`）。取り込み（ZIP・CSV・CLI）はプレビューで読んだ版を前提にします。サーバーの応答まで完了せず、失敗したら控えは変えません。
- **pull** は、サーバーを読み、版が大きいときだけ控えを書き、足りないファイルを取り、参照されない端末のファイルを片づけます。控えが変わったら `records:changed { kind }` を通知し、一覧の画面が読み直します。素材と予定イベントは管理者のログイン中（`App.vue`）、クイズとジャックポットは管理画面の表示中に、開いたとき・60秒ごと・タブに戻ったときに取り込みます。ホストの準備（`prepareHostData`）でも取り込みます。
- ファイル（画像・音声・動画）は内容のハッシュを名前にした中身の変わらないファイルです。保存で上げるのは、今回足すもののうちサーバーに無いものだけです。保存に失敗して残った孤立ファイルは消しません。

## 端末のデータの後始末

正はサーバーで、端末のデータは消えてもよい控えです。軽量な値（トークン・入室情報など）は sessionStorage に持ち、タブを閉じると消えます。IndexedDB は素材・クイズ・ジャックポットの控えで取り直しが重いので、次の2つの場合だけ消します（実装は `client-common/src/storage/app-indexeddb-manager.ts`）。

- **サーバーの環境が変わったとき**: サーバーは環境の識別ID（`instanceId`）を、ログインとセッション確認の応答で返します。管理者の場合、端末に記録した値と違えば（未記録を含む）、全部消してから記録します。これはログイン中のメンバーを入れる前（取り込みが始まる前）に終えます。版は環境ごとに0から始まるので、消さないと古い控えが「新しい版」として残ります。同じ環境へのログインとログアウトでは消しません。
- **ログイン画面の「キャッシュを削除」**: 確認のあと、IndexedDB・sessionStorage・以前の版の localStorage キーを消します。同じ画面に、使用容量の目安（ブラウザが答えられる場合）を表示します。ブラウザは中身を消しても、すぐには容量を返さないことがあります。共用の端末では、ログアウトしても IndexedDB が残るので、これで消します。

消し方と失敗の扱い:

- データベースは削除せず、全ストアの中身を消します。開いたままの接続（同じタブや別タブ）があっても待たされません。対象は `APP_DB_NAMES` です（データベースを増やしたら足します。テストがソースと突き合わせます）。
- 状態は `{ instanceId }` の1件です。消し始める前に `null` を書き、全部消せたときだけ新しい `instanceId` を書きます。1つでも失敗・時間切れ（データベースごとに10秒）なら `null` のままで、ログインは失敗します（接続待ち画面は再試行します）。次のログインでやり直します。

## 関連

- セッション基盤の設計 → [session-hub.md](session-hub.md)
- 設計の経緯 → [design-decisions.md](design-decisions.md)

## 音楽とスクリーン(メディア)

会場スクリーンと音楽は、予定イベントと管理端末のどちらからも、同じ単体機能を呼びます。経路は、この関数だけです。

- `audio.play(id)` / `audio.stop(id?, fadeSec?)`、`screen.show(spec)` / `screen.clear()`（`control/media/`）。呼び口は、予定イベント(`executeAppEvent`)と、ホストの `media` ハンドラ(`control/media/host-media-commands.ts`)の2つ。
- `screen` は常に1つだけ出す。出したままで、消すのは `clear` だけ。後から出した指示が勝つ(連番は1つ。素材の取得を待つ間に別の指示が来たら、古いほうを捨てる)。`audio` も同じ考え方で、曲ごとの連番を持つ(取得を待つ間に停止が来たら、届いても鳴らさない)。`clear` の戻り先は、常にセッションのホスト画面(ロビー)で、直前の画面は覚えない。
- 素材の取得は `AssetSource.ensure(id)` の1つだけ。手元(IndexedDB)にあればそれを返し、無ければサーバーから取って保存して返す。取得中の Promise を ID ごとに使い回し(`ensure` どうしでは二重に取らない)、失敗したら外す(次の呼び出しで取り直す)。持つ状態はこの Map だけ。
- 先読みは、ホストの準備(`prepareHostData`)の中で始める素材の pull。小さい素材から取る。結果は待たず、失敗は警告まで。指示で要る素材は、pull を待たずに取る(`ensure` が直接取りに行く)。
- 管理端末の指示は、`media` 名前空間の4種類だけ(`play {assetId}` / `stop {assetId?, fadeSec?}` / `show {spec}` / `clear`)。検証は `parseMediaCommand`(`model/media/media-command.ts`)の1か所で、ホストが必ず通す。参加者(client)からの指示は捨てる。ホストは素材の取得を待たずに実行する(あとの「消す」が遅れないため)。
- スライドショーは、開始したらそのフォルダの画像を先に `ensure` し、各スライドは自分の画像が取れてから表示する(取得が遅いときは前の画像が長めに映るだけで、抜けない)。フォルダの画像は、この端末(ホスト)の素材の一覧(`readEntries`)の `directoryId` から作る(サーバーへ一覧を取りに行かない)。ホストの一覧は、管理者のログイン中の定期の取り込みと、ホストの入室時の取り込みで最新にする。
- ルーム状態の `media` 名前空間に載せるのは `HostMediaSlice`(`rev` / `lastError`(再生・表示の失敗))だけ。公開するのは `control/media/media-sync-publisher.ts` で、きっかけは、ホストとしての入室・素材の控えの変化(`records:changed`)・再生の失敗。管理端末(`media-panel.vue`)はサーバーの一覧を出し、`rev` が変わったら読み直す。
- 限界(承知のうえ): 管理端末は、ホストで何が鳴っている・映っているかは見られない(再生の失敗だけ `lastError` で知らせる)。素材は、Cloudflare ではバイナリのまま `GET /blobs/<module>/<hash>`(長期キャッシュ付き)で返る(GAS だけ api-client の中で base64)。それでも大きな動画の初回は遅く、メモリも食う(取得は `ensure` に閉じ込めてあり、あとで置き換えられる)。全素材を先読みするので、大きな動画が多いとブラウザの保存の上限に当たりうる。
- ホストの音: コマンドは通信で届くため、操作なしの再生になる。ブラウザの自動再生の制限(`AudioContext` が `suspended`)の間は、ホスト画面に案内を出し、クリックで解除する(`AudioService.unlock()`)。
