# MADO I/O v1 · review candidate for E and O

The [wire format](../../contracts/transport.md) and [engine contract](../../contracts/ZM1.md) stay at 1.0.0. This candidate assigns signals for the 40HP, 16-input, 64×32 RGB module. Independent review and main CI are required before adoption. The physical design is open.

## Partial gate for O and E

This split carries the I/O exports and six tests reviewed at [3037426](https://github.com/Takazudo/zudo-mado/commit/3037426e6f14cf92e58ab9c3933984176db03613). Only O and E may use this dependency after the split and F transport vectors are verified on main and K is accepted. B still requires full H. The [channel A fixture](../tool/rounds/001/channel.json) checks contact identity and intentional NC only. Physical projection remains blocked by [#56](https://github.com/Takazudo/zudo-pcb-gen/issues/56). The separate viewer finding [#71](https://github.com/Takazudo/zudo-pcb-gen/issues/71) remains open.

Run from the repository root with Node 26.15.0, Python 3.10+ and g++ with C++17. The following command compares the exports with the author table, compiles a header consumer, audits assignments independently, runs mutation controls and exercises F's [transport tests](../../tests/contracts/transport.test.mjs). It uses the existing [SPI blocks](../../contracts/spi.json), [CDC frames](../../contracts/frames.json) and [control, edge and handoff vectors](../../contracts/transport.json) from [F main](https://github.com/Takazudo/zudo-mado/commit/df1f571bc8331db0990654a2487c9bf272944d39).

```sh
node --test hardware/tool/io.test.mjs tests/contracts/transport.test.mjs
```

The standalone command needs no package install or board generator. To regenerate the three exports separately run `node hardware/tool/pins.mjs`. The full H entrypoint stays with [PR #32](https://github.com/Takazudo/zudo-mado/pull/32). Full H and all remain incomplete. The current F planner requires the full entrypoint for any hardware files, so this split needs a separately reviewed F change before CI integration.

| Export | Interpretation |
| --- | --- |
| [pins.tsv](pins.tsv) | 535 contacts. Key is refdes + pin. Pin is the package, module or connector identifier. EP means exposed ground. Name is a signal or port. NC explicitly leaves a terminal unconnected. A dash means no assignment. AF gives the selected function or one reserved alternative on an unused port. Timer names include scheduling roles. |
| [pins.h](pins.h) | RP_GPIO uses GPIO indices. SEED_D uses Seed D numbers. ADC_PIN uses package numbers. DMA values are RP channel indices. |
| [io.json](io.json) | Frequencies in Hz, other units in field names, ADC pairs zero-based, header/contact numbers one-based. DMA tuples give channel, peripheral request and RP DREQ number. openTerminals lists all 56 single-ended assignments needing B review. Repeated labels also require physical verification. |

[Source keys](sources.json) give URL or repo path, revision or section and SHA-256 where a PDF was checked. Vendor documents, logos, symbols, land patterns and models are excluded. Follow the original terms for each, including RP's attribution and no-derivatives terms. Preserve the MIT notice if reusing libDaisy code. No distribution rights to third-party libraries or drawings are assumed. The tables use independently entered contact facts and proposed project assignments. Numbers 1/2 on nonpolar two-terminal parts denote the project orientation. No pad geometry follows from these numbers.

## O · acquisition, controls and display

- Each input goes from PJ301M-12 tip 3 past a bidirectional 12 V shunt to a series 1 kΩ 1% resistor. Each P/X pair carries four signals with adjacent individual returns. Preserve both contact identities across the mated boundary even on shared AGND. Normal 2 is unused. B must verify the actual jack revision, polarity conventions, mating orientation, hole and stack clearance, loading against the nominal 1 MΩ input, transient current and clamp voltage, leakage, bandwidth, anti-aliasing and calibration. The TVS rating alone establishes no protection guarantee.
- U2 uses 5 V analog and 3.3 V digital supplies. Internal reference and software serial mode need pins 35, 40, 45 high and 38, 39, 54 low. See SBAS905C §7.4.2.5.2 for the remaining straps. Hold full reset 2 µs, wait 16 ms, select ±10 V, no oversampling, status, CRC or burst. Set sequence slots 0…7 to matched A/B indices, SSREN on slot 7, enable sequencer and discard one dummy conversion. A/B arrive together, then C/D through O/P. Preserve acquisition skew in calibration.
- U1 uses 12 MHz × 108 / 6 / 2 = 108 MHz system and peripheral clocks. GP4…10 use PIO0 SM0, GP11 resets the ADC. Budget 700 ns after CONVST and require BUSY low (520 ns conversion maximum under the selected conditions). CS asserts the MSB. Sample both lines on falling edges for 16 cycles at 13.5 MHz. Allow 100 ns extra for control. Repeat 281,281,281,282 system ticks twice per sample, 2250 ticks total. Verify acquisition ≥480 ns, setup and hold, program fit, FIFO service and measured skew under contention. A hang must time out to THRU.
- GP12…24 drive PIO1 SM0 RGB and CLK, SM1 row, LAT and OE at a proposed 9 MHz shift clock. Synchronize both machines, blank while latching and keep outputs dark through reset. B supplies inversion and fail-safe bias between GP34 LED_ENABLE and U4/U5 OE_N, plus panel-side blanking. Buffer 3.3 V to 5 V. The #5036 1/16 mapping already exchanges G and B once. Verify actual lot, connector orientation, 5 V feed, current limit and refresh budget before use.
- GP26…31 sample the two EC11E quadrature pairs and push switches with pull-ups and TIMER0_ALARM1 debounce. Account for 15 pulses per 30 detents. GP32/33 use UART0 at 108 MHz / (16 × 216) = 31250. TRS A tip/ring/sleeve correspond to DIN 5/4/2. Verify the Kycon schematic against a plug and its bottom view against the panel. B supplies isolated IN and compliant OUT stages. Leave IN sleeve floating.
- GP40…43 reserve SPI1 storage in place of ADC0…3. Dedicated QSPI serves boot flash. B/O still need exact memory models. Preserve SWCLK 33, SWDIO 34 and RUN 35. RP USB device DM 66 and DP 67 use separate 27 Ω resistors and 48 MHz USB clock. GP25 needs conditioned DATA VBUS sense. DATA must never power the system. Keep PD input, switched host VBUS, logic, audio and LED rails distinct. U6 includes GND 39 and DRAIN 40. B owns CC terminations, PD straps and qualified 9–15 V gating, reverse protection, supply conversion, thermal and fault tests.

## E · Seed3 and the bridge

| U1 master | U3 slave | Signal |
| --- | --- | --- |
| GP0 | D9 PB4 | SPI1 MISO |
| GP1 SIO | D7 PG10 | SPI1 NSS |
| GP2 | D8 PG11 | SPI1 SCK |
| GP3 | D10 PB5 | SPI1 MOSI |

Use 3.3 V, AF5 on Seed, mode 0, MSB first. Manually hold CS across an entire exchange to avoid PL022 frame pulses. Pair consecutive wire bytes into 16-bit RP words, first byte high, and reverse on receive. Keep Seed DMA byte-wide and preserve little-endian wire fields. At 48 kHz / 16 frames, 1024 bytes full duplex need 24.576 Mbit/s each way.

The 40 MHz example exceeds the STM32H750 slave full-duplex limit of 31 MHz at 3.3 V (DS12556 tables 94 and 193). Use a provisional 27 MHz SCK. Assuming one idle cycle per word, 512 × 17 clocks plus 100 ns each for CS lead and hold consume 322.57 µs of 333.33 µs. Eight-bit RP words with that gap would miss the deadline. A 16 ns maximum slave output delay leaves only 2.52 ns before flight and master setup. Verify loading, compensation, slew, NSS framing, actual gaps, DMA/cache alignment and worst-case service with real hardware.

### PLL2 input and output checks

The pinned [libDaisy configuration](https://github.com/electro-smith/libDaisy/blob/d74d16d43e4b3079725552ea9bbabc0114292ce7/src/sys/stm32h7xx_hal_conf.h#L107-L110) defaults HSE to 16 MHz. With [M = 1 and wide VCO selected](https://github.com/electro-smith/libDaisy/blob/d74d16d43e4b3079725552ea9bbabc0114292ce7/src/sys/system.cpp#L478-L503), the PLL2 reference is 16 MHz. The SDK sets RCC_PLL2VCIRANGE_2, which covers 4–8 MHz. The candidate requires **RCC_PLL2VCIRANGE_3** (8–16 MHz) per the [pinned ST HAL](https://github.com/STMicroelectronics/stm32h7xx-hal-driver/blob/404a70d4c19c124636c78801ff7c0dbc87bc4256/Inc/stm32h7xx_hal_rcc_ex.h#L493-L496). The exported seedPll2Rge value 3 denotes the selector index. E must use the corresponding HAL constant. Changing P alone would leave the input range inconsistent.

[DS12556 Rev 8](https://www.st.com/resource/en/datasheet/stm32h750ib.pdf) tables 38 and 135 specify a 2–16 MHz wide-VCO input. The common VCO output interval for the two revisions is 192–836 MHz. Nominal VCO is 16 MHz × (12 + 4096/8192) = 200 MHz. P = 8 gives the SDK's nominal 25 MHz. P = 2 gives the proposed 100 MHz SPI123 kernel. Preserve Q = 2 and R = 1 for 100 and 200 MHz. This calculation assumes fractional operation. At the upper input limit E must check the actual oscillator, tolerance, clock tree, lock, GPIO speed, DMA2 streams 2 RX and 3 TX and dynamic contention. These are unmeasured candidates.

### Seed resources

- Pin 36 D29 PB14 is DM and 37 D30 PB15 is DP. Use AF12, OTG HS controller with its embedded **full-speed** PHY, HSI48 and forced host, leaving D0 PB12 ID open. Exclude UART on those contacts. The pinned host VBUS hook needs implementation. D11 PB8 enables a default-off current-limited switch, D12 PB9 monitors active-low fault and D14 PB7 senses conditioned host VBUS. Prevent backfeed and verify enumeration, removal and recovery.
- D13 PB6 asserts the relay only while active. Fail low to analog THRU. Attenuate and AC-couple A/B to Seed 16/17 within the ±1.8 V input envelope. Keep both ADC observations. Feed 18/19 to protected output drivers and relay switching for OUT L/R. Supply filtered 5 V to VIN 39. Leave 21 and 38 as unloaded outputs. Join 20 AGND and 40 DGND as required in Seed3 fig 1.5. Domain labels do not imply isolation.
- Reserve TAC5242 reset PB11, SAI1 PE4 FS, PE2 MCLK, PE5 BCLK, PE6 TX and PE3 RX, DMA1 streams 0/1 and PLL3. Use 24-bit audio, set block size 16 explicitly. Measure sample rate and drift against nominal 48 kHz. The codec counter governs synchronization and THRU recovery per the wire contract.
- Reserve SDMMC1 D1…6 unused, FMC SDRAM, QSPI PF8/9/7/6 IO0…3, PF10 clock and PG6 CS, LED PC7 and test PG14. Verify the fitted flash against the SDK IS25LP064A configuration. Use SWD PA13/14 and avoid PB4 JTAG conflict. MIDI stays on RP.

Acceptance still needs actual schematic and board projection, approved symbols and land patterns, pad and return comparison, native checks and bench evidence. This export grants no fabrication, safety or production approval.
