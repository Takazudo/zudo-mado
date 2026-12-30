# Tool and dependency inventory

[Linux x86-64 installed packages](licenses.tsv) lists declared licenses from the frozen root dependency graph. Regenerate with `node tools/licenses.mjs > contracts/licenses.tsv`. Review differences with the lock. Optional packages vary by platform. This is an inventory of development inputs, not a blanket redistribution grant.

|Input|Source license and handling|
|---|---|
|Node 26.15.0, Corepack 0.37.0, pnpm 11.29.1|MIT with bundled third-party notices. Local tooling|
|Playwright Chromium headless shell 161.0.8219.4|Chromium BSD and included third-party notices. Test download only|
|CMake 4.2.3|BSD-3-Clause and bundled notices|
|xPack Arm GNU 15.2.1-1.1|GCC GPL-3.0-or-later with GCC Runtime Library Exception for eligible libraries. Audit newlib and linked runtime notices with firmware maps|
|Emscripten 7.0.5|MIT, LLVM Apache-2.0 with LLVM exceptions and bundled licenses|
|Pico SDK 2.3.1|BSD-3-Clause. Inspect each selected driver and submodule separately before firmware distribution|
|libDaisy d74d16d43e4b3079725552ea9bbabc0114292ce7|MIT. Retain notices and review STM32 middleware and CMSIS licenses separately|
|Fontsource variable fonts, Rounded icon library|OFL-1.1 fonts and MIT package. Preserve upstream asset notices in any production bundle|

Keep deployment packages separate from tooling. No SDK archives, reference assets or external recordings are vendored. Production owners verify attribution, source obligations and redistribution for actual outputs.
