# Zudo Mado

LED modular instrument, software and community project. Initial development is tracked in [MADO-261230](https://github.com/Takazudo/zudo-mado/issues/1).

## Branches and Web Preview

Start new work from updated `develop` and open topic PRs into `develop`. Release with a reviewed `develop` → `main` PR. Agree each existing main PR migration with M and preserve history without force pushes. Verify compares PRs with the target SHA and pushes with the previous tip. For a first push with an all-zero previous tip, plan selects the first parent or, for a root commit, origin/main. All lanes use that same comparison commit.

Web Preview requires successful W, S and L behavior checks plus `present`. Only a push to main in Takazudo/zudo-mado can call the [Web Preview workflow](ops/web-preview.md) after plan and every required Verify lane succeed. The caller passes only `CLOUDFLARE_API_TOKEN` by name. Only the publish step in `site-production` uses it. PR and develop checks do not publish. Confirm the integrated W/S artifact before release. Track Web Preview independently of `site-partial` and full 100-program acceptance.

## Develop against ZM1

40HP, 64×32 RGB, 16 DC inputs, TRS A MIDI IN/OUT, OUT L/R, two endless push encoders and USB-PD. The bootstrap is a shared interface and validation kit. Firmware, product pages, registration and factory content arrive through their owner PRs.

Use Linux x86-64 with Git, curl, tar, Python 3.10+, GNU Make, g++ supporting C++17 and Node **26.15.0** from .node-version. Install Corepack into the user-managed Node prefix. The integrity-pinned packageManager selects **pnpm 11.29.1**. Behind a managed proxy use Node's NODE_USE_ENV_PROXY=1 and NODE_USE_SYSTEM_CA=1 for Corepack. Playwright's downloader already handles the environment proxy.

```sh
npm install -g corepack@0.37.0
corepack enable
corepack pnpm install --frozen-lockfile
corepack pnpm exec playwright install chromium --only-shell
node tools/check.mjs F
node tools/check.mjs present
```

A bare Linux worker may need Playwright's --with-deps. Native, WASM and ARM work also runs the following from the root. SDK downloads are pinned in tools/bootstrap.sh, verified by archive hash or commit and installed under .build/sdk. Source the environment in every fresh shell.

```sh
bash tools/bootstrap.sh
source tools/sdk-env.sh
em++ -std=c++17 tests/contracts/layout.cpp -o .build/layout.cjs
node .build/layout.cjs
arm-none-eabi-g++ -std=c++17 -mcpu=cortex-m7 -mthumb -ffreestanding -c tests/contracts/layout.cpp -o .build/layout.o
```

Only packages/contract is an independent root workspace package. All other web, service, SDK and program directories reuse the root dependencies without extra package.json or lockfiles. Exclude manuals/ and hardware/ completely and use their owner's bootstrap there. For an addition request a reviewed F-only dependency PR including licenses, then refresh develop. [License inventory](contracts/licenses.md).

## Checks and owners

Use `node tools/check.mjs KEY` with [the manifest](tools/suites.json). Each first directory contains check.mjs. Missing checks fail. PRs targeting main or develop and pushes to either branch run present against all assembled paths and the base diff, including deletions. The matrix adds native-wasm for K and arm for O/E, using each real owner check for build and verification. Tests must run builds from clean inputs. Failed job logs remain in Actions.

`node tools/check.mjs all` requires **all 26 writers** even during bootstrap. It will fail until they exist. `node tools/check.mjs site-partial` requires the I/D/L software scope including all packs and excludes only H, B, O, E and J. It is a partial gate only. Neither gate certifies hardware or triggers publication.

### H I/O contract only

Run `node tools/check.mjs H-contract` from the root to verify the isolated I/O snapshot. This partial check requires six I/O cases from hardware/tool/io.test.mjs and twelve transport cases from tests/contracts/transport.test.mjs, each by name and origin. It provides no evidence of generator, viewer, board or physical validation. Both `H` and `all` still require hardware/check.mjs, implementation and tests outside the snapshot, and execution of all H test files. The 26 writer keys and site-partial scope stay unchanged.

Land the F gate first. Introduce the eleven pinned H files together in a separate clean addition. The planner and runner check the base, HEAD, index and worktree against the paths and blob IDs in tools/verify-suite.mjs, with Git mode 100644. Pass the comparison commit as the second argument to matrix, present or H-contract, as in `node tools/check.mjs present "$BASE"`. Local runs default to the first parent for H. A later change can keep the exact snapshot while other owners run their own checks. Removing the full H entry cannot downgrade H to a partial check. Changes to the pins or expected case list require separate review by F.

### Owner check interface

From the first owned directory, check.mjs imports every owned *.test.mjs. Each such module must register at least one passing node:test test and contain a direct assertion such as assert.equal or t.assert.ok. Use these files to exercise the actual source, including failure cases. Wrap external runners in a test, check their result and preserve the child output. Skipped, cancelled, todo, missing or unexecuted tests fail. A script that merely exits zero provides no evidence. The planner checks structure and ownership. The runner checks test events and build artifacts. Reviewers still verify that assertions cover the intended behavior.

Include implementation files outside test directories, using the [owner-specific types](tools/verify-suite.mjs). For each P pack include all ten ordered graph.json and manifest.json pairs. For K, O, E include C or C++ sources. Build into the fresh absolute process.env.MADO_BUILD_DIR supplied by the runner. K must produce native (Linux x86-64 executable) and core.wasm (valid module with an exported function), O and E each firmware.elf (ARM executable). Run the actual parity and firmware software tests before returning. The runner removes its temporary directory afterward. Copy any diagnostic reports into test-results before exit. Request changes to the shared interface from F before depending on them.

## Integration points

- [ZM1 graph, payload and lifecycle](contracts/ZM1.md), [SPI and CDC](contracts/transport.md), [API and SPA](contracts/api.md). Import the browser-compatible packages/contract/index.mjs by relative path. K owns actual DSP and SDK. P01…P10 supply programs/pNN/DDD/manifest.json. Apps supply apps/ID/app.json. Each has id equal to its directory. tools/discover.mjs sorts by ASCII ID and rejects duplicates.
- W mounts / and /account. G mounts /programs, /programs/:id and /publish. S mounts /studio and U /device. A and G inject /api/v1 handlers. Use corepack pnpm local for an empty Miniflare worker on 127.0.0.1:8787 with DB and PROGRAMS. Unknown routes fail 404 and unbound features 503. Tests inject tools/local.mjs mailbox() separately.
- [UI contract and synthetic comparisons](design/README.md). W consumes design/tokens.css, owns production components and excludes /__fixture/. [Contributor rules](AGENTS.md).
