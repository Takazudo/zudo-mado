# Seed3 engine software checkpoint

This is a cross-build and isolated fixture for [E](https://github.com/Takazudo/zudo-mado/issues/12). It has no approved hardware, device installation, trusted release key, production identity or production persistence. Keep the physical relay in THRU during bring-up. No file on a drive is ever a program.

## Reproduce from the repository root

Use the [root frozen install](../../README.md) and pinned Linux toolchain. The tests build C++17 host code and two fresh Cortex-M7 executables and preserve the linker maps in `test-results/engine/seed-{16,32}.map`. The owner runner removes the temporary ELF and SDK copy.

```sh
bash tools/bootstrap.sh
source tools/sdk-env.sh
node tools/check.mjs E
node tools/check.mjs present
node tools/check.mjs all
```

The last command also requires every other writer. This owner supplies no substitute for missing suites. The CI arm lane runs the same E check. [prepare.py](prepare.py) requires libDaisy d74d16d43e4b3079725552ea9bbabc0114292ce7 and modifies only an isolated copy. See [H's candidate](../../hardware/contracts/README.md) and [F's transport](../../contracts/transport.md).

## What runs where

- K is the single DSP. Nominal 48 kHz, two codec channels, SAI1 24-bit, DWT profiling at 16 or 32 frames. The 32-frame callback runs two 16-frame steps. Boot checks the Seed3 ID and libDaisy configuration. H's PLL2 P=2 and input range 3 changes are applied together. The K arena is explicitly cleared after SDRAM init. This image assumes the QSPI application linker layout and a compatible loader that initializes clocks and memory.
- The SPI1 slave uses D7…D10, DMA2 streams 2/3, 8-bit words, mode 0, MSB first and hard NSS. The RP candidate uses 27 MHz and 16-bit words. Four-entry queues separate DMA from codec callbacks. A foreground mailbox handles HELLO and stopped CONTROL with POLL while waiting. Identical repeated requests and the last POLL leave the expected sequence unchanged. A single duplicate SENSOR advances codec time and pending work once, holding the latest DC observation without re-enqueuing events. Two consecutive slices without a fresh SENSOR, including a duplicate and a missing packet in either order, discard pending events and require a new HELLO epoch in THRU. Missing and duplicate statistics remain separate. The foreground also renders K snapshots and publishes one complete RGB565 frame at a time for eight consecutive result tiles. The callback never waits for a frame, USB, a filesystem or program validation.
- Sensor `first` is interpreted as the target codec slice two blocks ahead. A scan carries all 16 signed mV observations per sample. The engine preserves intra-slice timestamps, observes skew over 128 slices, aligns at boundaries and returns the codec count. Skew beyond a slice, two missed blocks, CRC, sequence or event errors force THRU. RP must estimate its clock against the returned counter. Codec A/B is the only MIX dry feed. The ADC tap never enters that sum.
- The software gesture for local testing holds encoder I while pressing II to confirm the selected THRU/MIX/ENGINE route. MIX uses 50 percent. Reverse order explicitly enables MIDI send on an active route. Flags alone cannot enable audio. The generated marker has only a raw MIDI echo. E admits its MIDI traffic in sample and ordinal order from the consent event onward because K enables MIDI per block. STOP and panic remain unconditional. Programs using MIDI for both synthesis and routing will need a K output gate before they can join this catalog. K tracks notes, gates and releases. The relay command defaults low, starts with a muted slice and ramps over 240 samples. Panic and faults cut output immediately. RP must flush its UART on a transport failure. These gestures and timing need a joint controller test.
- The rear host uses the embedded full-speed PHY of OTG HS on D29/D30 and one MSC class. D11 requests external current-limited power, D12 low or missing D14 sense latches it off until reset. USB interrupt priority is below audio. USB uses CPU transfers with SDK DMA cache operations disabled. FatFs and disk writes and formatting are disabled. The foreground accepts only 512-byte sectors and FAT32, opens only declared names under `/MADO/SAMPLES/` and reads up to 4096 PCM bytes per service call. The SDK may block the foreground during a read. E suspends new MSC work during a trial. Hardware cutoff, detach timing and callback deadlines during that interval are unverified.
- Slot zero of the marker program is `marker.wav`. Up to eight slots, names conform to F's basename grammar. PCM16 LE mono/stereo at 44100 or 48000 Hz, 16-byte PCM format chunk, 64 chunks maximum, 1 MiB file and 192000 source frames maximum. Each slot reserves two full windows in SDRAM to support random access. The reader publishes only complete PCM. A slow initial fill keeps the generated fallback. Removal retires the previous bank after a 240-sample K crossfade. K duplicates mono and interpolates at the source/codec rate ratio. Missing assets report ASSET. No streaming of longer files, directory crawl, upload or autoexecution.
- The firmware boots the SDK-built marker resident. The transfer emulator also uses F's monitor as the prior good program. BEGIN requires explicit replacement, a user slot and the exact catalog identity on synthetic board `testboard`. VERIFY rereads the bounded volatile bank and compares all bytes to the SDK-inspected image. No arbitrary manifest parser or external code loader is enabled. ACTIVATE runs one muted trial slice. Missing sample fallback is allowed. After the health slice, E parks the prior resident in K muted and keeps the verified candidate staged. A joint marker reloads the candidate. Without it, the trial expires at five seconds, using the millisecond clock and an independent 15000-slice interrupt counter. Disconnect does not restart either clock. Expiry only changes the phase and never reloads K from an interrupt. In rollback, RESTORE requires the prior board, slot (initial synthetic slot 0) and SDK digest. It rechecks the immutable bytes against the generated CRC and runs the K loader, increments generation on success, then requires a fresh HELLO for playback in THRU. A damaged resident enters recovery. Factory provisioning is outside this catalog. The host harness supplies the marker callback. The firmware has no agreed durable RP marker adapter, so it cannot promote a received trial on its own.
- [Pair tests](../../tests/engine/pair.test.mjs) use ephemeral Ed25519 keys, synthetic byte ranges, an in-memory journal and F transitions. This is a host recovery model only. Firmware rejects PAIR with SIGNATURE. Production key provisioning, a persistent A/B backend, power-fail recovery, authenticated paired boot and end-to-end O interoperation remain open. The test model never writes or executes a firmware image.

## SPI restart tests

A failed SPI initialization, DMA start or error completion drops the relay command immediately. The foreground discards both queues and the stopped mailbox, disconnects the transaction and allows three reinitializations, one per service call. A successful DMA completion resets the retry budget. A new HELLO epoch is required. Persistent faults hold THRU until reset. The isolated libDaisy build returns initialization errors to this policy. A blocked foreground can delay the retry.

The synthetic bus exercises both callback sizes, initial arm failure, an active error, failed re-arm, stale exchanges, a 31-exchange foreground delay and 300 results per session. The transfer test clocks 15100 slices without foreground service, checks the expiry boundary, rejects mismatched RESTORE requests and reconnects the prior graph. These tests use no external disk or physical SPI.

HEALTH responses carry the phase and base generation in local queue metadata. E checks an affirmative response again on mailbox delivery and at DMA arm, including a final millisecond clock read on the target. If the trial expired or the generation or phase changed, E emits an inner STATE NACK with the original sequence and offset and new CRCs. The wire format is unchanged. Both block sizes exercise the 4999 ms positive control, the 5000 ms deadline and codec expiry. The test boundary ends at DMA submission. Physical clocking time and cancellation of a transfer already in flight remain unverified.

## Timing and hardware remain unverified

Inspect `dsp.stats.worstCycles` and `overruns` under a future authorized target workload. Cycle budget per callback is `SystemCoreClock × frames / 48000`. The host checks wrap, overload counting, queue contention, generated impulses and channel markers. It supplies no target cycle count. Verify relay timing, oscillator tolerance, actual TAC5242 path, PLL lock, NSS re-arm, bus contention, DMA/cache behavior, storage identity, VBUS limits and backfeed, noise and latency with H/B/O before hardware acceptance. No board was accessed.

Pinned link results in bytes (map allocation only, excluding dynamic heap and runtime stack high water).

| Callback | Internal flash | QSPI | SRAM | D2 DMA | Backup SRAM | SDRAM |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 16 | 0 | 185860 | 225328 | 20188 | 12 | 16807136 |
| 32 | 0 | 185884 | 225328 | 20188 | 12 | 16807136 |

The SDK startup interrupt attribute, bare-metal C library syscall stubs and RWX segment emit linker/compiler warnings. Inspect the loader and memory permissions before target use.
