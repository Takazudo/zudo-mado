import { defineConfig } from "zfb/config";
import { zudoDoc } from "@takazudo/zudo-doc/config";

// The one config file for this project's doc site (@takazudo/zudo-doc). It
// must stay free of `node:*` imports and must not import `circuit.config.ts`
// (epic #1 Config contract, item 4): `zfb.config.ts` is evaluated through
// esbuild with `--platform=neutral`, a graph the circuit config never joins.
const site = zudoDoc({
  siteName: "Zudo Mado",
  logo: false,
  // Required by the v1 asset URLs (FOOTPRINT_ASSET_BASE / MODEL_ASSET_BASE
  // in the package are root-absolute) — this already is the default, kept
  // explicit so it is never accidentally changed.
  base: "/",
  // ADR-020: templates set the locale explicitly.
  defaultLocale: "ja",
  siteUrl: "https://zudo-mado-doc.zudolab.dev",
  siteDescription: "64×32 RGB LED モジュールの設計資料と操作ガイド",
  home: {
    introMarkdown:
      "[操作ガイド](/docs/guide/)   \n[立体プレビュー](/docs/hardware/)   \n[実機検証の状況](/docs/verification/)",
  },
  // Graphite is zudo-doc's default look; the allowlist keeps the other packs out of the build.
  themePack: "graphite",
  themePacks: ["graphite"],
  llmsTxt: true,
  cjkFriendly: true,
  dynamicPageTransition: true,
  docHistory: false,
  // The generated component catalog is regenerated from evidence, not
  // hand-edited, so it carries no useful edit history of its own.
  docHistoryExclude: ["components", "components/**"],
  assetViewer: true,
  strictContentBridge: true,
  docSources: [],
  defaultLocaleOnlyPrefixes: ["/docs/components/"],
  chromeBindingsModule: "./src/chrome-bindings.tsx",
  headerNav: [
    {
      label: "概要",
      path: "/docs/project",
      categoryMatch: "project",
      children: [
        {
          label: "プロジェクト",
          path: "/docs/project",
          categoryMatch: "project",
        },
        { label: "操作ガイド", path: "/docs/guide", categoryMatch: "guide" },
      ],
    },
    {
      label: "設計",
      path: "/docs/architecture",
      categoryMatch: "architecture",
      children: [
        {
          label: "構成",
          path: "/docs/architecture",
          categoryMatch: "architecture",
        },
        {
          label: "ハードウェア",
          path: "/docs/hardware",
          categoryMatch: "hardware",
        },
        {
          label: "選定調査",
          path: "/docs/research",
          categoryMatch: "research",
        },
        {
          label: "設計判断",
          path: "/docs/decisions",
          categoryMatch: "decisions",
        },
      ],
    },
    {
      label: "シミュレーター",
      path: "/docs/simulator",
      categoryMatch: "simulator",
    },
    { label: "SDK", path: "/docs/sdk", categoryMatch: "sdk" },
    {
      label: "検証",
      path: "/docs/verification",
      categoryMatch: "verification",
    },
    { label: "部品", path: "/docs/components", categoryMatch: "components" },
  ],
  headerRightItems: [
    { type: "component", component: "theme-toggle" },
    { type: "component", component: "search" },
  ],
  footer: {
    links: [],
    copyright: "Built with zudo-circuit-doc on zudo-doc.",
  },
});

// zfb's source-level `linkValidation` (which zudoDoc() switches on) only sees
// anchor ids written as a literal `id` on an intrinsic element, never the id a
// component such as the generated pages' `<EvidenceAnchor>` renders — so it
// warned "broken link: #fact-…" / "#src-…" for every in-page evidence link
// (#52, #68). The built-HTML scan in `pnpm check:site` (`check:links
// --strict-anchors --strict-broken`) sees rendered ids and checks every page,
// and `resolveMarkdownLinks` still warns on unresolvable `.md` links, so the
// source-level check adds nothing but noise here.
delete site.markdown?.features?.linkValidation;

export default defineConfig(site);
