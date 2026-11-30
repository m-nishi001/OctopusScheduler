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
├─ sync-engine/          素材・一覧の同期(新しいほうが勝つ)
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
| データ取得 | `useCachedResource` / `useCachedCollection` で「IndexedDB を即表示 → 背景で更新、書き込みは楽観的更新」。通信待ちを画面に出さない |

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

## 同期（sync-engine）

端末（IndexedDB）とサーバー（Drive / R2）の間を、バックグラウンドで「新しいほうが勝つ」で揃えます（端末のデータを消した直後は例外です。[端末のデータの後始末](#端末のデータの後始末)）。

- **一覧は、種類(kind)ごとに `{ data, updatedAt }` のレコードを1件**持ちます（画面設定・賞品・メンバー設定・クイズ一覧）。データと最終更新日時は一緒に1回で書き、更新日時は `max(いま, 前の更新日時 + 1)` です（端末の時計がずれても、自分の編集が負けない）。レコードが無いことと、空の一覧 `[]` は区別されるので、全件削除も同期されます。
- **サーバーにも同じ `{ updatedAt, data }` を、テキストのまま保存**します（`<module>/json/<名前>.json`）。サーバーは中身を見ず、サーバーの時刻も使いません。
- **push は保存して終わり**で、端末へ書き戻しません。送信の最中に編集しても、端末のほうが新しいままなので、次の同期で送られます。
- **pull は、判定のときからローカルの更新日時が変わっていなければ、サーバーのレコードをそのまま1回書く**だけです。書く直前にもう一度読み、変わっていたら書かずに戻ります（その編集は次の同期で送られます）。
- この動きは `blobRecordSyncTarget(kind, ローカル, サーバー)`（`sync-engine`）に1つにまとめ、各リポジトリはそれを呼ぶだけです。素材（画像・音声）は1件ごとの SyncTarget のままです。
- 結果は対象ごとの一覧 `SyncSummary.results`（`pushed` / `pulled` / `skipped` / `failed` と、失敗の理由）です。`useBackgroundSyncCore` は、失敗と「他の端末の変更を反映した」記録を、時刻付きで直近50件までメモリに持ち、ヘッダーの同期表示（`SyncStatusIndicator`）を押すと詳細として開けます。保存はしません。
- 他の端末の変更を取り込むと `syncPulled` が通知され、名簿・賞品・クイズ一覧・素材・画面設定の画面が読み直します。
- 制約: 一覧全体を1つの単位として同期するので、2台でほぼ同時に別の項目を編集すると、あとから保存したほうの一覧が残ります（先に保存した端末の詳細に「他の端末の変更を反映」と残ります）。

## 端末のデータの後始末

正はサーバーで、端末のデータは消えてもよい作業用の複製です。軽量な値（トークン・入室情報など）は sessionStorage に持ち、タブを閉じると消えます。IndexedDB は素材・クイズ・ジャックポットの複製で取り直しが重いので、次の2つの場合だけ消します（実装は `client-common/src/storage/app-indexeddb-manager.ts`）。

- **サーバーの環境が変わったとき**: サーバーは環境の識別ID（`instanceId`）を、ログインとセッション確認の応答で返します。管理者の場合、端末に記録した値と違えば（未記録を含む）、全部消してから記録します。これはログイン中のメンバーを入れる前（同期が始まる前）に終えます。同じ環境へのログインとログアウトでは消しません。
- **ログイン画面の「キャッシュを削除」**: 確認のあと、IndexedDB・sessionStorage・以前の版の localStorage キーを消します。同じ画面に、使用容量の目安（ブラウザが答えられる場合）を表示します。ブラウザは中身を消しても、すぐには容量を返さないことがあります。共用の端末では、ログアウトしても IndexedDB が残るので、これで消します。

消し方と失敗の扱い:

- データベースは削除せず、全ストアの中身を消します。開いたままの接続（同じタブや別タブ）があっても待たされません。対象は `APP_DB_NAMES` です（データベースを増やしたら足します。テストがソースと突き合わせます）。
- 消し始める前に「消している途中」を記録します。1つでも失敗・時間切れ（データベースごとに10秒）なら、新しい `instanceId` は記録せず、ログインは失敗します（接続待ち画面は再試行します）。途中の記録が残る間は、すべての同期が止まります。次のログインでやり直します。

**最初の取り込みのガード**: 消した直後の端末で取り込み前に編集すると、中身の足りないレコードの更新日時が新しくなり、サーバーを上書きしかねません。そのため、消したあとは同期の対象（素材・ジャックポット・メンバー設定・クイズ）ごとに、**一度レコードをサーバーと合わせるまでサーバー側を正**とします（両方にレコードがあれば pull。サーバーに無ければ push）。この間の端末の編集は、サーバーのレコードで置き換わります。印は端末に保存するので再読み込みしても残り、レコードの読み出し・書き込みの失敗や、途中の編集で書けなかった pull では外れません。レコードを取り込んだ(送った・合わせるものが無かった)時点で外し、そのあとのファイルの取得の成否は問いません(以降の端末の編集は、サーバーのレコードが元です)。端末にまだ無いファイルがあっても、送信でサーバーのファイルは消えません: サーバーは一覧から参照が外れたファイルだけを消し、クイズの編集画面は読み込めていないファイルの参照を残して保存します。判定はすべての同期が通る `SyncRunner` で行います。

## 関連

- セッション基盤の設計 → [session-hub.md](session-hub.md)
- 設計の経緯 → [design-decisions.md](design-decisions.md)

## 音楽とスクリーン(メディア)

会場スクリーンと音楽は、予定イベントと管理端末のどちらからも、同じ単体機能を呼びます。経路は、この関数だけです。

- `audio.play(id)` / `audio.stop(id?, fadeSec?)`、`screen.show(spec)` / `screen.clear()`（`control/media/`）。呼び口は、予定イベント(`executeAppEvent`)と、ホストの `media` ハンドラ(`control/media/host-media-commands.ts`)の2つ。
- `screen` は常に1つだけ出す。出したままで、消すのは `clear` だけ。後から出した指示が勝つ(連番は1つ。素材の取得を待つ間に別の指示が来たら、古いほうを捨てる)。`audio` も同じ考え方で、曲ごとの連番を持つ(取得を待つ間に停止が来たら、届いても鳴らさない)。`clear` の戻り先は、常にセッションのホスト画面(ロビー)で、直前の画面は覚えない。
- 素材の取得は `AssetSource.ensure(id)` の1つだけ。手元(IndexedDB)にあればそれを返し、無ければサーバーから取って保存して返す。取得中の Promise を ID ごとに使い回し(二重に取らない)、失敗したら外す(次の呼び出しで取り直す)。持つ状態はこの Map だけ。
- 先読み(`prefetchAll`)は、ホストの準備(`prepareHostData`)の中で、サーバーの一覧を1回取って始める。小さい素材から、同時3件。結果は待たず、失敗は警告まで。指示で要る素材は、先読みの列を待たずに先に取る(`ensure` が直接取りに行く)。
- 管理端末の指示は、`media` 名前空間の4種類だけ(`play {assetId}` / `stop {assetId?, fadeSec?}` / `show {spec}` / `clear`)。検証は `parseMediaCommand`(`model/media/media-command.ts`)の1か所で、ホストが必ず通す。参加者(client)からの指示は捨てる。ホストは素材の取得を待たずに実行する(あとの「消す」が遅れないため)。
- スライドショーは、開始したらそのフォルダの画像を先に `ensure` し、各スライドは自分の画像が取れてから表示する(取得が遅いときは前の画像が長めに映るだけで、抜けない)。フォルダの画像は、この端末(ホスト)の素材の一覧(`readEntries`)の `directoryId` から作る(サーバーへ一覧を取りに行かない)。ホストの一覧は、アプリ全体で動くバックグラウンド同期(`App.vue` が管理者のログイン中に始める)と、ホストの入室時の同期で最新にする。
- 素材の一覧の差は、ルーム状態の `media` 名前空間に載る(`HostMediaSlice`: `rev` / `pending`(ホストにだけある=アップロード前) / `removedIds`(ホストで消したがサーバーに残っている) / `truncated`(載せきれない件数) / `lastError`(再生・表示の失敗))。公開するのは `control/media/media-sync-publisher.ts` で、きっかけは、ホストとしての入室(必ず公開し直すので、前のホストの `pending` は上書きされる)・素材の追加と削除(`assets:updated`)・同期の終わり(`syncDone`)。ルーム状態の 6000 バイトのうち、ここには 1800 バイトまでを割り当て、収まらない分は `truncated` に数える。管理端末(`media-panel.vue`)は、サーバーの一覧に `mergeCatalog` でこの差を合わせて出し、`rev` が変わったらサーバーの一覧を読み直す。`removedIds` は、最後の同期でホストとサーバーが揃っていた素材に限る(他の端末が足した素材を、ホストがまだ取り込んでいないだけのものを、消したことにしない)。
- 限界(承知のうえ): 管理端末は、ホストで何が鳴っている・映っているかは見られない(再生の失敗だけ `lastError` で知らせる)。素材は、Cloudflare ではバイナリのまま `GET /blobs/<module>/<hash>`(長期キャッシュ付き)で返る(GAS だけ api-client の中で base64)。それでも大きな動画の初回は遅く、メモリも食う(取得は `ensure` に閉じ込めてあり、あとで置き換えられる)。全素材を先読みするので、大きな動画が多いとブラウザの保存の上限に当たりうる。
- ホストの音: コマンドは通信で届くため、操作なしの再生になる。ブラウザの自動再生の制限(`AudioContext` が `suspended`)の間は、ホスト画面に案内を出し、クリックで解除する(`AudioService.unlock()`)。
