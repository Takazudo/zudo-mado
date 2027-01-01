# Zudo Mado 回路資料

配信先は https://zudo-mado-doc.zudolab.dev/ を想定しています。静的出力はリポジトリ直下から見て **manuals/doc/dist/** です。配信操作は含みません。

## 再現手順

初期化のみ Node 24.19.0 で `pnpm dlx create-zudo-circuit-doc@0.2.4 manuals --title "Zudo Mado" --name zudo-mado-doc --agent codex --no-git --no-install --yes` 相当を使用。旧テンプレートの 0.5.0 は Node 26 を拒否するため、ランタイムを 0.7.1 とし、その peer にホストを合わせました。再初期化は不要です。

Node 26.15.0、Corepack 0.37.0、pnpm 11.29.1、Python 3.10 以上でルート README の依存と Chromium を準備し、ルートで `node tools/check.mjs D` を実行します。単体の作業は manuals で次の順です。

```sh
pnpm install --frozen-lockfile
pnpm circuit:doctor
pnpm circuit:check
# circuit/WORKFLOW.md に従って入力を更新
pnpm circuit:generate
pnpm check
pnpm build
pnpm check:site
```

## J への引き継ぎ

- J の入力は manuals/inputs/、記事は manuals/doc/src/content/docs/mado/index.mdx 以下、公開先は /docs/mado/ 以下です。初回統合時に設計メニューへ categoryMatch が mado の項目を追加するため D に依頼してください。
- /docs/hardware/ は ModelStage の入口です。/layout/stage.json と4個の WRL はこのサイト用に作成した配置説明です。実在部品の CAD、実寸、証明には使えません。実データ導入時は作成元、改版、再配布権と照合記録を添えて公開リストの更新を D に依頼してください。
- 部品の正本は .claude/skills/component-*/、対象の選択は circuit/publication/selection.json、許諾済みの静的ファイルは assets.json に記録します。初版は部品・出典・配置・規則とも0件で、CAD と作業用資料の自動公開は無効です。発注情報と根拠の契約は [.claude の仕様](.claude/skills/component-spec-audit/references/contract.md) に従います。未確認は未確認のまま残してください。
- D の生成物は circuit/generated/preflight.json と doc/src/content/docs/components/ 以下です。これらを直接編集せず、入力のレビュー後に再生成します。公開 URL は /docs/components/、catalog/、records/、integration/。生データを doc/public/ にコピーしません。

## 表示比較

初期化時の Graphite スタイルを基準にします。専用の styleguide ルートは生成されません。同じ日本語記事・設定・依存を持つ使い捨てコピーで doc/src/styles/global.css だけ初期化直後のものに戻し、pnpm build で出力した doc/dist をローカル HTTP で配信します。ルートで `MANUALS_REFERENCE=http://127.0.0.1:4423 node tools/check.mjs D` を実行すると通常の検査に加えて基準側の色・書体・見出しサイズを照合し、test-results/manuals/ に対の画像と DOM の寸法を残します。360×800、767×900、768×900、1440×960 の各サイズで明色タッチと暗色キーボードを確認します。動きを抑制し、非対応と再試行は 360px で検査します。
