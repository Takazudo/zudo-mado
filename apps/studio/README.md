# MADO 試聴室（作者向け）

ルート README の固定環境で frozen install、tools/bootstrap.sh、source tools/sdk-env.sh を済ませてから、ルートで次を実行します。

```sh
node apps/studio/local.mjs
```

http://127.0.0.1:4378/studio を開き、音声開始 → ENGINE → C のゲートを押します。連続試聴には C の 1、5、9、13 を選び、シーケンサーを開始します。左右テスト音を選ぶと THRU と MIX も比較できます。停止・パニック・音声中断時は出力を破棄し、再開時は新しいエポックで THRU に戻ります。

「演奏停止」または MIDI Stop でシーケンサーを止めると、音声入力は THRU に戻り、MIDI 出力も解除されます。作品の音を再開するには MIX または ENGINE を選び直し、「開始」を押します。MIDI 出力も使う場合は再度有効にしてください。ステレオ入力で読み込んだ WAV は、別の入力から WAV に戻すと先頭から再生します。

K の作者例 user/example/lantern は毎回 SDK から生成します。素材スロットのないこの例では仮想 USB の接続・抜去表示のみです。素材指定のあるローカル作者作品では宣言名に合う WAV または合成 WAV を渡せます。ローカル読込は承認済みカタログから独立しています。キャッシュの準備後は同じアドレスで再読込できます。ローカル作品・素材・許可状態は保存しません。

S の検証はルートから node tools/check.mjs S を実行します。固定 Chromium が必要です。実機は対象外です。W の製品シェル統合は別工程です。

## 製品用の接続点

W の entry.ts から apps/studio/product.ts の studio を start の features に渡します。W が URL・公開状態・固定カタログと画面の世代を管理し、S は受け取った Launch の独立コピーを K で検証します。選択がない場合は作品一覧へ案内します。版・ID・ファイル全体の SHA-256 が異なると W の再試行画面に戻ります。音声はユーザー操作で開始します。離脱時は W が signal を中断してから disposer の完了を待ちます。

静的ファイルは W の bundle(dir) の後、apps/studio/assets.mjs の studioAssets(dir) で生成し、返された {path,digest} の一覧を照合して W の serve(dir,port,pins) に渡します。ビルドごとに固定環境で K をコンパイルします。公開対象は /core.wasm、/assets/studio-worker.mjs、/assets/studio-output.mjs の 3 件です。画面と CSS は W 本体に含まれます。作者用サーバー、サービスワーカー、作品例は含めません。

W の現在のプレビューでは上記 3 件はオフライン保存対象外です。匿名のオフライン再生には W のキャッシュ対応と承認済みの 001〜010 の原本・固定情報が別途必要です。011〜100 は K・F の合意まで再生権限を追加しません。S の検査では W のビルドに試験時だけ studio を接続し、合成の公開応答を使います。配信設定や工場作品は変更しません。
