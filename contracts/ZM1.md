# ZM1 1.0.0

This contract fixes the exchange between K, O, E, S, U and I. H and B confirm real pin, voltage and timing margins. Limits below are acceptance targets. Bench measurements require hardware.

## Clock and I/O

One active program. Epoch starts at sample zero after init. Render interleaved L,R finite binary32 normalized to ±1 at 48000 Hz in 16-frame slices [first,first+16). A host may concatenate slices. Convert at host boundaries. Each slice carries frame-major calibrated signed int16 millivolts A through P, clamped to int16. A/B always have ADC observation. Dedicated A/B stereo codec replaces any synthesized monitor feed when selected. Never add the ADC tap to the same codec feed. One volt per octave doubles frequency. Gate starts low, rises on ≥2000 mV and falls on ≤1000 mV. Retain both edges inside a block. Clock O and reset P are patch conventions. Timestamps count samples from the epoch even while the musical transport is stopped. Freeze or explicitly restart the epoch on device reset. Never infer elapsed samples from browser refresh.

See [zm1.h](../packages/contract/zm1.h). Wire fields little-endian without implicit padding. Event is u64 sample, u8 type, u8 channel, i16 a, i16 b, u16 ordinal. Sort by (sample,ordinal), reject decreasing or past times with TIME. Order ties by producer ordinal, reset and panic first, releases before new attacks on the same note. At most 256 events pending, 29 externally supplied per slice, 16 voices and 64 generated actions per slice. On overflow signal QUEUE, discard new work, silence generated audio, release outstanding notes and return THRU. No unbounded retries.

|Type|Channel and data|
|---|---|
|1 rise, 2 fall|0–15 A–P, a = mV|
|3 turn, 4 down, 5 up|0 I / 1 II, a = signed relative detents for turn, discrete debounced transitions for push|
|6 note on, 7 off, 8 CC, 16 poly pressure|0–15, a = note/controller, b = velocity/value, both 0–127. Normalize zero-velocity On to Off|
|9 bend, 10 pressure, 17 program|0–15, a = −8192…8191 for bend, otherwise 0–127|
|11 tick, 12 start, 13 continue, 14 stop, 15 panic|global, zero channel and data. MIDI 24 ticks/quarter. Start resets phase, Continue resumes|

Unused fields zero. No implicit MIDI echo or SysEx. TRS A serializes at 31250 baud, budget 3125 bytes/s, FIFO 128 messages. Coalesce unsent CC by channel/controller. Reserve 32 releases, then panic instead of dropping releases. Match original key on release, including transpose changes. Duplicate On releases earlier assignment first. Steal oldest then lowest slot. Stop, unload, panic and disconnect flush timers, notes, sustain and bend. Encoder I selects, push confirms, II adjusts, long press enters system menu outside program control.

Power-up and faults select physical analog THRU. Only local explicit opt-in selects MIX (dry × (1−mix) + engine × mix, 0…1) or ENGINE. Ramp changes over 240 samples linearly, mute during relay switching, engage bypass on reset. Panic immediately zeros the generated bus and clears state. No stored preference can override safe boot. Render independent 64×32 row-major RGB565 at sample multiples of 1600, origin top left, red in bits 15…11. Swap two 4096-byte buffers only on complete frames, drop late frames, never wait for display, I/O or allocation on the audio thread.

## One immutable device file

[Schema](graph.schema.json) is closed. [Example](example.json), [records](operators.json), [golden and negative bytes](vectors.json) and [catalog requirements](catalog.tsv) are public. Only a trusted factory build may claim 001…100. Gallery IDs use user/owner/slug with authenticated owner. Require provenance, attribution, redistribution rights and a license identifier. Bundle manifest.json (meta), graph.json (whole schema), README.ja.md, patch.json (editable patch source), preview.png, examples/trace.json, program.mado and a SHA-256 inventory together for authors. Only program.mado crosses the program endpoint. Assets remain external. Reject executable extensions, embedded scripts, URLs as input sources, unknown opcodes and undeclared fields. Treat prose as escaped data. Never evaluate uploads. Recompile and byte-compare before publish.

For new community IDs, the [gallery](api.md#community-identity-and-ownership) assigns the public owner segment before upload. It is exactly 32 ASCII characters, `p` followed by 31 lowercase hexadecimal digits. The segment in `meta.id` must match the assigned namespace, program ID and `Version.authorId`. The author credit in `meta.author` is independent of ownership. Never substitute a private account ID.

This issuance rule leaves the V1 schema and decoder unchanged. Existing packages such as `user/example/monitor` keep their original bytes and digest. Neither valid syntax nor an apparent namespace match assigns a legacy work to an account. Verify ownership, provenance, rights and collisions separately before any explicit migration. Never rewrite an old ID, redirect it to another author's work or override withdrawal. Factory IDs remain reserved.

|Byte offset|Field|
|---|---|
|0|ASCII MADO, u8 major 1, u8 minor 0|
|6|u16 node count 1…128|
|8|u32 metadata length N|
|12|N bytes canonical JSON meta, no BOM or padding|
|12+N|16 bytes per node in scheduled order|
|end−32|raw SHA-256 of all previous bytes|

Entire file ≤65536 bytes including digest. Transport and gallery digest is lowercase SHA-256 of the entire immutable file. The same bytes must reach browser, worker validator, virtual device and hardware. Use well-formed UTF-8, recursively sort JSON keys by UTF-16 code units, ECMAScript JSON shortest finite numbers, no extra whitespace, no duplicate keys or unpaired surrogates. Strings kept verbatim. Use stable release semver (three decimal parts 0…9999), min inclusive, before exclusive. Reject unknown format versions. Never auto-rewrite stored bytes. Explicit migration creates a new version and digest after validation. Map presets by stable parameter ID, reject invalid ranges or missing migrations. Retain old bank and old presets for rollback. Presets in meta use ordered values in parameter order. A saved override is canonical JSON {id,version,digest,values}.

Capability mask bits 0…7 are calibrated CV, stereo codec, MIDI in, MIDI out, asset reader, RGB display, encoders and FFT. Required bits must be declared and available. Slots index up to eight WAV basenames under /MADO/SAMPLES, read-only FAT32, PCM16 mono duplicated or stereo, 44100 or 48000 Hz resampled to 48000, validate bounds before asynchronous reads. Use generated impulse, sine or seeded noise fallback. Crossfade 240 samples on removal or starvation and report ASSET. No filesystem access from DSP.

## Operator records

u8 opcode (1-based), u8 mode (zero-based index into modes), f32 value (positive zero canonical, little endian), five pairs of u8 source node and source output, both zero-based. Unused pairs must be FF FF. Every port is connected. Exactly one stereo out and one display sink. No casts. Codes are a audio sample, c scalar control, e timed event, m typed MIDI, b bounded mono sample view, r RGB565, v drawing commands. Evaluate once in array order per sample, sharing outputs by index. Only delay or previous input 0 may read a later node. Read its prior ring sample first and commit the new value after all nodes. Minimum feedback latency 16 samples for audio or one sample for control. All other forward and self edges fail CYCLE. Drawing sinks consume latched events and controls on the 30 Hz boundary. No loops or arbitrary callbacks in the stream.

|Family|Port semantics in record order|
|---|---|
|cv, stereo, encoder, transport, midi|Select CV lane by value 0…15 → mV and edges. Stereo → L,R. Encoder mode → relative delta and push. Transport → beat events and phase. MIDI → typed messages|
|voice, midiOut, send|Select voice slot by value 0…15 → note, normalized velocity, gate edges. Construct outgoing message from trigger, key and amount with channel in value except for clock. Send only explicit m to opted-in output|
|param, const, math, curve, logic, hold, select, events|Parameter index or literal in value. Binary math and comparisons use left/right. Division by zero gives zero. Unary curve coefficient in value. Logic emits 0/1 and transition. Hold samples on event. Select interpolates two values by third. Events merge, choke or reset left with right|
|clock, sequence, noise|Trigger, rate/divisor and phase → pulse and phase. Event and control → selected step and pulse. Noise reset → signal and uniform scalar. Use xorshift32 seeded from meta, shifts 13,17,5 unsigned|
|osc, drum, env, signal|Frequency Hz, pulse width, phase cycles, audio FM Hz → waveform. Edge, pitch Hz and normalized velocity → percussion. Edge, attack and release seconds → envelope. Signal converts scalar to a|
|gain, combine, shape, filter, delay|Signal then gain. Binary audio add/multiply/subtract. Shaper uses drive and bias/depth. Filter takes Hz and Q. Delay scalar sets read offset clamped to 16…value frames|
|record, grain, asset, sample|Audio, start and stop → ring view with value frames. Grain takes view, normalized position, trigger and signed rate. Asset value indexes slot. Sample takes view, trigger, position, rate. Readers return audio and normalized cursor, select stereo channel via value 0 or 1|
|analyse, fft, dynamics|Analyse a pair → statistic and availability. FFT Hann 1024, hop 512, value 0…7 selects logarithmic band, returns feature and availability. Dynamics uses threshold and release seconds|
|midiValue, schedule, previous, control, lfo, position, state|Decode message → first data, second data and matching event (CC index in value). Schedule trigger with sample delay and amount, ≤16 repeats within 48000 samples. Previous is an explicit one-sample scalar delay. Control down-samples audio. LFO uses reset and rate Hz. Position reads buffer properties. State extracts a held event attribute.|
|field, particle, color, geometry, raster, layer, display|Trigger and two coordinates → energy and collision. Field ≤32×16, particle pool ≤128. Three normalized channels → color. Four coordinates and color → shape. Raster plots x,y,color. Layers compose two command lists, display clips to bounds. Silence and idle provide zero or no events|

### Static value by operator

[operators.json](operators.json) assigns a valueRole to each opcode. It applies to every mode unless valueModes lists only the modes using it. In the remaining modes the role is zero. These are validation rules for the existing 16-byte record, with no changes to opcodes, modes or wire layout.

|Operator|Role|Allowed value|
|---|---|---|
|cv|lane|A…P as 0…15|
|voice|voice|Voice 0…15|
|midiOut|channel|0…15 for note, cc, bend and pressure. Clock requires zero|
|midiValue|controller|Controller 0…127 for cc. All other modes require zero|
|param|parameter|Index into meta.parameters|
|asset|slot|Index into meta.slots|
|const|literal|Scalar constant|
|curve|coefficient|Unary curve coefficient|
|delay, record|frames|Ring capacity 16…192000|
|sample, grain|stereoChannel|0 left, 1 right|
|fft|band|Logarithmic band 0…7|
|stereo, encoder, transport, midi, send|zero|Reserved|
|math, logic, hold, select, events, clock, sequence, noise|zero|Reserved|
|osc, drum, env, signal, gain, combine, shape, filter, analyse, dynamics, out|zero|Reserved|
|field, particle, color, geometry, raster, layer, display|zero|Reserved|
|silence, idle, schedule, previous, control, lfo, position, state|zero|Reserved|

All indexes start at zero. Only literal and coefficient permit fractional values, within the schema bounds of −1000000…1000000. All other roles require integers. Reserved values must equal zero before conversion to binary32. Encode them as four zero bytes. Reject nonzero reserved values with PARAM both in source and in checksummed records. Binary negative zero remains noncanonical (CANONICAL).

### Resource limits

All control inputs are finite, default normalized 0…1 except signed pitch/rate, physical units and pixel coordinates. Static value is zero when unused. Cap sequences at 64 steps and 16 simultaneous grains. Cost units per node are FFT 32, field 16, particle/grain/drum 8, filter/osc 4, otherwise 1. Sum ≤512. Delay/record capacities 16…192000 frames, total float rings ≤4 MiB. Reserve ≤1 MiB further DSP state and ≤4096 drawing commands per frame. Preflight these before init. Init clears pools and seeds, reset clears state and replays the seed without retaining notes, stop cancels events, fades and releases resources before slot replacement. Catalog rows list required building blocks, not implementations. K owns the numerical kernels and native/WASM/ARM evidence.

Fail closed with FORMAT, VERSION, CAPABILITY, PARAM, SIZE, BUDGET, TRUNCATED, CANONICAL, DIGEST, OPCODE, PORT, CYCLE, OUTPUT, TIME, QUEUE or ASSET. Keep active bytes unchanged on rejection. See [transport](transport.md) and [API](api.md).

### Bounded rendering and compatibility checks

The host-supplied engine version follows the same three-component grammar as metadata, without leading zeros, signs, exponents or suffixes. Validate the host capability mask as an integer in [0,255] before bitwise operations. Display reserves its value field as zero. Both graph validation and packing accept only the closed source schema, including the top level, and enforce the final byte limit.

Preflight in scheduled order using a 32-bit sum per node. Geometry or raster costs one drawing command each. Layer costs one composition command plus **both** input costs, even for two references to the same node. Display costs one commit plus its source cost. Reject any sum above ZM1_DRAW_LIMIT (4096) with BUDGET before narrowing or allocating. Each accepted input costs at most 4096 so even a rejected addition is at most 8193. No recursive graph expansion during validation. A single primitive doubled by 11 layers costs 4095, then 4096 with display. A twelfth doubling exceeds the limit.

Only walk the display root once per frame. Count every traversal, including mirrored, blended, repeated and nested operands. No extra per-event redraws or implicit replication for particles or history. Each visited command may touch each of the 2048 clipped output pixels at most once. Use bounded analytic coverage for geometry and clip before iteration. The hard upper bound is 8,388,608 pixel visits per frame, independent of input coordinates. Maintain the same command counter during rendering, discard incomplete frames on exhaustion, report BUDGET and preserve the previous front buffer. Unused visual nodes never draw. Timing still requires separate target profiling.
