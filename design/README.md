# Comparing the community UI

Reference revision 32777a7549ee61333a80266d21dcbc0077e1e476. Reviewed the README integration contract, src/styles/ui-tokens.css, scopes.css, public.css, fonts.css, ui/index.ts, Button, Tree, Notice, Dialog, Icons, Motion and tests/consumers. Keep the reference checkout disposable. In that checkout run mise install, then the following in order.

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm --dir tests/consumers install --frozen-lockfile
mise exec -- pnpm build
python3 -m http.server 4398 --bind 127.0.0.1 --directory dist
```

Return to the MADO root for `node design/check.mjs --compare`. Use the reference's own Node 26.15.0 and pnpm 12.29.0 via mise only there. Run local MADO screens alone with `corepack pnpm fixture` at http://127.0.0.1:4399/__fixture/. The Vite build lives under .build/fixture only. No public route adapter accepts it. Never include design or .build in a production asset root.

|Reference|MADO role and measured comparison|
|---|---|
|/tokens/ and /examples/|System paper #f6f5f2 / #262524, ink #43413e / #d1cfca, panel #f1f0ed / #232221. Use tokens.css on the .mado root and data-theme before first paint with mado-theme storage. Local theme overrides stay within their subtree|
|/components/density/ and density Nested preview|Compact filter actions 28px, row 32px, nested standard save action 36px, row 40px. UI 14px at 100% root. Notes 17px/1.8 independent. 44px floor for coarse input. Noto Sans and Noto Sans JP variable text, Futura where installed then Jost for display|
|/components/ and Button, Icons|Independent 4px corners, semantic primary and secondary, text beside decorative Rounded icons. The clear action is secondary. Compare its dimensions to compact sample and its border to Dialog|
|Notice States and Dialog Fixed previews|Square warning and announced failure. Native modal uses inherited standard scope and returns focus after Escape. A shorter single-field form replaces the reference confirmation. Field edge and focus are separately measured|
|Tree and Motion|No disclosure on this flat list. W uses separate link and end toggle only on branches. Reduced motion advances one frame per press|

Fixture cards display generated LED studies unaltered by theme. They are neither submitted programs nor product screenshots. Anonymous save fails visibly and preserves input for a member retry. Storage here is transient except theme. W owns reusable components. No reference host, reset, remote fonts or catalog imports.

The comparison uses Japanese Chromium with LCD subpixel rendering and font hinting disabled for consistency across Linux hosts, 360×800, 767×900, 768×900 and 1440×960 at DPR 1, light and dark, mouse and touch. Inspect test-results/fixture pairs (cards versus nested, error versus modal and notice) and host pages. The nested preview provides the unscaled reference when the catalog is inside a frame. Shared computed colors, fonts, line heights, corners, minimum controls, focus and field border must match. Document width, wrapping, contrast, keyboard, touch, reduced motion, empty, busy, unsupported and recovery are checked separately. Only MADO synthetic images are versioned. baseline.json freezes computed values and stage positions for all 16 combinations. Mouse captures compare full cards and viewport modal against PNGs with a 24-channel tolerance and <1.2% differing pixels for platform antialiasing. To propose replacement after review use `node design/check.mjs --compare --record` locally, inspect every diff and request independent review. CI never records.
