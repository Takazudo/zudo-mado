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
