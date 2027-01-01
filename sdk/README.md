# ZM1 SDK 1.0.0

Use the [pinned setup](../README.md) and the [format contract](../contracts/ZM1.md). The same C++17 kernels run on Linux, standalone WASM and Cortex-M7. Only declarative records cross the gallery and device boundary. The module must come from your own build. Never pass an uploaded binary as the runtime module.

## Build the first patch

Run these commands from the repository root after the frozen install and bootstrap.

```sh
source tools/sdk-env.sh
node sdk/build.mjs
sdk="$PWD/sdk"
work=$(mktemp -d "$PWD/.build/lantern-XXXXXXXX")
(cd "$work" && bash "$sdk/quickstart.sh")
node sdk/cli.mjs inspect "$work/program.mado"
node tools/check.mjs K
```

The [example](example.mjs) creates an editable monitor and filtered noise transient with two independent codec channels. C excites the transient, D sets pitch in mV, I adjusts semitones, II push clears the offset. MIDI notes excite the same envelope and set green intensity. Only the explicit note path from C sends messages. The amber bar follows envelope and level. Every 24 running clock ticks advances the marker.

| CLI verb | Input and result |
|---|---|
| init DIR | Create graph.json, examples/trace.json and README.ja.md |
| set DIR level 0.6 | Validate and change the default by stable parameter ID |
| validate DIR | Check closed schema, scheduling, version and budget |
| build DIR | Write manifest.json, patch.json, program.mado and local parameters.hpp |
| inspect FILE | Verify immutable bytes, print identity, digest, metadata and budget |
| test DIR | Rebuild and compare native and WASM on the trace |
| dev DIR | Also write preview.png and a local report.json of fingerprints and limits |
| pack DIR | Also write preview.png and sha256.json listing the seven bundle members |

Only copy the inventoried files plus sha256.json into a gallery author bundle. Keep the C++ header, local report and tools separate. Only program.mado goes to the device program endpoint. Use --factory after the path exclusively in a trusted factory build. The CLI runs local trusted projects. Run upload validation in the service without file system or CLI access.

## Public entry points

Import [index.mjs](index.mjs) in the browser or a worker. parseSource(text) reads closed graph source before compile, checks duplicate keys and caps nesting. builder(meta).add(op, mode, inputs, value) appends a node and returns one reference per output. Pass references to later inputs. builder returns a graph property. Modes accept zero-based indexes or names. Pass the completed graph through compile. The [op matrix](operators.md) covers 001–100. A proposal for a new primitive needs a minimal example, cost and memory bounds, additive contract review and new parity vectors through K before use.

- compile(graph, options) emits a Uint8Array. inspect(bytes, options) verifies the complete package including digest and returns graph, file, usage and whole-file digest. Both check format and engine 1.0.0. Options include available capability bits, owner and factory. Keep factory false for all untrusted sources.
- validateUpload(bytes, graph, authenticatedOwner) enforces the user namespace and compares the entire recompiled byte stream. Services must verify provenance, license, access and authentication. Render all prose as escaped data.
- migrate(saved, prior, next, mapping) remaps preset values by stable ID between inspected versions. Explicit mapping keys name new parameters and values name old IDs. A mismatch fails before activation. Keep prior bytes and presets for rollback.
- createEngine(trustedModule, bytes, options) instantiates a private runtime and returns meta, usage, digest, input, output, step(), render(), front() and attach(slot, wav). Give attach an immutable PCM16 RIFF/WAV byte array or null to detach. Attachments are separate from program bytes. Load and attach off the callback. Missing assets use the declared generated fallback and signal ASSET.
- [Native integration](native/README.md) uses the CMake target zm1 and the generated parameter wrapper. Never link native extensions into community content.

## Input and parity

```js
import {build} from "./sdk/build.mjs";
import {parity} from "./sdk/harness.mjs";
import {example, trace} from "./sdk/example.mjs";

const dir = ".build/zm1";
build(dir);
const {audio, events, frames, probes, summary} =
  await parity(example(), {...trace, samples: 480000}, {dir});
console.log(summary);
```

A pack may build once per fresh directory and reuse that directory for its traces. Pass factory true only for the official graphs. Source is a graph or immutable bytes. Samples must be a positive multiple of 16 up to 480000. Times are ordered absolute sample offsets. The source starts with zero inputs. Changes hold until replaced. Each change has at and optional stereo pair and cv object with signed A–P mV. Events use at, type, channel, a, b, ordinal per the contract. Controls on slice boundaries accept route (thru, mix, engine), mix, midi, reset, panic, disconnect, skip (defer render), param and value. Reset restarts the internal epoch. Probe selects a node and returns its three scalar slots after each slice.

For native/WASM tests, `parity(graph, trace, { assets })` accepts an array of `{ at, slot, wav }` changes. Supply PCM16 WAV bytes or null for removal. Changes happen before step, at most one per 16-sample boundary, with up to 6144000 PCM bytes across the trace. The optional M7 emulator runner does not accept these fixtures. The mailbox layout stays unchanged.

Parity compares the metadata projection, budget, MIDI records, status, frame availability and every pixel exactly. Floating output must be finite, bounded to ±1, with absolute error ≤0.00002 + 0.00002 × |reference| for audio and probes. SHA-256 fingerprints for audio and pixels and a separate event digest support repeat comparisons. [Reference snapshot](../tests/parity/reference.json) contains the 19200-sample example. The pinned host checks the deterministic example audio hash. Comparisons between different targets use the floating-point tolerance. Each pack must also assert its own musical behavior, visual response, controls, reset, releases and audible differences.

The normal K check requires the M7 freestanding ELF and checks symbols. To replay the reference on a software Cortex-M7 as well, install optional local Python packages unicorn 2.1.4 and pyelftools 0.32 and set MADO_M7_TRACE=1 for K. They are test-only Python tools outside the Node workspace. The emulator uses a flat memory map without real peripherals. Device latency, hardware and physical MIDI are separate bench checks.

## Callback ABI

All offsets below are bytes, little-endian. Reuse the provided views. step returns zero for success, including recoverable ASSET, or an index into errors. Write the complete input for each call. A host can set skip on every slice and call render separately. Read the RGB565 front only when a complete frame is available. Use a single worker to drive the JS instance. Native DSP supports an independent presentation consumer.

| Input, 1136 bytes | Field |
|---|---|
| 0, 8, 520 | u64 first sample, i16[16][16] mV, f32[16][2] codec |
| 648, 1112 | up to 29 zm1_event records, u32 count |
| 1116 | u32 flags, reset 1, disconnect 2, panic 4, MIDI enable 8, disable 16, set route 32 + route index × 64, set parameter 256, defer frame 512 |
| 1120, 1124, 1128, 1132 | u32 probe, u32 parameter, f32 value, f32 mix |
| Output, 632 bytes | Field |
| 0, 128, 592 | f32[16][2] audio, 29 event slots, u32 sent count |
| 596, 600, 604 | u32 held output notes, cumulative dropped frames, generated actions this slice |
| 608, 612, 616 | u32 frame available, u32 error, three f32 probe values |

## Allocations and numerical conventions

- Plan at most 128 nodes, 512 cost units. Delay and record share a static 4194304-byte pool. Read before write. Unwritten positions yield zero. The remaining fixed engine reservation is 524288 bytes including spectra, 32 grids, history, command snapshots, voice and event state, and two 4096-byte pixel buffers. Compile-time bounds leave 16 KiB in that reservation for the outgoing FIFO and bookkeeping. Code, tables, stack, test mailbox, package bytes and external PCM are separate. WASM reserves 8 × 768000 bytes for optional attachments. Native adapters supply these read-only buffers. Each slot accepts up to 192000 source frames, 44100 or 48000 Hz, mono or stereo. Removal transitions to generated material over 240 samples.
- Resource validation runs before changing the live slot. Pending inputs and timers share 256 slots, external slice limit 29, generated actions 64, repeats 16 within 48000 samples. Exceeding a queue limit returns QUEUE and triggers panic. The MIDI FIFO holds 128 messages with 32 reserved release slots. A conservative byte scheduler rounds each serial transmission up to a whole sample. Duplicate keys release before reassignment. Stop, disconnect, reset and panic cancel pending work and flush sent notes, sustain and bend. Keep calling audio to drain releases. THRU and MIDI disabled are the default. Route changes ramp over 240 samples, faults immediately select THRU.
- An explicit rise or fall supplies its signed mV field `a` and edge for that channel at its timestamp. The next sample reads the ADC again, with hysteresis starting from that edge. Other channels retain their own observations. When a test trace omits `a` on a rise or fall, the harness fills it with that channel’s current CV. An explicit zero is preserved.
- Event outputs use +1 on attack, −1 on release, −2 for explicit reset, −3 for choke. Connect clock and reset through events.reset. Ordinary falling edges preserve division phase. Clock divide uses length and offset, euclid uses length and pulse count, internal uses Hz, multiply and ratchet use subdivisions and initial interval in samples. Sequence length is clamped to 1…64. schedule takes delay in samples and probability or repeat count. Voice slot indexes select a bounded pool. Slots persist through release, with velocity normalized to 0…1. MIDI note and CC construction takes integer key/controller and amount 0…127. Gate pitch is latched until release.
- Scalar math saturates to ±1000000 and invalid arithmetic yields zero. Curve exp and log use base two, trig uses cycles, slew uses seconds and clamp uses symmetric magnitude. Hold interval uses samples. Oscillator FM uses Hz. Pulse width and blend are normalized. Filters use cutoff in Hz and Q. Envelope attack and decay are seconds. Control RMS and peak track audio. Period returns samples, crossings counts a 4800-sample window. FFT uses a Hann window, 1024 samples, hop 512, bands starting at bins 1,4,8,16,32,64,128,256. Centroid returns Hz. Triggered scope connects to raster.plot Y with X as the vertical center.
- Record.loop captures between start and stop. Record.freeze captures until start, resumes on stop. Sample position is normalized, speed signed, slice selects one of 16 equal regions. An asset reader keeps the triggered region until retrigger. When the frame count changes it maps the cursor by fractional progress within that region. The generated source follows this same position during the crossfade. Grain uses a 1024-sample duration. Up to 16 simultaneous grain nodes. Fields use 32×16 cells, particles use one state per node. Connect field energy to the first raster grid, contour or blit input for a threshold mask. Coordinates are pixels, ellipse and triangle use radii or half-width and signed height. Layer mirror reflects the second input horizontally. Draw expansion is charged per operand up to 4096, then clipped to 2048 pixels per command.

## Scheduling and MIDI details

- Load the program off the callback. The load pass builds the execution and feedback lists and prepares the seeded Voronoi lookup. Other fields advance at most one cell per sample, including Life reseeding. Each generation commits every 1600 samples. Strikes arriving after a cell was visited update the pending generation. Drawing still reads only complete snapshots.
- FFT outputs sharing a source port use a single 1024-point Hann transform. Pack the even and odd samples as one 512-point complex FFT and reconstruct the requested real-input bins from conjugate pairs. Each hop spends 64 samples copying 16 window entries each, 288 samples executing eight butterflies each and 160 samples measuring up to four bins each. The generated butterfly table is read-only. Analysis latency is one hop. The first availability pulse at sample 1023 represents 512 zeros followed by samples 0…511. Sample 1535 publishes the complete window 0…1023. Subsequent results advance by 512. Flux compares against the prior published magnitudes.
- The 512 KiB reservation includes one 229376-byte arena. Each field takes 1792 floats from the low end and each distinct FFT source takes 3584 from the high end. The 16 and 32 cost charges ensure the allocations cannot overlap, even before sharing. The 4 MiB delay pool is separate. The 16-frame deadline at 48 kHz remains 333⅓ μs. With MADO_M7_TRACE=1 the tests install the Thumb block hook before initialization and count translated instructions, including predicated slots, with rendering deferred. A separate emulator run flushes the translation cache before counting individual instructions in the peak slice. Skipped predicates may lower the individual count. The regression ceiling of 160000 instructions uses a nominal 480 MHz, one instruction per cycle for comparison only. Instruction count cannot certify elapsed time, cache, peripheral or memory contention, or the worst case of every possible graph.
- Transport and sequence.arpeggio require MIDI input capability bit 2 even without a midi node. Only voice slots fed by midi that contribute to out, display or send can size the shared allocator. A connected slot N requests N+1 voices. A connected arpeggio requests its literal length limited to 1…16, or reserves 16 for a dynamic length. The largest live request wins. A voice decoded from an internally constructed message does not resize the external pool.
- Timers use one fixed pool of 256 entries shared with the input budget. Each schedule keeps a binary min-heap of byte indexes ordered by deadline and insertion order, with at most eight levels traversed per insertion or removal. Idle schedules check only the earliest deadline. At a shared timestamp panic aborts processing. Otherwise ordinal order is preserved except that a matching note-on waits for releases of its own key and channel. Stop clears internal work and releases notes while retaining clock phase and later accepted external events. Transport latches a beat when a running tick crosses 24 PPQN, even when another tick advances phase later at the same timestamp. Coalescing removes the pending CC and appends its replacement with the new timestamp. Probability passes consume one generated action each. The 65th action triggers QUEUE, releases held notes and restores THRU. A continuously high gate must fall before another rise.
