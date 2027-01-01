#pragma once
#include <stdint.h>
namespace loader {
struct Record {
  uint32_t generation, rp, seed;
  uint8_t bank;
  bool valid;
};
struct Boot {
  Record committed{}, trial{};
  bool recovery = true, thru = true, muted = true;
  uint32_t started = 0;
  void reset(Record last, bool rescue, bool contentOk);
  bool stage(Record next, bool localVerified, bool peerVerified, uint32_t ms);
  bool healthy(Record rp, Record seed, uint32_t ms, bool (*persist)(Record));
  bool agree(Record peer);
  void tick(uint32_t ms);
};
struct Decoder {
  uint8_t data[1044]{};
  unsigned count = 0, length = 16;
  bool poisoned = false;
  int byte(uint8_t b);
  void reset() {
    count = 0;
    length = 16;
    poisoned = false;
  }
};
} // namespace loader
