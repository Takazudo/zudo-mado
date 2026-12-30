# Round 001 · first protected pair input and board boundary

[H](https://github.com/Takazudo/zudo-mado/issues/5) · [generator scope](https://github.com/Takazudo/zudo-pcb-gen/issues/56)

First consumer. No prior adopted pin. See baseline.json for both source revisions, versions and byte checks. Reproduce on Linux x64 from the MADO root with F's Node and frozen root install.

```sh
node tools/check.mjs H
node hardware/tool/pack.mjs
```

The second command retains a **fresh** directory under .build. Enter its packs/consumer/stack for manual inspection. First command runs the same pack, controls and cleanup. Bootstrap uses the independent runtime lock (Node binary under its distribution terms, npm Artistic-2.0). Network is needed for exact Git and registry inputs. No publication. Upstream source, toolchain binaries, third-party libraries and generated assets stay local. Preserve their notices. Only original mutations are supplied here.

1. Fetch the baseline commit, detach, verify HEAD. Run `npm ci --ignore-scripts`, then `node tools/pack-project.mjs ../packs`. Check all three private archives. Install locally via the two relative offline locks, running `node_modules/.bin/create-zudo-pcb-gen stack --packages <absolute packs directory> --two-board` from packs/consumer. These paths never refer to a host checkout.
2. In stack run `npm run validate`, `npm run validate -- --strict`, `npm run build`. Expected and observed exit 0 for all three. Both synthetic designs 46 × 36 × 1.6 mm, OUT shared on schematic and local F.Cu and B.Cu joined by two vias per board. Models missing, native checks not run. Verify manifest, assets and view hashes. Independent oracle follows exact track endpoints, vias and pad centres for this fixture only.
3. Replay packed.test.mjs edits individually on the original stack. Cross the two assembly destinations, remove the return pair, or remove front via up. Expected and observed strict exit 2 (crossed, missing, disconnected respectively). The incomplete builds still succeed. The independent fixture assertion rejects all three.
4. In circuits/divider.json append one symbol `{"id":"device","kind":"adc","pins":[{"id":"sig","number":"1","type":"passive"},{"id":"gnd","number":"2","type":"passive"}]}`. Repeat separately with connector or diode. These are schema probes only. All exit 1, circuit.unsupported at $.symbols[2].kind. Input role, noConnect and drill also fail individually. An actual resistor pin at a boundary gives Invalid boundary testpoint. 33 components fail circuit.shape. Schema permits only pins 1 and 2, independently of the 2–64 terminals per projected net. Project 2 unresolved is one known terminal on a logical block with no board or port. It cannot encode intentional NC.

## Physical projection stays open

Need ADC, protection, connector and controller kinds, active roles, explicit NC, full pad identity through packages of 80 pins plus exposed ground, plated holes and matching contacts, per-layer pad stack and side transforms, references to real library members, multiple returns and scalable projections. The supported front-only rectangular layout and orthogonal routes do not establish these. No substitute IC, layout or viewer. No electrical, ERC, DRC, bench or manufacturing acceptance.

For the next round keep this input and hashes. Pin the independently reviewed upstream **merge** after main CI, rebuild all three packages and both offline locks, replay and record any changed diagnostics and hashes separately. B compares actual board readbacks. RB checks H and B when present. Only after MADO merge and main CI can both trackers record adoption and the new pin become the next baseline.

[Initial CI](https://github.com/Takazudo/zudo-mado/actions/runs/52645071394) caught an initializer digest mismatch. A new checkout and pack under umask 0022 reproduced 10dfe475755341dff96bf4465b153dbc815cbce855f45e3c8868a43ad220a8ba. File modes are part of npm archives. Use 0077 from checkout through pack, restore the caller mask and retain the original archive hashes and integrity locks.

## Channel and viewer evidence

[channel.json](channel.json) SHA-256 `988329fe63e8a28e0b1cb4cf0c7106ca78ed9b1588da8aac5f0c876854e5bc78` records the reduced first input from [I/O v1](../../../contracts/README.md). Each separate symbol probe using the actual U2 (80 pins), P1 (8 contacts) or DA (2 terminals) also exits 1 at the kind check. No physical channel was emitted. The independent intent checks reject interchanged U2.28/73, lost X1.2 and disconnected RA.2. Upstream [#70](https://github.com/Takazudo/zudo-pcb-gen/pull/70) at f24430548884434978e85b50d6fef2f465ab61be adds a limits test only. Keep the specified baseline.

Run `node hardware/tool/stock-viewer.mjs` separately with F's Chromium installed. It writes synthetic diagnostics under test-results/H and exits 1 on the stock 44 px check. Chromium 161.0.8219.4, ja, reduced motion, 360×800, 767/768/820/821×900 and 1440×960, touch through 820. The CLI page is dark. The viewer's public mount supplies light mode. Each used the same generated connected and open OUT cases (24 total). The menu returned focus after Escape. Search found no matches for the absent probe. The light mount recovered from invalid data. Front R1 pad 2 selected the matching schematic contact and jumped to core OUT. B.Cu toggled, the PCB label measured 46 × 36 mm and the copper readout changed from one connected group to two disconnected groups.

Computed root contrast was 16.41 dark and 15.89 light. Horizontal document overflow was zero. The grid changed from one to three columns between 820 and 821 px. **FAIL** on [coarse targets (upstream #71)](https://github.com/Takazudo/zudo-pcb-gen/issues/71), including the 32 px navigation minimum. This diagnostic is separate from the packed consumer gate. Matched MADO production routes, unsupported state, action clipping, complete style comparison and independent visual review remain **NOT RUN** until actual projection exists.


## RB correction on the same generator pin

At consumer 82e4c2caaa06ac3e750f367fd48d27e6ac54b23d an exchange of the upper and lower chip pad 2 IDs passed the suffix check. Replay with `node tools/check.mjs H`. The independent checker now matches each board, part, reference, symbol, footprint, pin number, complete pad ID and reverse mapping against the divider recipe. The test mutates a copy of the fresh view on each board and expects a pad identity failure. A separate substitution of the R1 footprint must fail too. These are post-build mutations. The CLI controls above remain unchanged.

The same H run independently checks the exported table and header. Synthetic mutations combine the two VBUS rails, cross either orientation of the DATA pair, cross the resistor inputs, exchange the D11/D13 control labels or macro values, or select an inconsistent PLL2 input range. Each must fail its own assignment check. This correction changes no generator package or physical pin assignment. The viewer results above remain the original observations.

## Second RB correction · complete I/O comparison

RB verified the first three corrections at 601e84d98e117cf985558c7e305d80b4abb8c726. At that revision the independent audit still accepted swapped ADC_SCLK / ADC_CONVST firmware names, incorrect clock direction and net mapping, PD CC1 tied to ground with its open-terminal list recomputed, and exchanged JLED contacts 1 and 2. These were malformed synthetic fixtures. The current pin allocations remain unchanged.

Run `node --test hardware/tool/io.test.mjs` for the contract checks or `node tools/check.mjs H` for the packed consumer too. [assignments.py](../../assignments.py) defines the expected wiring by interface and package, independently of the JS author and its exports. The same audit checks all 535 contact records, 104 macro definitions, eight channel/request/DREQ triples, 16 lane records and clock fields. Revisit the pinned [references](../../../contracts/sources.json) and review changes to this independent table explicitly when intent changes. Never regenerate it from the outputs.

The file tests change both the ADC firmware labels and the companion macros together, and update the PD open-terminal list to match the wrong net. The independent audit must reject each at its physical contact. [mutations.py](../../mutations.py) also changes all 14 fields of each contact one at a time, tries every distinguishable pair of numbers within each connector or switch, removes and changes each macro and alters every DMA tuple element, lane field and clock entry. Observed 7,490 field changes, 637 connector swaps, 104 macro value changes and 24 DMA changes rejected. The earlier negative controls stay in the same suite. No change to the ZPG pin, no viewer rerun and no electrical sign-off.
