# MADO 試聴室（作者向け）

ルート README の固定環境で frozen install、tools/bootstrap.sh、source tools/sdk-env.sh を済ませてから、ルートで次を実行します。

```sh
node apps/studio/local.mjs
```

http://127.0.0.1:4378/studio を開き、音声開始 → ENGINE → C のゲートを押します。連続試聴には C の 1、5、9、13 を選び、シーケンサーを開始します。左右テスト音を選ぶと THRU と MIX も比較できます。停止・パニック・音声中断時は出力を破棄し、再開時は新しいエポックで THRU に戻ります。

K の作者例 user/example/lantern は毎回 SDK から生成します。素材スロットのないこの例では仮想 USB の接続・抜去表示のみです。素材指定のあるローカル作者作品では宣言名に合う WAV または合成 WAV を渡せます。ローカル読込は承認済みカタログから独立しています。キャッシュの準備後は同じアドレスで再読込できます。ローカル作品・素材・許可状態は保存しません。

S の検証はルートから node tools/check.mjs S を実行します。固定 Chromium が必要です。実機は対象外です。W の製品シェル統合は別工程です。
