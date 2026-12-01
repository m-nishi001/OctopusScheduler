# 3. 事前準備:クイズと画面 {#prep2}

<p class="lead"><span>この章でできること</span>クイズ、抽選会の画面を準備し、同期の状態を確認できます。</p>

人と景品の準備(メンバー・景品)は、2章で説明しています。

### 3-1. クイズを作る {#prep-quiz}

ホームの「クイズの準備」を開きます。「新規クイズ追加」で、問題・回答時間・選択肢・正解を入力します。

<figure class="shot">
<img src="../../assets/images/a-30-quiz-list.webp" alt="クイズ一覧" loading="lazy">
<figcaption>
<strong>クイズ一覧</strong>
<ol class="marks">
<li><span class="n">1</span>クイズを1問追加する</li>
<li><span class="n">2</span>編集する</li>
<li><span class="n">3</span>この問題だけ画面で確認(プレビュー)</li>
<li><span class="n">4</span>削除する</li>
</ol>
</figcaption>
</figure>

<figure class="shot">
<img src="../../assets/images/a-31-quiz-edit-top.webp" alt="クイズの追加・編集ダイアログ(上半分)" loading="lazy">
<figcaption>
<strong>クイズの追加・編集ダイアログ(上半分)</strong>
<ol class="marks">
<li><span class="n">1</span>クイズの名前</li>
<li><span class="n">2</span>回答できる秒数</li>
<li><span class="n">3</span>出題する文章</li>
<li><span class="n">4</span>正解の選択肢</li>
</ol>
</figcaption>
</figure>

選択肢は「選択肢を追加」で1つずつ入れます。文字だけでも、写真つきでも作れます。

<figure class="shot">
<img src="../../assets/images/a-32-quiz-option.webp" alt="選択肢の追加ダイアログ" loading="lazy">
<figcaption>
<strong>選択肢の追加ダイアログ</strong>
<ol class="marks">
<li><span class="n">1</span>選択肢の文字</li>
<li><span class="n">2</span>写真をつけたいときに選ぶ(なくてもよい)</li>
<li><span class="n">3</span>ボタンの色</li>
<li><span class="n">4</span>保存して一覧に戻る</li>
</ol>
</figcaption>
</figure>

<figure class="shot">
<img src="../../assets/images/a-33-quiz-edit-bottom.webp" alt="クイズの追加・編集ダイアログ(下半分)" loading="lazy">
<figcaption>
<strong>クイズの追加・編集ダイアログ(下半分)</strong>
<ol class="marks">
<li><span class="n">1</span>正解した人に贈る景品名(任意)</li>
<li><span class="n">2</span>選択肢を追加する(2〜8個)</li>
<li><span class="n">3</span>保存する</li>
</ol>
</figcaption>
</figure>

<figure class="shot">
<img src="../../assets/images/a-34-quiz-list-added.webp" alt="クイズ追加後の一覧" loading="lazy">
<figcaption>
<strong>クイズ追加後の一覧</strong>
<ol class="marks">
<li><span class="n">1</span>追加したクイズが一覧に出る</li>
</ol>
</figcaption>
</figure>

<p class="note"><b>ポイント</b>保存する前に、「回答（正解）」の欄が正しい選択肢になっているか、あらためて確認しておくと安心です。</p>

<figure class="shot">
<img src="../../assets/images/a-35-quiz-members.webp" alt="クイズ メンバー管理" loading="lazy">
<figcaption>
<strong>クイズ メンバー管理</strong>
<ol class="marks">
<li><span class="n">1</span>クイズの参加者名簿を追加する</li>
</ol>
</figcaption>
</figure>

<p class="note"><b>ポイント</b>クイズ一覧の上のボタンから、クイズをCSV(または選択肢の画像・BGMを含めたZIP)でまとめて書き出し・取り込みできます。取り込みは、ファイルに無いクイズを削除する「置き換え」です。列は ID・タイトル・問題・制限時間(秒)・正解(選択肢の番号)・BGM・正解BGM・景品名・景品画像・景品BGM・開始BGM(クイズ開始の画面で1回流れる)・ランキングBGM(ランキングの画面で1回流れる)・選択肢N・選択肢N画像・選択肢N色(Nは番号)。見出しが古い、素材が見つからない、などの行があるとエラーになり、取り込めません。</p>

<figure class="shot">
<img src="../../assets/images/a-36-quiz-import-preview.webp" alt="クイズ一覧のCSV取込(プレビュー)" loading="lazy">
<figcaption>
<strong>クイズ一覧のCSV取込(プレビュー)</strong>
<ol class="marks">
<li><span class="n">1</span>CSVまたはZIPを選ぶ</li>
<li><span class="n">2</span>追加・更新・変更なし・削除・エラーの件数</li>
<li><span class="n">3</span>エラーの行(理由が出る。1つでもあると取り込めない)</li>
<li><span class="n">4</span>確認できたら取り込む</li>
</ol>
</figcaption>
</figure>

### 3-2. 抽選会の画面を整える {#prep-screens}

「ジャックポットの準備」→「画面設定」では、会場スクリーンに出る文章・画像・BGMを設定します。変更したら必ず「保存」を押します。「説明」は、画像かテキストのページを並べます(1ページずつ手で送る画面なので、効果や秒数はありません)。「オープニング」「エンディング」は、テキストか画像の項目を並べ、項目ごとに効果(流れる・行送り・フェード・静止)、秒数、始めに鳴らす効果音を決めます。「行送り」は、決めた行数ずつ、秒数おきに上へ送ります。「デモ抽選」では、説明のあとに練習として回すか(初期はON)、回す回数(1〜3回)、BGMを決めます。デモ抽選の結果は記録も公開もされず、参加者のスマホにも出ません。「本抽選」では、メンバー抽選のBGM(複数追加できます)、景品抽選が止まるまでの秒数、「参加者が景品ルーレットを止めることができる」(初期はON)、「当選発表で景品名を表示する」(初期はON。外すと景品名を出さず、当選画像を大きく見せます)、確変の決め方(おまかせ・なし・回を指定)と、回を指定するときの確変の回を設定します。

<p class="note"><b>ポイント</b>ほかの端末で保存した変更は、この画面の入力欄にも自動で反映されます。ただし、いま編集している欄は書き換わりません。</p>

<figure class="shot">
<img src="../../assets/images/a-17-jp-screen-opening.webp" alt="画面設定 オープニング" loading="lazy">
<figcaption>
<strong>画面設定 オープニング</strong>
<ol class="marks">
<li><span class="n">1</span>BGM(曲)を選ぶ</li>
<li><span class="n">2</span>表示する文章・画像を追加する</li>
<li><span class="n">3</span>1つずつ内容を編集する</li>
<li><span class="n">4</span>変更したら保存を押す</li>
</ol>
</figcaption>
</figure>

<figure class="shot">
<img src="../../assets/images/a-18-jp-screen-description.webp" alt="画面設定 説明" loading="lazy">
<figcaption>
<strong>画面設定 説明</strong>
<ol class="marks">
<li><span class="n">1</span>説明の文章・画像を追加する</li>
<li><span class="n">2</span>保存する</li>
</ol>
</figcaption>
</figure>

<figure class="shot">
<img src="../../assets/images/a-19-jp-screen-demo.webp" alt="画面設定 デモ抽選" loading="lazy">
<figcaption>
<strong>画面設定 デモ抽選</strong>
<ol class="marks">
<li><span class="n">1</span>デモ中に流す曲</li>
<li><span class="n">2</span>保存する</li>
</ol>
</figcaption>
</figure>

<figure class="shot">
<img src="../../assets/images/a-20-jp-screen-draw.webp" alt="画面設定 本抽選" loading="lazy">
<figcaption>
<strong>画面設定 本抽選</strong>
<ol class="marks">
<li><span class="n">1</span>抽選中に流す曲</li>
<li><span class="n">2</span>止まるまでの秒数</li>
<li><span class="n">3</span>参加者が景品ルーレットを止められるか(外すと、当選者のスマホに停止ボタンが出ない)</li>
<li><span class="n">4</span>確変(連続当選)の設定</li>
<li><span class="n">5</span>設定のままテストする</li>
</ol>
</figcaption>
</figure>

<figure class="shot">
<img src="../../assets/images/a-21-jp-screen-result.webp" alt="画面設定 最終結果" loading="lazy">
<figcaption>
<strong>画面設定 最終結果</strong>
<ol class="marks">
<li><span class="n">1</span>最終結果の曲</li>
</ol>
</figcaption>
</figure>

<figure class="shot">
<img src="../../assets/images/a-22-jp-screen-ending.webp" alt="画面設定 エンディング" loading="lazy">
<figcaption>
<strong>画面設定 エンディング</strong>
<ol class="marks">
<li><span class="n">1</span>エンディングの文章・画像</li>
</ol>
</figcaption>
</figure>

<figure class="shot">
<img src="../../assets/images/a-16-jp-results.webp" alt="ジャックポット管理 抽選結果" loading="lazy">
<figcaption>
<strong>「抽選結果」タブ(本番前のリセットに使う)</strong>
<ol class="marks">
<li><span class="n">1</span>本番前に結果を空に戻す</li>
</ol>
</figcaption>
</figure>

**画面設定をまとめて書き出し・取り込みする場合:**「画面設定」の上のボタンで、6つの画面の設定を書き出せます。書き出すものは screens.zip で、中に 画面ごとの設定を1行ずつ並べた screens.csv と、オープニング・説明・エンディングのページを並べた pages.csv が入ります。「素材も含める」を選ぶと、使っている画像・音も media/ フォルダに入ります。取り込むときは、ZIPを選ぶか(素材のフォルダを一緒に選ぶこともできます)、CSVを1つ選びます。ファイルに出てくる画面だけが、まるごと置き換わります。

<ul>
<li>screens.csv の列は 画面・BGM・メンバー抽選BGM・メンバー結果BGM・景品抽選BGM・デモ抽選・デモ回数・メンバー停止秒・景品停止秒・参加者の停止・確変の決め方・確変の回・景品名表示 です。「画面」は オープニング・説明・デモ抽選・本抽選・最終結果・エンディング のどれかで、1画面1行です。その画面で使わない列は空欄にします(入っているとエラーです)。</li>
<li>デモ抽選は「あり」か「なし」(空欄は「あり」)、デモ回数は 1〜3、メンバー停止秒・景品停止秒は 2〜15、参加者の停止は「可」か「不可」(空欄は「可」)、景品名表示は「あり」か「なし」(空欄や列が無いときは「あり」)、メンバー抽選BGM・メンバー結果BGM・景品抽選BGM は素材の名前を ; で区切って(3つまで)並べます。そのたびに設定した中から1曲をランダムに選んで1回だけ流します。メンバー抽選BGM は、メンバー結果BGM があれば停止が始まるとフェードアウトし、メンバー結果BGM が空なら止まるまで流して止まったらフェードアウトします。メンバー結果BGM は結果の表示を閉じると停止します。景品抽選BGM は、景品の当選BGM があれば停止が始まるとすぐ停止し、当選BGM が空なら止まるまで流して止まったらフェードアウトします(結果の表示中は無音。未設定なら無音)。景品抽選BGM が流れるのは、止める操作をする回だけです。確変の2回目(本当の結果)は操作なしで自動で止まるので、景品抽選BGM は流さず、回り始めから 確変_当選BGM を流します(空なら無音)。確変の決め方は「おまかせ」「なし」「回を指定」のどれかで、確変の回(「3, 7」のように書きます)は「回を指定」のときだけ書きます。回の数が確変対応ありの景品の数と違うと、取り込めますが注意が出ます。</li>
<li>pages.csv の列は 画面・種類・文字・画像・効果・秒数・行数・効果音・名前 です。「画面」は オープニング・説明・エンディング、「種類」は テキスト か 画像、「効果」は 流れる・行送り・フェード・静止 で、行の順にページが並びます。説明のページには、効果・秒数・行数・効果音は入れられません。</li>
<li>値は上の日本語の決まった語だけです(TRUE/FALSE や ○× は使えません)。見つからない素材、音と画像の取り違え、決まった語でない値はエラーになり、エラーの行が1つでもあると取り込めません。以前の縦長の形式(項目の列があるもの)は取り込めません。</li>
<li>取り込むと、開いている画面設定が読み直されます。</li>
</ul>

<figure class="shot">
<img src="../../assets/images/a-23-jp-screen-import.webp" alt="画面設定のCSV取込(プレビュー)" loading="lazy">
<figcaption>
<strong>画面設定のCSV取込(プレビュー)</strong>
<ol class="marks">
<li><span class="n">1</span>CSVまたはZIPを選ぶ</li>
<li><span class="n">2</span>追加・更新・変更なし・エラーの件数</li>
<li><span class="n">3</span>エラーの行(同じ画面・項目の重複など。理由が出る)</li>
<li><span class="n">4</span>確認できたら取り込む</li>
</ol>
</figcaption>
</figure>

### 3-3. 設定の他のタブ {#prep-other}

ふだんは触らなくて構いません。画像・動画・音声の素材(アセット)と、予定イベントの実行を管理する場所です。予定イベントは「音楽」「スクリーン」「画面遷移」の3種類です。アセットとイベントは、どちらも上のボタンからCSV/ZIPでまとめて書き出し・取り込みできます。アセットの列は「名前」と「フォルダ」(フォルダは1階層だけ)、取り込むときは、名前と同じファイルが入った素材フォルダか、ZIPを選びます。イベントの列は ID・種別・開始・終了・素材・表示・フォルダ・切替秒・切替効果・フェードアウト秒・遷移先URL で、取り込みはファイルに無いイベントを削除する置き換えです。当日に音楽やスクリーンを手元で出す方法は 4-7 を参照してください。名簿(メンバー)は 2-1 で説明しています。

<div class="pair w">
<figure class="shot">
<img src="../../assets/images/a-05-settings-assets.webp" alt="設定のアセットタブ" loading="lazy">
<figcaption>
<strong>設定のアセットタブ</strong>
<ol class="marks">
<li><span class="n">1</span>画像・音声を登録する</li>
</ol>
</figcaption>
</figure>
</div>

<div class="pair w">
<figure class="shot">
<img src="../../assets/images/a-06-settings-events.webp" alt="設定のイベントタブ" loading="lazy">
<figcaption>
<strong>設定のイベントタブ</strong>
<ol class="marks">
<li><span class="n">1</span>イベントを追加する</li>
<li><span class="n">2</span>選んだイベントを実行する</li>
</ol>
</figcaption>
</figure>
</div>

### 3-4. 同期の状態と詳細を確認する {#prep-sync}

設定した内容は、この端末に保存されると同時に、自動でサーバーへ送られます。別の端末で変えた内容も、自動で取り込まれます。画面の右上(ヘッダー)の表示で、いまの状態を確かめられます。

- **同期済み** … 送るものも取り込むものも残っていません。
- **同期中...** … 送信または取り込みをしています。
- **同期エラー(押すと詳細)** … 通信などの失敗で、送れなかったものがあります。次の同期で、自動でもう一度送ります。

この表示は押せます。押すと「同期の状態」が開き、**失敗した対象と理由**、そして**他の端末の変更を反映した記録**(直近50件。この画面を開いている間だけ残ります)を、時刻つきで確かめられます。ふだんは見なくて構いません。「値が知らないうちに変わった」「保存したはずなのに反映されない」ときに開いてください。

<figure class="shot">
<img src="../../assets/images/a-41-sync-error.webp" alt="ヘッダーの同期エラーの表示" loading="lazy">
<figcaption>
<strong>ヘッダーの同期エラーの表示</strong>
<ol class="marks">
<li><span class="n">1</span>押すと、同期の詳細が開く</li>
</ol>
</figcaption>
</figure>

<figure class="shot">
<img src="../../assets/images/a-40-sync-detail.webp" alt="同期の状態(詳細)" loading="lazy">
<figcaption>
<strong>同期の状態(詳細)</strong>
<ol class="marks">
<li><span class="n">1</span>他の端末の変更を反映した記録</li>
<li><span class="n">2</span>送信に失敗した記録(対象と理由)</li>
</ol>
</figcaption>
</figure>

<p class="note"><b>ポイント</b>送信の途中で別の値を保存しても、あとの値が残り、次の同期で送られます。</p>

<p class="warn"><b>注意</b>ゲームの設定(画面設定・景品・名簿・クイズなど)は、一覧全体を1つの単位として「新しく保存したほうが残る」しくみです。2台でほぼ同時に別の項目を編集すると、あとから保存したほうの一覧が残り、先に保存した端末の変更は取り込まれません。先に保存した端末の詳細には「他の端末の変更を反映」と記録されるので、何が起きたかを確かめられます。同じ設定は、できるだけ1台で編集してください。</p>

<nav class="pager" aria-label="前後の章">
<a class="prev" href="02-prep-people.md"><small>前の章</small>‹ 2. 事前準備:人と景品</a><a class="next" href="04-day.md"><small>次の章</small>4. 当日の進行 ›</a>
</nav>
