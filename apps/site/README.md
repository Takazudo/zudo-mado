# MADO のサイトとローカル入口

ルートで固定版をインストールし、`node apps/site/build.mjs --serve` を実行します。出力先は `.build/site`、入口は http://127.0.0.1:4400/ です。ファイル直開きには対応しません。初回のオンライン読み込み後、対応ブラウザーでホームをインストールできます。静的シェルとビルド時に列挙したファイルだけを保存し、アカウント、API、認証情報、作品の応答を保存しません。新しいサービスワーカーは旧タブが終了した後に有効になり、旧版の専用キャッシュを削除します。

## 組み込み

- entry.ts で start に F の Pages のうち studio、device、gallery と、account.ts の Identity を渡せます。未接続なら機能ごとに利用不可を表示します。テスト用プロバイダーは tests/site に限定しています。A 統合時には実 API を使い、G/I で再検証してください。
- 第 3 引数はビルド時に承認された固定カタログ専用です。001〜010 は未収録です。P01 の承認後、各 program.mado と固定 ID・版・サイズ・全体ハッシュを照合し、同じバイト列をビルドに静的に含める必要があります。空のカタログから API には迂回しません。作品の検証は音声、転送、機器へのアクセスを許可しません。ホームの波紋はサイト固有の描画です。
- packages/ui の installQueue は表示と取り外し要求のみを扱います。所有者がキューを保持し、明示操作で転送してください。機器の許可取得は U が担当します。

## 比較と検証

`node tools/check.mjs W` で型、Launch、合成会員、解放待ち、オフライン、製品ビルドと F の画面を検証します。design/README.md の手順で参照版を 4398 に起動した場合は `W_COMPARE=1 node tools/check.mjs W` で追加比較します。ローカルの別版 Chromium による診断には W_DIAGNOSTIC_BROWSER を指定できます。CI はこの指定を無視します。画面と計測値は test-results/site に出力します。比較用画面や他プロジェクトの画像は配布しません。

参照リビジョンは 32777a7549ee61333a80266d21dcbc0077e1e476 です。README、src/styles の ui-tokens.css、scopes.css、public.css、ui/index.ts、tests/consumers を参照し、F の design/tokens.css と design/fixture.mjs、fixture.css に合わせています。

|比較対象|MADO での対応と差分|
|---|---|
|/tokens/ と /examples/|紙、文字、面、入力境界、フォーカスを共通化。保存キーは mado-theme|
|/components/density/ と Nested|コンパクトなつまみ、標準の CTA、密度から独立した説明文。ホームは一覧の二列カードを一つの大きな 2:1 ステージに変更|
|/components/ と ui/button、icons、notice|文字に Rounded アイコンを添え、操作とエラーを区別。待機中は二重送信を防止|
|ui/tree、dialog、motion|平坦なリンクに開閉ボタンは置かず、操作説明は同じスコープ内のネイティブダイアログ。動きを減らす設定では手動でコマ送り|

実データ、独立レビュー、実機、公開環境の承認はこのチェックには含みません。
