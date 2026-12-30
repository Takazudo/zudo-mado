#include "../loader/boot.hpp"
#include "capture.pio.h"
#include "hardware/clocks.h"
#include "hardware/dma.h"
#include "hardware/spi.h"
#include "hardware/uart.h"
#include "pico/multicore.h"
#include "pico/stdlib.h"
#include "stream.hpp"
#include <initializer_list>

using namespace controller;
static_assert(NUM_BANK0_GPIOS == 48 && MADO_RP_GPIO_ADC_BUSY == 9 &&
              MADO_RP_GPIO_LED_CLK == 22);
static_assert(DREQ_PIO0_RX0 == 4 && DREQ_PIO0_TX0 == 0 && DREQ_PIO1_TX0 == 8 &&
              DREQ_PIO1_TX1 == 9 && DREQ_SPI0_RX == 25 && DREQ_SPI0_TX == 24);
static Adc adc;
static Panel panel;
static Link linkState;
static MidiIn input;
static loader::Boot boot;
static Stream stream;
static Frames frames;
static uint32_t tags[3];
static std::atomic<uint32_t> scanned{0};
alignas(2048) static uint32_t ring[512];
alignas(16) static const uint32_t cadence[] = {67, 67, 67, 68};
static uint8_t pixels[16 * 64 * 5];
static uint32_t rows[16 * 5];
void usbPoll();

static void output(unsigned pin, bool high) {
  gpio_init(pin);
  gpio_put(pin, high);
  gpio_set_dir(pin, GPIO_OUT);
}
static void writeAdc(unsigned reg, unsigned bits) {
  unsigned word = 0x8000 | (reg << 9) | bits;
  gpio_put(MADO_RP_GPIO_ADC_CS_N, 0);
  for (int i = 15; i >= 0; --i) {
    gpio_put(MADO_RP_GPIO_ADC_SDI, (word >> i) & 1);
    busy_wait_us_32(1);
    gpio_put(MADO_RP_GPIO_ADC_SCLK, 0);
    busy_wait_us_32(1);
    gpio_put(MADO_RP_GPIO_ADC_SCLK, 1);
  }
  gpio_put(MADO_RP_GPIO_ADC_CS_N, 1);
  gpio_put(MADO_RP_GPIO_ADC_SDI, 0);
}
static void channel(unsigned n, unsigned dreq, bool txChannel,
                    dma_channel_transfer_size width, volatile void *dest,
                    const volatile void *src, uint32_t length,
                    unsigned wrap = 0) {
  auto c = dma_channel_get_default_config(n);
  channel_config_set_transfer_data_size(&c, width);
  channel_config_set_dreq(&c, dreq);
  channel_config_set_read_increment(&c, txChannel);
  channel_config_set_write_increment(&c, !txChannel);
  if (n == MADO_DMA_BRIDGE_RX || n == MADO_DMA_BRIDGE_TX) {
    channel_config_set_bswap(&c, true);
    channel_config_set_sniff_enable(&c, n == MADO_DMA_BRIDGE_RX);
  }
  if (wrap)
    channel_config_set_ring(&c, !txChannel, wrap);
  dma_channel_configure(n, &c, dest, src, length, false);
}
static void startAdc() {
  output(MADO_RP_GPIO_ADC_SDI, false);
  output(MADO_RP_GPIO_ADC_SCLK, true);
  output(MADO_RP_GPIO_ADC_CONVST, false);
  output(MADO_RP_GPIO_ADC_CS_N, true);
  output(MADO_RP_GPIO_ADC_RESET_N, false);
  busy_wait_us_32(MADO_ADC_FULL_RESET_US);
  gpio_put(MADO_RP_GPIO_ADC_RESET_N, 1);
  sleep_ms(MADO_ADC_START_MS);
  for (int i = 4; i <= 7; i++)
    writeAdc(i, 255);
  for (int i = 0; i < 8; i++)
    writeAdc(0x20 + i, 17 * i + (i == 7 ? 256 : 0));
  writeAdc(2, 32);
  gpio_put(MADO_RP_GPIO_ADC_CONVST, 1);
  busy_wait_us_32(1);
  gpio_put(MADO_RP_GPIO_ADC_CONVST, 0);
  busy_wait_us_32(2);
  unsigned a = pio_add_program(pio0, &adc_program);
  auto c = adc_program_get_default_config(a);
  sm_config_set_sideset_pins(&c, MADO_RP_GPIO_ADC_SCLK);
  sm_config_set_in_pins(&c, MADO_RP_GPIO_ADC_SDOA);
  sm_config_set_in_shift(&c, false, false, 32);
  pio_sm_init(pio0, 0, a, &c);
  pio_sm_set_pins_with_mask(pio0, 0, 3u << MADO_RP_GPIO_ADC_SCLK,
                            7u << MADO_RP_GPIO_ADC_SCLK);
  pio_sm_set_consecutive_pindirs(pio0, 0, MADO_RP_GPIO_ADC_SCLK, 3, true);
  for (unsigned i = MADO_RP_GPIO_ADC_SDOA; i <= MADO_RP_GPIO_ADC_BUSY; i++)
    pio_gpio_init(pio0, i);
  channel(MADO_DMA_ADC_RX, DREQ_PIO0_RX0, false, DMA_SIZE_32, ring,
          &pio0->rxf[0], dma_encode_endless_transfer_count(), 11);
  channel(MADO_DMA_ADC_TX, DREQ_PIO0_TX0, true, DMA_SIZE_32, &pio0->txf[0],
          cadence, dma_encode_endless_transfer_count(), 4);
  dma_start_channel_mask((1u << MADO_DMA_ADC_RX) | (1u << MADO_DMA_ADC_TX));
  pio_sm_set_enabled(pio0, 0, true);
}
static void startPanel() {
  output(MADO_RP_GPIO_LED_ENABLE, false);
  unsigned a = pio_add_program(pio1, &rgb_program),
           b = pio_add_program(pio1, &row_program);
  auto c = rgb_program_get_default_config(a),
       d = row_program_get_default_config(b);
  sm_config_set_out_pins(&c, MADO_RP_GPIO_LED_R1, 6);
  sm_config_set_out_shift(&c, true, true, 6);
  sm_config_set_sideset_pins(&c, MADO_RP_GPIO_LED_CLK);
  sm_config_set_out_pins(&d, MADO_RP_GPIO_LED_A, 4);
  sm_config_set_out_shift(&d, true, false, 32);
  sm_config_set_sideset_pins(&d, MADO_RP_GPIO_LED_LAT);
  pio_sm_init(pio1, 0, a, &c);
  pio_sm_init(pio1, 1, b, &d);
  pio_sm_set_pins_with_mask(pio1, 1, 1u << MADO_RP_GPIO_LED_OE_N,
                            1u << MADO_RP_GPIO_LED_OE_N);
  pio_sm_set_consecutive_pindirs(pio1, 0, MADO_RP_GPIO_LED_R1, 6, true);
  pio_sm_set_consecutive_pindirs(pio1, 0, MADO_RP_GPIO_LED_CLK, 1, true);
  pio_sm_set_consecutive_pindirs(pio1, 1, MADO_RP_GPIO_LED_A, 4, true);
  pio_sm_set_consecutive_pindirs(pio1, 1, MADO_RP_GPIO_LED_LAT, 2, true);
  for (unsigned i = MADO_RP_GPIO_LED_R1; i <= MADO_RP_GPIO_LED_OE_N; i++)
    pio_gpio_init(pio1, i);
  for (unsigned i = 0; i < 80; i++)
    rows[i] = ((108u << (i % 5)) << 4) | (i / 5);
  pio_enable_sm_mask_in_sync(pio1, 3);
}
static void refresh() {
  if (dma_channel_is_busy(MADO_DMA_PANEL_RGB) ||
      dma_channel_is_busy(MADO_DMA_PANEL_ROW))
    return;
  static unsigned cursor = 0;
  if (!cursor)
    frames.take();
  if (!tags[frames.reading])
    return;
  for (unsigned x = 0; x < 64; x++)
    pixels[cursor * 64 + x] =
        linkState.display.rgbAt(frames.reading, cursor / 5, x, cursor % 5);
  if (++cursor < 80)
    return;
  cursor = 0;
  channel(MADO_DMA_PANEL_RGB, DREQ_PIO1_TX0, true, DMA_SIZE_8, &pio1->txf[0],
          pixels, sizeof pixels);
  channel(MADO_DMA_PANEL_ROW, DREQ_PIO1_TX1, true, DMA_SIZE_32, &pio1->txf[1],
          rows, 80);
  dma_start_channel_mask((1u << MADO_DMA_PANEL_RGB) |
                         (1u << MADO_DMA_PANEL_ROW));
  scanned.store(tags[frames.reading]);
}
static void peripherals() {
  while (true) {
    refresh();
    usbPoll();
  }
}
static void setupBridge() {
  channel(MADO_DMA_BRIDGE_RX, DREQ_SPI0_RX, false, DMA_SIZE_16, stream.rx,
          &spi_get_hw(spi0)->dr, 512);
  channel(MADO_DMA_BRIDGE_TX, DREQ_SPI0_TX, true, DMA_SIZE_16,
          &spi_get_hw(spi0)->dr, stream.tx, 512);
  dma_sniffer_enable(MADO_DMA_BRIDGE_RX, DMA_SNIFF_CTRL_CALC_VALUE_CRC32R,
                     false);
  dma_sniffer_set_byte_swap_enabled(false);
  dma_sniffer_set_output_reverse_enabled(true);
  dma_sniffer_set_output_invert_enabled(true);
}
extern "C" __attribute__((noinline)) void
__not_in_flash_func(bridgeLaunch)(Packet *rx, const Packet *tx) {
  dma_sniffer_set_data_accumulator(UINT32_MAX);
  dma_channel_set_write_addr(MADO_DMA_BRIDGE_RX, rx, false);
  dma_channel_set_read_addr(MADO_DMA_BRIDGE_TX, tx, false);
  gpio_put(MADO_RP_GPIO_BRIDGE_CS_N, 0);
  busy_wait_at_least_cycles(12);
  dma_start_channel_mask((1u << MADO_DMA_BRIDGE_RX) |
                         (1u << MADO_DMA_BRIDGE_TX));
}
static bool discardInput() {
  adc.gates = 0;
  panel.announced = false;
  const bool empty = input.discard([] { return uart_is_readable(uart0); },
                                   [] { return uart_get_hw(uart0)->dr; });
  gpio_put(MADO_RP_GPIO_LED_ENABLE, false);
  return empty;
}
static void midiService() {
  uint8_t b;
  if ((uart_get_hw(uart0)->fr & UART_UARTFR_TXFE_BITS) &&
      linkState.midi.byte(b))
    uart_get_hw(uart0)->dr = b;
}
static void prepare(unsigned read) {
  static uint32_t lastScan = 0, scanMs = 0;
  auto before = linkState.display.received;
  bool live = linkState.ready;
  stream.consume(linkState);
  if (!linkState.ready) {
    discardInput();
    if (linkState.error != Ok)
      stream.hasReply = false;
    stream.control(linkState);
    return;
  }
  if (!live && !discardInput()) {
    stream.invalidate(linkState, Busy);
    return;
  }
  if (linkState.display.received && before != linkState.display.received) {
    tags[linkState.display.front] = linkState.epoch;
    frames.publish(linkState.display);
  }
  gpio_put(MADO_RP_GPIO_LED_ENABLE,
           linkState.display.received && scanned.load() == linkState.epoch);
  midiService();
  auto &out = stream.sensor(linkState);
  bool valid = adc.capture(out, ring + read, 128);
  const uint32_t now = time_us_32();
  if (valid && now - lastScan >= 1000) {
    scanMs += (now - lastScan) / 1000;
    lastScan += (now - lastScan) / 1000 * 1000;
    const unsigned pins = (~gpio_get_all() >> MADO_RP_GPIO_ENC_I_A) & 63;
    valid = panel.scan(out, pins, scanMs);
  }
  for (unsigned i = 0; valid && i < 4 && uart_is_readable(uart0); i++) {
    const uint32_t b = uart_get_hw(uart0)->dr;
    valid = !(b & 0xf00) && input.byte(out, out.sample, uint8_t(b));
  }
  stream.finish(linkState, valid);
  if (!valid)
    discardInput();
}
static uint32_t last, start;
static unsigned readIndex;
static bool flight;
enum Pump { Wait, Started, Overrun, Stalled, Unprepared };
extern "C" __attribute__((noinline)) Pump __not_in_flash_func(bridgePump)() {
  const auto now = time_us_32();
  if (flight) {
    if (dma_channel_is_busy(MADO_DMA_BRIDGE_RX) || spi_is_busy(spi0))
      return now - start < 334 ? Wait : Stalled;
    busy_wait_at_least_cycles(12);
    gpio_put(MADO_RP_GPIO_BRIDGE_CS_N, 1);
    stream.accumulated = dma_sniffer_get_data_accumulator();
    flight = false;
    if (now - start >= 334)
      return Overrun;
  }
  const unsigned write = (dma_hw->ch[MADO_DMA_ADC_RX].write_addr >> 2) & 511;
  const unsigned available = (write - readIndex) & 511;
  if (now - last > 1000 || available >= 256)
    return Overrun;
  if (available < 128)
    return Wait;
  last = now;
  if (!stream.prepared)
    return Unprepared;
  stream.launched();
  bridgeLaunch(&stream.rx[stream.active], &stream.tx[stream.active]);
  start = time_us_32();
  flight = true;
  return Started;
}
static __attribute__((noinline)) void recovery(Pump status) {
  if (status == Stalled) {
    dma_channel_abort(MADO_DMA_BRIDGE_TX);
    dma_channel_abort(MADO_DMA_BRIDGE_RX);
    gpio_put(MADO_RP_GPIO_BRIDGE_CS_N, 1);
    flight = false;
  }
  if (status != Unprepared) {
    stream.invalidate(linkState, status == Stalled ? Busy : State);
    auto write = (dma_hw->ch[MADO_DMA_ADC_RX].write_addr >> 2) & 511;
    auto n = (write - readIndex) & 511;
    adc.overflow += n ? n : 128;
    readIndex = write & ~127u;
    last = time_us_32();
  } else
    readIndex = (readIndex + 128) & 511;
  discardInput();
  stream.control(linkState);
  midiService();
}
static __attribute__((noinline)) void work() {
  prepare(readIndex);
  readIndex = (readIndex + 128) & 511;
  midiService();
  if (time_us_32() - start >= 300) {
    stream.invalidate(linkState, Busy);
    discardInput();
  }
}
extern "C" __attribute__((noinline)) void __not_in_flash_func(bridgeLoop)() {
  for (;;) {
    auto status = bridgePump();
    if (status == Started)
      work();
    else if (status != Wait)
      recovery(status);
  }
}
int main() {
  set_sys_clock_pll(1296000000, 6, 2);
  clock_configure(clk_peri, 0, CLOCKS_CLK_PERI_CTRL_AUXSRC_VALUE_CLK_SYS,
                  MADO_SYS, MADO_PERI);
  gpio_init(MADO_RP_GPIO_DATA_VBUS_SENSE);
  output(MADO_RP_GPIO_BRIDGE_CS_N, true);
  output(MADO_RP_GPIO_STORE_CS_N, true);
  for (int i = MADO_RP_GPIO_ENC_I_A; i <= MADO_RP_GPIO_ENC_II_PUSH; i++) {
    gpio_init(i);
    gpio_pull_up(i);
  }
  boot.reset({},
             !gpio_get(MADO_RP_GPIO_ENC_I_PUSH) &&
                 !gpio_get(MADO_RP_GPIO_ENC_II_PUSH),
             false);
  panel.enabled[0] = true;
  panel.boot(0);
  if (clock_get_hz(clk_sys) != MADO_SYS ||
      clock_get_hz(clk_peri) != MADO_PERI ||
      clock_get_hz(clk_usb) != MADO_USB ||
      spi_init(spi0, MADO_PERI / MADO_SPI_DIV) != MADO_PERI / MADO_SPI_DIV ||
      uart_init(uart0, MADO_MIDI) != MADO_MIDI)
    while (true)
      usbPoll();
  spi_set_format(spi0, 16, SPI_CPOL_0, SPI_CPHA_0, SPI_MSB_FIRST);
  for (unsigned pin : {MADO_RP_GPIO_BRIDGE_SCK, MADO_RP_GPIO_BRIDGE_MOSI,
                       MADO_RP_GPIO_BRIDGE_MISO})
    gpio_set_function(pin, GPIO_FUNC_SPI);
  gpio_set_function(MADO_RP_GPIO_MIDI_TX, GPIO_FUNC_UART);
  gpio_set_function(MADO_RP_GPIO_MIDI_RX, GPIO_FUNC_UART);
  dma_claim_mask(255);
  setupBridge();
  startPanel();
  multicore_launch_core1(peripherals);
  stream.control(linkState);
  startAdc();
  last = time_us_32();
  bridgeLoop();
}
