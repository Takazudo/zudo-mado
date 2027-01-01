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

W の entry.ts から apps/studio/product.ts の studio を start の features に渡します。W が URL・公開状態・固定カタログと画面の世代を管理し、S は受け取った Launch の独立コピーを K で検証します。版・ID・ファイル全体の SHA-256 が異なると W の再試行画面に戻ります。離脱時は W が signal を中断してから disposer の完了を待ちます。

作品未選択の /studio では「SDKデモ・光のものさしを試す」を選び、音声開始 → ENGINE → 仮想ノート C4 または C のゲートで試聴できます。停止後は音声開始と ENGINE を選び直します。再読み込みすると未選択に戻ります。デモの取得先は固定です。クエリやフラグメント付き URL、公開 API、工場カタログ、作者用ファイルはデモ選択に使いません。デモにはファイル読込、USB、外部 MIDI の操作はありません。

静的ファイルは W の bundle(dir) の後、apps/studio/assets.mjs の studioAssets(dir) で生成し、返された {path,digest} の一覧を照合して W の serve(dir,port,pins) に渡します。ビルドごとに固定環境で K をコンパイルします。画面と CSS は W 本体に含まれます。追加の配信対象は次の 4 件です。

- /core.wasm
- /assets/studio-worker.mjs
- /assets/studio-output.mjs
- /assets/studio-lantern.mado （application/octet-stream）

最後の 1 件は sdk/example.mjs から K で生成した user/example/lantern 1.0.0「光のものさし」です。CC0-1.0、1,372 バイト、全体 SHA-256 は `8e96e42332614f381f2edd9028767291d4f0201f3e394283414be3a129092093` です。生成時と選択時の両方で照合します。作者用サーバー、作者モジュール、テストデータは含めません。工場作品の再生権限は変更しません。

`node tools/check.mjs S` は W のビルドに試験時だけ studio を接続します。通常の Launch の試験だけで別の合成作品の公開応答を使います。W が製品入口を接続した後は `STUDIO_W_ENTRY=1 node tools/check.mjs S` で entry.ts の置換を外し、W の配信ヘルパーに 4 件を渡して再検査します。画像と計測結果はそれぞれ test-results/studio/screens/ と test-results/studio/w-entry/ に分けます。製品の配信設定やオフライン保存は W の担当です。
