#pragma once
#include "../../hardware/contracts/pins.h"
#include "samples.hpp"
#include <cstring>
namespace engine {
static_assert(MADO_SAMPLE == ZM1_RATE && MADO_FRAMES == ZM1_QUANTUM &&
              MADO_EXCHANGE_BYTES == 1024);
struct alignas(32) Packet {
  uint8_t b[1024];
  template <typename T = uint32_t> T get(unsigned i) const {
    T v;
    memcpy(&v, b + i, sizeof v);
    return v;
  }
  template <typename T> void put(unsigned i, T v) {
    memcpy(b + i, &v, sizeof v);
  }
  void start(unsigned kind, uint32_t seq, uint32_t epoch);
  void seal();
};
uint32_t crc(const uint8_t *, unsigned);
// Local metadata only. The SPI envelope remains exactly 1024 bytes.
struct HealthStamp {
  uint32_t generation = 0;
  bool trial = false, affirmative = false;
};
struct Queue {
  Packet data[4];
  HealthStamp health[4]{};
  std::atomic<unsigned> head{0}, tail{0};
  void clear() { tail.store(head.load()); }
  bool push(const Packet &p, HealthStamp stamp = {}) {
    unsigned h = head.load();
    if (h - tail.load() == 4)
      return false;
    data[h % 4] = p;
    health[h % 4] = stamp;
    head.store(h + 1);
    return true;
  }
  bool pop(Packet &p, HealthStamp *stamp = nullptr) {
    unsigned t = tail.load();
    if (t == head.load())
      return false;
    p = data[t % 4];
    if (stamp)
      *stamp = health[t % 4];
    tail.store(t + 1);
    return true;
  }
};
struct Catalog {
  const uint8_t *file;
  unsigned size;
  const uint8_t *metadata;
  const char *id;
  const char *version;
  const char *digest;
  const char *slots[8];
  bool rawMidiSend = false;
  uint32_t checksum = 0;
  bool intact() const {
    return file && size <= ZM1_MAX_BYTES && crc(file, size) == checksum;
  }
  mado::Error load() const;
};
struct Stats {
  unsigned missing = 0, errors = 0, duplicates = 0, dropped = 0, overruns = 0,
           worstCycles = 0, assets = 0, windows = 0;
  int drift = 0;
  void profile(uint32_t start, uint32_t end, unsigned budget);
};
struct Engine {
  explicit Engine(Samples &s) : samples(s) {}
  bool boot(const Catalog &);
  void unload();
  bool choose(mado::Route route, float mix, bool local, bool midi);
  void background();
  void tick(const Packet *, Packet &, const float in[16][2], float out[16][2]);
  void fault();
  bool relay = false, linked = false;
  Stats stats;
  uint32_t session = 0, tx = 0;
  const Catalog *program = nullptr;

private:
  friend class Endpoint;
  void result(Packet &, const mado::Block &, uint64_t);
  void nack(Packet &, unsigned);
  void silence();
  void advance(Packet &, const float in[16][2], float out[16][2]);
  Samples &samples;
  bool midiEnabled = false;
  bool known = false, confirm = false, midiConfirm = false;
  uint32_t expected = 0;
  Packet lastRx{};
  unsigned tile = 0, frame = 0, staleSlices = 0, window = 0, gain = 0;
  int initialSkew = 0;
  mado::Route mode = mado::Thru;
  struct Capture {
    zm1_slice slice;
    zm1_event events[29];
    unsigned count, route;
  };
  Capture pending[3]{};
  uint16_t rgb[2048]{};
  std::atomic<unsigned> published{0}, revision{1};
  unsigned rendered = 0;
};
} // namespace engine
