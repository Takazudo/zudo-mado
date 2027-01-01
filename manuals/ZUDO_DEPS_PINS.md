# ZUDO_DEPS_PINS

Provenance for artifacts vendored or generated from first-party (Takazudo/zudolab) upstreams.
Updated by `/dev-bump-zudo-deps` on every sync — keep `pinned:` accurate.

## create-zudo-doc

- repo: zudolab/zudo-doc
- what: doc-site host scaffold, copied with the `doc/` host-glue lines (chrome bindings import,
  islands seed import, `@takazudo/zudo-circuit-doc/styles.css` import) layered on top — see
  `circuit/WORKFLOW.md` and this project's own `zfb.config.ts`/`chrome-bindings.tsx` for what was
  added beyond the scaffold
- files: `doc/pages/docs/[[...slug]].tsx`, `doc/pages/index.tsx`, `doc/tsconfig.json`,
  `doc/src/styles/global.css` (the Wind CSS import chain; the `:root` override slot is empty
  by design), `doc/scripts/check-links.js`
- source: `packages/create-zudo-doc/templates/base/{pages/docs/[[...slug]].tsx,pages/index.tsx,tsconfig.json,src/styles/global.css,scripts/check-links.js}`
  (the pinned `create-zudo-doc@15.0.1` output, generated from published bytes and re-derived by the zudo-circuit-doc monorepo's upstream-scaffold parity check)
- track: releases
- pinned: 0dc02bad4c448444e52fc83734627150ff2b2edf (create-zudo-doc@15.0.1 npm gitHead)
- updated: 2026-12-01
- sync: run `create-zudo-doc@15.0.1` into a scratch dir and diff its project output against the
  files listed above; `/dev-bump-zudo-deps` performs the upstream-scaffold parity check (#24) the
  same way
- notes: `doc/scripts/check-links.js` is byte-identical to upstream — it resolves paths from
  `process.cwd()`, so this project's root `check:site` script invokes doc's own `check:links`
  script with pnpm's `--dir doc` flag (cwd becomes `doc/`) rather than pointing `node` at the
  script's path from the project root, to keep the vendored file unmodified.
  `doc/pages/docs/[[...slug]].tsx` carries one added line beyond the upstream docHistory-patched
  stub (which now uses `createChromeLoader` and context-bound content): `import "../lib/_circuit-doc-islands";` (ADR-016). `doc/src/styles/global.css` has one
  added `@import "@takazudo/zudo-circuit-doc/styles.css";` line after the upstream
  `@takazudo/zudo-doc/features.css` import (ADR-015). Re-apply both after any re-copy.

## Mado runtime

- Initializer create-zudo-circuit-doc 0.2.4. The host glue above originates in its 15.0.1 scaffold.
- Runtime @takazudo/zudo-circuit-doc 0.7.1, zudo-model-stage 0.2.0, zudo-doc and history server 19.3.1, zfb / runtime / md-wasm 10.2.0.
- Node 26.15.0 and pnpm 11.29.1. See the independent pnpm-lock.yaml for package integrity and transitives.
