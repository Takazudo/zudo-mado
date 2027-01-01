#pragma once
#include "../../hardware/contracts/pins.h"
#include "../../packages/contract/zm1.h"
#include <stddef.h>
#include <stdint.h>
namespace controller {
static_assert(MADO_IO_VERSION == 1 && MADO_FRAMES == ZM1_QUANTUM &&
              MADO_SAMPLE == ZM1_RATE);
static_assert(MADO_PERI / (16 * MADO_UART_DIV) == MADO_MIDI);
static_assert(MADO_RP_GPIO_ADC_SDOB == MADO_RP_GPIO_ADC_SDOA + 1 &&
              MADO_RP_GPIO_LED_G2 == MADO_RP_GPIO_LED_R1 + 5);
static_assert(MADO_DMA_ADC_RX == 0 && MADO_DMA_ADC_TX == 1 &&
              MADO_DMA_PANEL_RGB == 2 && MADO_DMA_PANEL_ROW == 3 &&
              MADO_DMA_BRIDGE_RX == 4 && MADO_DMA_BRIDGE_TX == 5 &&
              MADO_DMA_STORE_RX == 6 && MADO_DMA_STORE_TX == 7);
uint32_t crc(const void *p, size_t n);
struct Packet {
  uint8_t magic[3] = {'Z', 'M', 1}, type = 2;
  uint32_t sequence = 0;
  uint64_t sample = 0;
  uint32_t epoch = 0;
  uint16_t flags = 1, count = 0;
  uint32_t id = 0;
  uint16_t tile = 0, caps = 255;
  int16_t mv[16][16]{};
  zm1_event events[29]{};
  uint8_t zero[12]{};
  uint32_t checksum = 0;
  void seal() { checksum = crc(this, 1020); }
  void words(uint16_t *dest) const;
  void receive(const uint16_t *src);
};
static_assert(sizeof(Packet) == 1024 && offsetof(Packet, events) == 544 &&
              offsetof(Packet, checksum) == 1020);
struct Adc {
  int16_t offset[16]{};
  int16_t gain[16]{};
  uint32_t overflow = 0;
  uint16_t gates = 0;
  bool capture(Packet &, const uint32_t *pairs, unsigned available);
};
struct Encoder {
  uint8_t ab = 0, last = 0, stable = 0;
  int8_t half = 0;
  int32_t total = 0;
  bool pressed = false, held = false;
  uint32_t since = 0;
  int scan(unsigned pins, uint32_t ms, int &delta);
};
struct Panel {
  enum Mode { Gallery, Play, Menu, Panic } mode = Gallery;
  Encoder encoder[2]{};
  int cursor = 0, selected = 0, parameter = 0;
  bool enabled[128]{}, chord = false, announced = false;
  void boot(unsigned lastGood);
  bool scan(Packet &, unsigned pins, uint32_t ms);
};
struct MidiIn {
  uint8_t status = 0, first = 0;
  bool pending = false;
  bool byte(Packet &, uint64_t sample, uint8_t b);
  template <class Ready, class Read> bool discard(Ready ready, Read read) {
    *this = {};
    for (unsigned n = 0; n < 32 && ready(); n++)
      read();
    return !ready();
  }
};
struct Message {
  uint8_t bytes[3], size;
  bool release;
};
struct MidiOut {
  Message queue[128]{};
  unsigned count = 0, panicIndex = 64;
  uint32_t dropped = 0;
  bool enabled = false;
  bool push(zm1_event e);
  bool pop(Message &);
  void panic();
  bool byte(uint8_t &);

private:
  uint32_t held[64]{};
  unsigned group = 64, sent = 0;
  bool stopping = false;
  Message partial{};
  bool take(Message &);
  void issued(const Message &);
  void flush();
};
struct Display {
  uint16_t frame[3][2048]{};
  unsigned front = 0, back = 1, tiles = 0;
  uint32_t id = 0, received = 0, dropped = 0;
  bool started = false;
  bool accept(const Packet &);
  uint8_t rgbAt(unsigned index, unsigned row, unsigned x, unsigned plane) const;
  uint8_t rgb(unsigned row, unsigned x, unsigned plane) const {
    return rgbAt(front, row, x, plane);
  }
};
enum LinkError { Ok, Crc, Sequence, Epoch, Format, Busy, State };
struct Link {
  Display display;
  MidiOut midi;
  uint32_t epoch = 0, expected = 0, missed = 0, slices = 0;
  uint64_t next = 0;
  int drift = 0;
  bool ready = false;
  unsigned attempts = 0, priming = 0, sessions = 0;
  bool exhausted() const {
    return sessions >= 4 && (!attempts || attempts >= 3000);
  }
  uint64_t firstSensor = 0;
  uint64_t reserveSensor() {
    auto first = firstSensor;
    firstSensor += 16;
    return first;
  }
  Packet greeting(uint32_t &seq);
  bool acceptHello(const Packet &p);
  LinkError error = Ok;
  void stop(LinkError);
  void hello(uint32_t session, uint32_t seq, uint64_t first);
  bool result(const Packet &);
  Packet nack(uint32_t seq) const;
  static constexpr uint32_t residue = 0x2144df1c;
  bool received(const Packet &, uint32_t accumulated);

private:
  bool draining = false;
  enum Startup { Initial, Split, Closed } startup = Closed;
  bool helloBody(const Packet &);
  bool resultBody(const Packet &);
};
} // namespace controller
