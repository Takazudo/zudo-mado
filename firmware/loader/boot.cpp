#include "boot.hpp"
#include "../controller/service.hpp"
#include <string.h>
namespace loader {
static bool matches(Record a, Record b) {
  return a.valid && b.valid && a.bank == b.bank &&
         a.generation == b.generation && a.rp == b.rp && a.seed == b.seed;
}
void Boot::reset(Record last, bool rescue, bool contentOk) {
  trial = {};
  committed = last;
  recovery = rescue || !last.valid || last.bank > 1 || !contentOk;
  thru = muted = true;
}
bool Boot::stage(Record next, bool localVerified, bool peerVerified,
                 uint32_t ms) {
  thru = muted = true;
  if (recovery || !localVerified || !peerVerified || trial.valid ||
      !next.valid || next.bank != (committed.bank ^ 1) ||
      next.generation <= committed.generation || next.rp <= committed.rp ||
      next.seed <= committed.seed)
    return false;
  trial = next;
  started = ms;
  return true;
}
void Boot::tick(uint32_t ms) {
  if (trial.valid && ms - started >= 5000)
    trial = {};
}
bool Boot::healthy(Record rp, Record seed, uint32_t ms,
                   bool (*persist)(Record)) {
  tick(ms);
  if (!matches(trial, rp) || !matches(trial, seed) || !persist ||
      !persist(trial)) {
    trial = {};
    return false;
  }
  committed = trial;
  trial = {};
  return true;
}
bool Boot::agree(Record peer) {
  muted = recovery || trial.valid || !matches(committed, peer);
  return !muted;
}
int Decoder::byte(uint8_t b) {
  if (poisoned || count >= length)
    return -1;
  data[count++] = b;
  if (count == 16) {
    length = 20 + data[12] + 256 * data[13];
    if (length > sizeof data || memcmp(data, "ZM\1", 3) || data[3] == 0 ||
        data[3] > 17 || data[14] || data[15])
      poisoned = true;
  }
  if (count == length) {
    uint32_t expected;
    memcpy(&expected, data + length - 4, 4);
    if (controller::crc(data, length - 4) != expected)
      poisoned = true;
  }
  return poisoned ? -1 : count == length ? 1 : 0;
}
} // namespace loader
