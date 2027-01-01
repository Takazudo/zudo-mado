# MADO Web Preview の配備

#27 の初回は `https://zudo-mado.zudolab.dev` のみ。正式な2サイト、D/I、アカウント登録、作品の公開、メール、D1、R2、機器の検証は別作業です。

## main への接続

Verify の全レーン成功後にのみ、所有リポジトリの main push の初回実行で `web-preview` が `./.github/workflows/deploy-mado.yml` を呼びます。PR、develop、手動実行は配備しません。production は環境 `site-production` と同一の concurrency group で直列化し、実行直前の main が異なる場合は停止します。

[GitHub の再利用可能なワークフロー](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows#using-inputs-and-secrets-in-a-reusable-workflow) では環境シークレットにも呼び出し元の指定が必要です。`web-preview` は `CLOUDFLARE_API_TOKEN` だけを名前で渡します。`workflow_call` の `required: true` は指定の有無を検査します。値が空の場合は production の配備ステップで `deploy/guard.mjs` が書き込み前に停止します。

M が main 反映前に次を確認します。

- [Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages) で既存の専用 Worker `zudo-mado` の Settings → Domains & Routes を確認します。ゾーン `zudolab.dev` の Custom Domain `zudo-mado.zudolab.dev` だけを production に割り当て、workers.dev、版 URL、カスタムドメインの preview は無効のまま維持します。トラフィック分割がないことを確認し、現在の Worker 版と正常な Git SHA を控えます。
- CI は既存の割り当てを維持するため、`worker.domains` と経路を更新するトリガーを設定しません。`--no-provision` だけでは設定済みのトリガーの書き込みを防げません。割り当ての変更が必要な場合は管理担当が別途扱います。
- GitHub の Settings → Environments → `site-production` で配備元を main に限定します。`CLOUDFLARE_ACCOUNT_ID` は Environment variables に対象の Account ID を小文字の16進数32文字で登録します。Zone ID、引用符、空白、改行は含めません。同名のシークレットは使用しません。
- `CLOUDFLARE_API_TOKEN` は Environment secrets に登録し、[既存 Worker の更新に必要な Editor 権限](https://developers.cloudflare.com/workers/authorization/workers/) を `zudo-mado` に限定します。CI にゾーンや DNS の書き込み権限は不要です。値はログや PR に記載しません。
- 通常の main 更新で cf deploy が版を発行します。dry-run では実アカウントの権限、配信先、証明書を確認できません。アップロード後に失敗した場合も新しい版が有効なことがあるため、実際の配備履歴と公開内容を照合します。

## アカウント設定の事前確認と初回配備の復旧

M はマージ前に管理画面で対象アカウントとの一致を確認します。GitHub CLI で設定済みの変数の形式だけを検査する場合は、リポジトリのルートで次を実行できます。値を表示せず、本番と同じ判定を使います。シークレットの取得や Cloudflare への接続は行いません。

```sh
gh api repos/Takazudo/zudo-mado/environments/site-production/variables/CLOUDFLARE_ACCOUNT_ID | node deploy/account.mjs
```

1. production がアカウント ID の検査で停止したら run と main SHA を記録します。この時点では本番への書き込みは始まっていません。未設定なら登録先を、形式不正なら変数の内容を確認します。
2. 設定の修正だけでは配備は始まりません。次の実質的な修正を通常の PR で develop に統合し、レビュー済みの develop → main PR で反映します。空コミット、旧 run や個別ジョブの再実行、手動配備は使いません。
3. 新しい main push の初回実行で Verify、package、production の成功を確認し、下記の実サイト確認へ進みます。

## 資格情報なしでの検証

新しい作業ディレクトリを使い、ルート README の固定 Node 26.15.0、Corepack 0.37.0、pnpm 11.29.1 を準備します。

```sh
corepack pnpm install --frozen-lockfile
bash tools/bootstrap.sh
source tools/sdk-env.sh
node tools/check.mjs L
npm install --prefix .build/cli --no-save --ignore-scripts --no-audit --no-fund cf@1.1.0
node deploy/package.mjs .build/cli/node_modules/.bin/cf
```

L は分離した配信テストと CLI の dry-run を実行します。最終行は W の `node apps/site/build.mjs` を実行し、同時生成した `.build/site-inventory.json`、実ファイル、フォント等の表示、シェルの SW 版、SDK デモと WASM の読み込みを確認します。既存の出力があれば停止します。ハッシュ付きの JS・CSS・フォントだけを長期保存します。通常のファイルは Static Assets 優先で配信し、未一致の GET と HEAD は共通ルートの画面だけを index.html へ解決します。

配備対象は `.build/mado-release/.cloudflare/output` のみです。Build Output v1 に公開ファイルと ASSETS だけを参照するルート処理を格納し、cf で検査します。production は同じ run の artifact ID と SHA-256 を照合し、この出力を再ビルドせずに使用します。

## 反映の確認と戻し方

M が HTTPS で `/version.json` の commit と inventory を配備ジョブの記録に照合し、`/` と `/studio` の直接表示、SDK デモ、WASM、モジュールの MIME、SW の更新を確認します。`/api`、`/__fixture/`、未知のファイルは 404 です。失敗時はジョブと版を記録します。反映済みなら直前の正常なソースへ戻す変更をレビューし、通常の main 更新と同じ確認を行います。古い run の再実行、強制上書き、データの削除は行いません。
