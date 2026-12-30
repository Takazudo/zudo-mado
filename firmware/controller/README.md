# RP2350B controller and recovery software

Issue [9](https://github.com/Takazudo/zudo-mado/issues/9). Software evidence for the [H v1 candidate](../../hardware/contracts/README.md), [F wire contract](../../contracts/transport.md) and [K adapter](../../sdk/index.mjs). See the root README for pinned setup, then run at the repository root.

```sh
source tools/sdk-env.sh
node tools/check.mjs O
node tools/check.mjs present
node tools/check.mjs all
```

The O entry builds a host C++17/UBSan harness and a fresh Pico SDK ARM M33 ELF. It checks byte parity with F, decoder bounds, slot and pair transactions, timing arithmetic and the actual linked memory limits. The runner deletes its build directory. Retain the generated link map and size report locally in test-results/controller. No UF2 or release image is produced.

## Scope of the two builds

- The Pico target compiles the H pin mapping, PIO and DMA, UART, debounce, SPI and TinyUSB device service. The ADC and panel scheduler can run without USB. Its peer is uncommissioned and its route is always THRU. Program selection in the panel state machine uses an availability bitmap. The board integration has only the first entry enabled. Boot buttons and the independent supervisor logic are exercised in software. Physical rescue needs the separate protected loader, RUN, SWD and ROM boot access from B.
- The complete CDC transactions and persistent storage behavior run on the **host** in [Supervisor](../loader/supervisor.mjs), with [Relay](../loader/relay.mjs) and a byte-addressed [NOR model](../loader/storage.mjs). The peer is synthetic. An integrating host feeds validated frames to request(), calls disconnect() on link loss, services tick() independently of USB and supplies trusted local health reports. The test inventory generates 100 distinct factory IDs from the K example. It carries no factory works or production keys.
- On the ARM build GP25 gates TinyUSB. The descriptor requests zero bus power and declares self power. VID/PID are unassigned (zero). The decoder accepts fragmented frames and fails closed with STATE for complete requests until an authorized identity, target verifier, external flash driver and Seed peer are bound. No on-device install or enumeration is claimed. B must verify VBUS conditioning, no backfeed, the dedicated USB pair, connectors, power and analog protection. No physical device is required or used.

## Capture and bridge budget

ADC startup follows [TI SBAS905C §7.6](https://www.ti.com/lit/ds/symlink/ads8686s.pdf). Reset for 2 µs and wait 16 ms, set bipolar ±10 V ranges, stack 0…7 with SSREN on the last, enable SEQEN alone and discard the dummy conversion. PIO0 SM0 samples both SDO bits with each falling clock and shifts left. Nominal conversion to mV uses a per-lane gain and offset. Calibration coefficients, input protection, skew and readback need the hardware bench.

The assembled adc program takes 213 fixed cycles plus x+1 tail cycles when neither FIFO nor BUSY stalls. The delay before BUSY is 76 ticks (704 ns rounded) at 108 MHz. SCLK uses 8 ticks per bit. DMA 1 loops the four x values, DMA 0 writes a 512-pair aligned ring. 281+281+281+282 ticks twice gives 2250 ticks per 16-channel sample. That is 384000 pairs/s and 48000 frames/s. At the candidate 520 ns maximum conversion, even the short interval leaves over 2 µs to the next conversion. Validate 480 ns minimum acquisition, BUSY, GPIO synchronizers and both serial margins under contention. A ring backlog of two slices or a 1 ms service gap faults the link. Count visible discarded pairs and the deadline fault separately from an unobservable number of complete ring laps.

PIO1 SM0 and SM1 handshake with IRQ 0. DMA 2 shifts RGB at 108/12 MHz and DMA 3 sets row and binary-weighted OE durations. Each of 16 rows has five planes. The panel mapping consumes G and B in H order once, using the high five green bits. The pixel payload alone takes 80 × 64 / 9 MHz ≈ 569 µs per scan. Blanking, stalls, CPU preparation and brightness are additional. One 64-pixel segment is prepared at a time. Frames are assembled in two 4096-byte buffers. A change while packing drops the unfinished scan. Only complete matching tiles can change the front buffer.

SPI0 uses DMA 4/5 and manual CS. Each 1024-byte exchange sends high byte first in 512 16-bit words. Fields stay little-endian. 3000 exchanges/s require 24.576 Mbit/s in **each** direction. ADC occupies 12.288 Mbit/s and 30 complete RGB565 frames/s consume 0.98304 Mbit/s in return. Per direction, each exchange reserves 32 header, 512 data, 464 event, 12 padding and 4 CRC bytes. At H's 27 MHz, one idle clock per word plus two 100 ns CS margins costs 322.57 µs of 333.33 µs. Two gap clocks exceed budget. No clock-rate claim establishes measured throughput.

A slice provides 36000 system ticks. At one gap clock only about 1162 ticks remain outside DMA, before software overhead. ADC conversion, event sorting, CRC and preparation of the next transmit buffer overlap DMA. Reception, CRC, CS turnaround and ISR latency still require profiling. Two CRC passes touch 2040 bytes/slice. Even an assumed 8 cycles/byte consumes 16320 ticks (45.3% of one core) before 256 ADC conversions, copies, panel refresh, interrupts and USB. **Deadline closure is open**, especially RX processing after DMA. Measure on real hardware before enabling audio. Missing or invalid exchanges discard incomplete frames, clear gates and require a new HELLO. The sensor lead is 32 samples. Check drift every 128 slices and only move future work forward.

Timer 0 alarm 1 samples the active-low controls at 1 ms. Three stable readings, two Gray transitions per detent, 800 ms menu hold and a protected 500 ms two-button panic are software choices. I browses and confirms on release. II supplies signed changes during play. UART0 divisor 216 gives 31250 baud at 108 MHz and 3125 bytes/s in 8N1. Timestamps on target have slice resolution. The 128-message FIFO reserves 32 releases, merges queued CC and drains panic reset messages on overload. Enable MIDI output only after local consent. TRS A wiring and optoisolation await B.

## Capacity model for B review

Candidates only, independent of footprints. [Winbond W25Q64JV](https://www.winbond.com/export/sites/winbond/product-selection-guide/file/2025-Product-Selection-Guide-Winbond-Code-Storage-Flash-Memory.pdf) provides 64 Mbit for boot QSPI. [W25Q256JV](https://www.winbond.com/hq/product/code-storage-flash/qspi-nor/w25q-jv/?__locale=en&partNo=W25Q256JVBIQ) provides 256 Mbit for separate GP40…43 SPI1 storage (DMA 6/7 reserved). B must select exact parts and confirm protection regions, addressing above 16 MiB, endurance, erase latency, voltage and assembly. All offsets below are byte offsets, end exclusive.

|Medium|Start|End|Use|
|---|---|---|---|
|Boot QSPI|0x000000|0x040000|Proposed protected loader and factory index|
|Boot QSPI|0x040000|0x240000|RP A, 2 MiB|
|Boot QSPI|0x240000|0x440000|RP B, 2 MiB|
|Boot QSPI|0x440000|0x640000|Protected RP rescue|
|Boot QSPI|0x640000|0x800000|Reserved for boot metadata and alignment|
|SPI1|0x0000000|0x0640000|100 sealed factory files, 65536 bytes each|
|SPI1|0x0640000|0x09c0000|28 user slots, two 65536-byte banks each|
|SPI1|0x09c0000|0x0a00000|Reserved|
|SPI1|0x0a00000|0x0e00000|Pair A, RP then Seed, each ≤2097152 bytes|
|SPI1|0x0e00000|0x1200000|Pair B, same limits|
|SPI1|0x1200000|0x1400000|64 rotating 32768-byte inventory snapshots|
|SPI1|0x1400000|0x2000000|49152 rotating 256-byte DATA records|

The standalone ELF uses SDK default XIP at 0x10000000. Its measured link span is 44036 bytes, main SRAM through 0x20007c18 (31768 bytes), plus 4096 bytes in SCRATCH_Y. Linkage excludes the JS host supervisor, final bootloader, factory content and E image. These are capacities for review, not a boot partition table or proof that either final image fits. A relocated A/B link, Seed image size and its protected recovery partition require E and B agreement.

## Journal and update decisions

- The host model programs only 1→0 bits and erases aligned 4096-byte sectors. Each record stores a little-endian u32 length, canonical JSON, CRC-32 of length and data, erased padding and a final four-byte OKAY marker. Snapshot serial binds progress to one board, transfer, target, generation, slot, bank and digest. The next valid record follows a torn page. Rotate snapshot sectors every 64 metadata writes and progress sectors every 49152 full pages. A 4 MiB pair sent in 1024-byte chunks uses 4096 progress pages, about one twelfth of the ring. Small chunks and frequent replacement increase wear. User and pair payloads alternate A/B without dynamic wear leveling. Cancellation invalidates the spare logically. Removal unindexes bytes and the next write erases that bank. No secure deletion guarantee.
- HELLO starts at seq 0. LIST returns one slot per page. EXPORT rechecks digest and page position. Duplicate requests reuse the prior reply. BEGIN requires explicit replacement of an occupied user slot. VERIFY re-reads and validates the package with K inspect(), then forwards BEGIN, chunks ≤968 and VERIFY over SPI. The example release signature encoding is lowercase hex. The Ed25519 test key exists only in memory during tests. A trusted manifest binds both image hashes and versions, the current engine range and a higher generation. The Seed DATA offset starts at zero after the RP prefix. A lost ACK requires reconciliation of the inner offset. No automatic ACTIVATE retry.
- Stop transport, mute and hold THRU during mutation. Health originates locally. A signed pair needs matching candidate versions and generation, a program needs matching digest and successful slice. One trial, five seconds including host disconnect. Write the final joint snapshot last. On boot, staging becomes paused, verified or trial becomes rollback, and a missing journal or failed content check selects recovery. Validate the sealed inventory before factory restore. A peer must match the committed marker and selected digest before playback. THRU remains selected after recovery. Production needs a protected generation floor independent of external storage and a hardware-enforced rescue path.
- A real NOR adapter must split page programs, verify readback, bound busy time, maintain hardware write protection and qualify power interruption during every erase/program. No flash writes run on the target real-time path. Host checks cannot verify real bus stalls, electrical safety, watchdog resets, relay behavior or simultaneous hardware load.
