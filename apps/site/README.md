# MADO のサイトとローカル入口

ルートで下記のビルド環境を準備し、`node apps/site/build.mjs --serve` を実行します。出力先は `.build/site`、入口は http://127.0.0.1:4400/ です。ファイル直開きには対応しません。初回のオンライン読み込み後、対応ブラウザーでホームをインストールできます。静的シェルとビルド時に列挙したファイルだけを保存し、アカウント、API、認証情報、作品の応答を保存しません。新しいサービスワーカーは旧タブが終了した後に有効になり、旧版の専用キャッシュを削除します。

## Web プレビューと配信対象

ホームの「SDK 例を試奏する」または作品案内から `/studio` を開き、「SDKデモ・光のものさしを試す」を押します。音声開始 → ENGINE → 仮想ノート C4 または入力 C のゲートで試奏します。停止後は再び音声開始と出力の選択が必要です。試奏にはオンライン接続が必要です。

S の studioAssets がビルド時に SDK 例 `user/example/lantern` 1.0.0（CC0-1.0）を生成します。W は 1,372 バイトと全体 SHA-256 `8e96e42332614f381f2edd9028767291d4f0201f3e394283414be3a129092093` を検証します。S が選択時にも検証し、再読込時は未選択に戻ります。履歴や共有 URL に作品データを入れません。id または v があるリンクは従来どおり W で解決し、デモには切り替えません。公開・所有・転送の権限は付与しません。

L は Linux x86-64、Node 26.15.0、Corepack 0.37.0、pnpm 11.29.1 で次を実行します。

```sh
corepack pnpm install --frozen-lockfile
bash tools/bootstrap.sh
source tools/sdk-env.sh
node apps/site/build.mjs
```

成功した同一ビルドの `.build/site/` だけを L に静的ファイルとして渡します。外側の `.build/site-inventory.json` は検証専用です。各 path の bytes と digest（SHA-256）を実ファイルと照合し、不足・追加・不一致があれば配信を止めます。失敗したビルドの残存ファイルは使いません。実際の配信パッケージには L がヘッダー、版情報とルート処理を加えます。[配備手順](../../ops/web-preview.md)を参照してください。

- シェルは `/index.html`、`/192.png`、`/512.png`、`/manifest.webmanifest`、`/assets/` 内の生成済み index JS・CSS と Jost、Noto Sans、Noto Sans JP の WOFF2 です。`/sw.js` はルートスコープで更新します。`/NOTICE.txt` に各フォントの OFL と Zudo Icons の MIT 表示を収録します。
- S の追加物は `/core.wasm`（application/wasm）、`/assets/studio-worker.mjs` と `/assets/studio-output.mjs`（text/javascript）、`/assets/studio-lantern.mado`（application/octet-stream）です。更新のある固定名ファイル、HTML と SW は no-store とし、この4件は SW に保存しません。ハッシュ付き静的資産だけを長期保存できます。
- GET・HEAD の SPA 入口は `/`、`/studio`、`/programs`、`/programs/:id`（3 桁または user/owner/slug）、`/account`、`/device`、`/publish`。packages/contract/routes.mjs のパス照合に従い、末尾スラッシュ、API、存在しない資産や任意のパスに HTML を返しません。
- SDK ツリー、テスト、作者サーバー、合成会員、ソースマップ、秘密情報、インベントリ自体は配信対象外です。

## 組み込み

- entry.ts で start に F の Pages のうち studio、device、gallery と、account.ts の Identity を渡せます。未接続なら機能ごとに利用不可を表示します。テスト用プロバイダーは tests/site に限定しています。A 統合時には実 API を使い、G/I で再検証してください。
- 第 3 引数はビルド時に承認された固定カタログ専用です。001〜010 は未収録です。P01 の承認後、各 program.mado と固定 ID・版・サイズ・全体ハッシュを照合し、同じバイト列をビルドに静的に含める必要があります。空のカタログから API には迂回しません。作品の検証は音声、転送、機器へのアクセスを許可しません。ホームの波紋はサイト固有の描画です。
- packages/ui の installQueue は表示と取り外し要求のみを扱います。所有者がキューを保持し、明示操作で転送してください。機器の許可取得は U が担当します。

## 比較と検証

W の試奏テストは `product(dir)` で製品の entry.ts をそのままビルドし、L の `admit` で配信ファイルとキャッシュを検証します。ホームから試聴室に入り、デモ取得と WASM 読み込みの失敗後に再試行し、48 kHz の AudioWorklet 出力と左右メーター、停止後の解放、履歴移動を確認します。S の検査も製品入口で実行する場合は `STUDIO_W_ENTRY=1 node tools/check.mjs S` を使用します。

`node tools/check.mjs W` で型、Launch、合成会員、解放待ち、オフライン、製品ビルドと F の画面を検証します。design/README.md の手順で参照版を 4398 に起動した場合は `W_COMPARE=1 node tools/check.mjs W` で追加比較します。ローカルの別版 Chromium による診断には W_DIAGNOSTIC_BROWSER を指定できます。CI はこの指定を無視します。画面と計測値は test-results/site-rc、別版での診断は test-results/site-diagnostic に出力します。比較用画面や他プロジェクトの画像は配布しません。

参照リビジョンは 32777a7549ee61333a80266d21dcbc0077e1e476 です。README、src/styles の ui-tokens.css、scopes.css、public.css、ui/index.ts、tests/consumers を参照し、F の design/tokens.css と design/fixture.mjs、fixture.css に合わせています。

|比較対象|MADO での対応と差分|
|---|---|
|/tokens/ と /examples/|紙、文字、面、入力境界、フォーカスを共通化。保存キーは mado-theme|
|/components/density/ と Nested|コンパクトなつまみ、標準の CTA、密度から独立した説明文。ホームは一覧の二列カードを一つの大きな 2:1 ステージに変更|
|/components/ と ui/button、icons、notice|文字に Rounded アイコンを添え、操作とエラーを区別。待機中は二重送信を防止|
|ui/tree、dialog、motion|平坦なリンクに開閉ボタンは置かず、操作説明は同じスコープ内のネイティブダイアログ。動きを減らす設定では手動でコマ送り|

実データ、独立レビュー、実機、公開環境の承認はこのチェックには含みません。

4 画面幅 × 2 配色 × 2 入力条件ごとに、製品ビルドの未接続画面と別ポートでビルドした合成会員画面を検査します。合成データで登録・ログインの両方を操作し、再送後の戻り先、入力訂正、失敗後のフォーカス、復元、ログアウトを確認します。キャッシュ更新試験は同じオリジンで別ビルドを配信し、旧タブを閉じるまでの待機と、有効化後のオフライン起動を検証します。参照版との追加比較では 4 ページの見出し、本文の色と寸法、表示領域と Nested の操作部を照合します。
