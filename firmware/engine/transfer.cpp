#include "transfer.hpp"
#include <cstdio>
#include <cstring>

namespace engine {
namespace {
// A deliberately small closed subset of canonical commands. Reject unknown
// keys, malformed numbers, escapes, and trailing bytes before changing
// transaction state.
struct Cursor {
  const uint8_t *p;
  unsigned left;
  bool take(const char *text) {
    unsigned n = strlen(text);
    if (n > left || memcmp(p, text, n))
      return false;
    p += n;
    left -= n;
    return true;
  }
  bool number(unsigned &result) {
    if (!left || *p < '0' || *p > '9')
      return false;
    result = 0;
    if (*p == '0')
      return take("0");
    while (left && *p >= '0' && *p <= '9') {
      unsigned digit = *p - '0';
      if (result > (UINT32_MAX - digit) / 10)
        return false;
      result = result * 10 + digit;
      ++p;
      --left;
    }
    return true;
  }
  bool token(char (&out)[33]) {
    unsigned n = 0;
    while (left && *p != '"') {
      char c = *p;
      if (n == 32 || !(('a' <= c && c <= 'z') || ('A' <= c && c <= 'Z') ||
                       ('0' <= c && c <= '9') || c == '-' || c == '_'))
        return false;
      out[n++] = c;
      ++p;
      --left;
    }
    out[n] = 0;
    return n && take("\"");
  }
};
} // namespace
void Transfer::rollback() {
  audio.unload();
  if (previous && previous->intact() && previous->load() == mado::OK) {
    audio.program = previous;
    phase = Rollback;
  } else
    phase = Recovery;
}
void Transfer::disconnect(bool power) {
  audio.fault();
  connected = lastValid = false;
  if (phase == Staging)
    phase = Paused;
  if (phase == Verified)
    phase = VerifiedPaused;
  if (power && (phase == VerifiedPaused || phase == Trial))
    rollback();
}
// The prior resident is already parked in K, muted. Expiry must be safe
// inside the codec interrupt even if MSC has suspended foreground work.
void Transfer::expire() {
  Phase expected = Trial;
  phase.compare_exchange_strong(expected, Rollback);
}
void Transfer::codecTick() {
  if (phase == Trial && ++elapsedSlices >= 5 * ZM1_RATE / ZM1_QUANTUM)
    expire();
}
void Transfer::watchdog(uint32_t ms) {
  if (phase == Trial && ms - started >= 5000)
    expire();
}
bool Transfer::committed(uint32_t jointGeneration, bool healthy) {
  if (phase != Trial || !healthy || jointGeneration != generation + 1)
    return false;
  Phase expected = Trial;
  if (!phase.compare_exchange_strong(expected, Idle))
    return false;
  lastValid = false;
  if (!image.intact() || !audio.boot(image)) {
    rollback();
    return false;
  }
  activeSlot = slot;
  generation = jointGeneration;
  offset = 0;
  return true;
}
void Transfer::validateHealth(Packet &r, const HealthStamp &stamp) const {
  if (!stamp.affirmative || r.b[3] != 8 || r.b[35] != 15)
    return;
  if (generation.load() == stamp.generation &&
      phase.load() == (stamp.trial ? Trial : Idle))
    return;

  // Keep the request sequence and offset, but discard the entire old payload.
  constexpr char error[] = "{\"code\":\"STATE\"}";
  constexpr uint16_t size = sizeof error - 1;
  r.b[35] = 16;
  r.put(44, size);
  memset(r.b + 48, 0, 1020 - 48);
  memcpy(r.b + 48, error, size);
  r.put(48 + size, crc(r.b + 32, 16 + size));
  r.seal();
}
const char *Transfer::execute(const Packet &p, char *json, uint32_t ms,
                              HealthStamp &stamp) {
  auto type = p.b[35];
  const auto current = phase.load();
  auto start = p.get(40);
  unsigned n = p.get<uint16_t>(44);
  Cursor c{p.b + 48, n};
  if (type != 4 && start)
    return "RANGE";
  if (type == 1) {
    if (n)
      return "FORMAT";
    connected = true;
    const char *state = current == Paused           ? "paused"
                        : current == VerifiedPaused ? "verifiedPaused"
                        : current == Staging        ? "staging"
                        : current == Verified       ? "verified"
                        : current == Trial          ? "trial"
                                                  : nullptr;
    char pending[512]{};
    if (state)
      snprintf(pending, sizeof pending,
               ",\"pending\":{\"boardId\":\"testboard\",\"digest\":\"%s\","
               "\"generation\":%lu,\"nextOffset\":%lu,\"size\":%u,\"slot\":%u,"
               "\"state\":\"%s\",\"target\":\"program\",\"transferId\":\"%s\"}",
               image.digest, (unsigned long)generation, (unsigned long)offset,
               image.size, slot, state, transfer);
    snprintf(json, 969,
             "{\"boardId\":\"testboard\",\"capabilities\":255,\"engine\":\"1.0."
             "0\",\"epoch\":%lu,\"freeBytes\":65536,\"generation\":%lu,"
             "\"model\":\"MADO\"%s,\"protocol\":1,\"rpVersion\":\"1.0.0\","
             "\"seedVersion\":\"1.0.0\"}",
             (unsigned long)audio.session, (unsigned long)generation, pending);
    return nullptr;
  }
  if (type == 13)
    return "SIGNATURE";
  if (type == 14) {
    if (n)
      return "FORMAT";
    stamp = {generation.load(), current == Trial,
             current == Trial || current == Idle};
    snprintf(
        json, 969,
        "{\"generation\":%lu,\"seedHealthy\":%s,\"seedVersion\":\"1.0.0\"}",
        (unsigned long)(stamp.generation + stamp.trial),
        stamp.affirmative ? "true" : "false");
    return nullptr;
  }
  if (type == 4) {
    if (phase != Staging)
      return "STATE";
    if (start != offset)
      return "STALE";
    if (!n || n > image.size - offset)
      return "RANGE";
    memcpy(bank + offset, c.p, n);
    offset += n;
    return nullptr;
  }
  if (type == 5) {
    if (n || phase != Staging)
      return "STATE";
    if (offset != image.size || memcmp(bank, image.file, image.size)) {
      rollback();
      return "DIGEST";
    }
    phase = Verified;
    return nullptr;
  }
  if (type != 3 && type != 6 && type != 7 && type != 8 && type != 12)
    return "STATE";
  if (!c.take("{\"boardId\":\"testboard\","))
    return "BOARD";
  if (type == 12) {
    if (phase != Rollback || !previous || generation == UINT32_MAX)
      return "STATE";
    unsigned selected;
    if (!c.take("\"digest\":\"") || !c.take(previous->digest) ||
        !c.take("\",\"slot\":") || !c.number(selected) || selected != activeSlot ||
        !c.take("}") || c.left)
      return "STALE";
    if (!previous->intact() || !audio.boot(*previous)) {
      audio.unload();
      phase = Recovery;
      return "DIGEST";
    }
    ++generation;
    offset = 0;
    phase = Idle;
    return nullptr;
  }
  char id[33];
  if (type == 3 || type == 8) {
    unsigned g, length, destination;
    if (!c.take("\"digest\":\"") || !c.take(image.digest) ||
        !c.take("\",\"generation\":") || !c.number(g) || g != generation)
      return "STALE";
    if (type == 3 && (!c.take(",\"id\":\"") || !c.take(image.id) ||
                      !c.take("\",\"replace\":true")))
      return "STALE";
    if (!c.take(",\"size\":") || !c.number(length) || length != image.size ||
        !c.take(",\"slot\":") || !c.number(destination) || destination < 100 ||
        destination >= 128)
      return "RANGE";
    if (type == 8 && !c.take(",\"target\":\"program\""))
      return "STALE";
    if (!c.take(",\"transferId\":\"") || !c.token(id))
      return "FORMAT";
    if (type == 3) {
      if (!c.take(",\"version\":\"") || !c.take(image.version) ||
          !c.take("\"}") || c.left)
        return "FORMAT";
      if (phase != Idle || generation == UINT32_MAX)
        return "STATE";
      previous = audio.program;
      strcpy(transfer, id);
      slot = destination;
      offset = 0;
      phase = Staging;
    } else {
      if (!c.take("}") || c.left || strcmp(id, transfer) || destination != slot)
        return "STALE";
      if (phase != Paused && phase != VerifiedPaused)
        return "STATE";
      phase = phase == Paused ? Staging : Verified;
    }
    return nullptr;
  }
  if (!c.take("\"transferId\":\"") || !c.token(id) || !c.take("}") || c.left ||
      strcmp(id, transfer))
    return "STALE";
  if (type == 7) {
    if (phase != Staging && phase != Paused && phase != Verified &&
        phase != VerifiedPaused)
      return "STATE";
    phase = Idle;
    offset = 0;
    return nullptr;
  }
  if (phase != Verified)
    return "STATE";
  zm1_slice slice{};
  mado::Block block{};
  auto status = audio.boot(image) ? mado::audio(slice, block) : mado::FORMAT;
  if (status != mado::OK && status != mado::ASSET) {
    rollback();
    return "STATE";
  }
  // No uncommitted graph runs during the joint-marker wait. Keep both
  // verified descriptors and load the candidate again only on joint commit.
  if (!previous || !previous->intact() || !audio.boot(*previous)) {
    audio.unload();
    phase = Recovery;
    return "DIGEST";
  }
  elapsedSlices = 0;
  started = ms;
  phase = Trial;
  return nullptr;
}
bool Transfer::exchange(const Packet &p, Packet &r, uint32_t ms,
                        HealthStamp *report) {
  HealthStamp stamp{};
  if (report)
    *report = {};
  watchdog(ms);
  auto size = p.get<uint16_t>(44);
  auto seq = p.get(36);
  auto type = p.b[35];
  if (p.get(1020) != crc(p.b, 1020) || memcmp(p.b, "ZM\1\7", 4) ||
      p.get<uint64_t>(8) || p.get(16) != audio.session || p.get(20) != 1 ||
      p.get<uint64_t>(24) || memcmp(p.b + 32, "ZM\1", 3) || !type ||
      type > 17 || type == 15 || type == 16 || size > 968 ||
      p.get<uint16_t>(46) || crc(p.b + 32, 16 + size) != p.get(48 + size))
    return false;
  for (unsigned i = 52 + size; i < 1020; ++i)
    if (p.b[i])
      return false;
  audio.fault();
  r.start(8, audio.tx++, audio.session);
  char json[969]{};
  const char *error = nullptr;
  if (lastValid && cachedPhase == phase && seq == next - 1 &&
      memcmp(last.b + 32, p.b + 32, 988) == 0) {
    memcpy(r.b + 32, cached.b + 32, 988);
    r.seal();
    validateHealth(r, cachedHealth);
    if (report)
      *report = cachedHealth;
    return true;
  }
  bool hello = type == 1 && seq == 0;
  bool consume = hello || (connected && seq == next && type != 1);
  if (!consume)
    error = "STALE";
  else
    error = execute(p, json, ms, stamp);
  if (error)
    snprintf(json, sizeof json, "{\"code\":\"%s\"}", error);
  memcpy(r.b + 32, "ZM\1", 3);
  r.b[35] = error ? 16 : 15;
  r.put(36, seq);
  r.put(40, offset);
  auto len = uint16_t(strlen(json));
  r.put(44, len);
  memcpy(r.b + 48, json, len);
  r.put(48 + len, crc(r.b + 32, 16 + len));
  r.seal();
  if (consume) {
    next = seq + 1;
    last = p;
    cachedHealth = stamp;
    cachedPhase = phase;
    cached = r;
    lastValid = true;
  }
  validateHealth(r, stamp);
  if (report)
    *report = stamp;
  return true;
}
} // namespace engine

namespace engine {
// Firmware and the host emulator use the same stopped-mode handoff.
// Only the foreground may reset K or inspect an inactive image.
void Endpoint::resetLink() {
  transfer.disconnect();
  state.store(Live);
  needsHello = control = true;
  deferred = 0;
  expectedPoll = pollSession = 0;
}
void Endpoint::service(uint32_t ms) {
  transfer.watchdog(ms);
  if (state.load() == Waiting) {
    responseHealth = {};
    if (command.b[3] == 1) {
      transfer.disconnect();
      float silence[16][2]{};
      audio.tick(&command, response, silence, silence);
      control = transfer.phase != Transfer::Idle;
      if (control)
        audio.fault();
    } else {
      control = true;
      if (!transfer.exchange(command, response, ms, &responseHealth))
        audio.nack(response, 4);
    }
    state.store(Complete);
  } else if (state.load() == Live) {
    if (!control)
      audio.background();
  }
}
bool Endpoint::slice(const Packet *p, Packet &r, const float in[16][2],
                     float out[16][2], HealthStamp *stamp) {
  if (stamp)
    *stamp = {};
  transfer.codecTick();
  memset(out, 0, 128);
  const unsigned current = state.load();
  if (current != Live) {
    if (p && !deferred) {
      Packet poll;
      poll.start(9, expectedPoll, pollSession);
      poll.seal();
      if (p->get(1020) != crc(p->b, 1020))
        deferred = 1;
      else if (p->get(16) != pollSession)
        deferred = 3;
      else if (!memcmp(p, &command, sizeof command) ||
               (p->get(4) == expectedPoll - 1 &&
                !memcmp(p, &lastPoll, sizeof lastPoll)))
        ++audio.stats.duplicates;
      else if (p->get(4) != expectedPoll)
        deferred = 2;
      else if (memcmp(p->b, poll.b, sizeof poll.b))
        deferred = 5;
      else {
        lastPoll = *p;
        ++expectedPoll;
      }
    }
    if (current == Waiting)
      return false;
    r = response;
    if (deferred)
      audio.nack(r, deferred);
    else if (r.b[3] != 6) {
      audio.expected = expectedPoll;
      audio.lastRx = expectedPoll == command.get(4) + 1 ? command : lastPoll;
      if (r.b[3] == 1)
        needsHello = false;
    }
    transfer.validateHealth(r, responseHealth);
    if (stamp)
      *stamp = responseHealth;
    state.store(Live);
    return true;
  }
  if (needsHello &&
      (!p || p->b[3] != 1 || (audio.known && p->get(16) == audio.session)))
    return false;
  if (!p && control)
    return false;
  if (p && (p->b[3] == 1 || p->b[3] == 7 || p->b[3] == 9)) {
    if (p->get(1020) != crc(p->b, 1020)) {
      audio.nack(r, 1);
      return true;
    }
    if (audio.known && !memcmp(p, &audio.lastRx, sizeof *p)) {
      ++audio.stats.duplicates;
      return false;
    }
    if (p->b[3] != 1) {
      if (!audio.known || p->get(16) != audio.session) {
        audio.nack(r, 3);
        return true;
      }
      if (p->get(4) != audio.expected) {
        audio.nack(r, 2);
        return true;
      }
      audio.lastRx = *p;
      ++audio.expected;
      if (p->b[3] == 9) {
        Packet poll;
        poll.start(9, p->get(4), audio.session);
        poll.seal();
        if (memcmp(p->b, poll.b, 1024)) {
          audio.nack(r, 4);
          return true;
        }
        if (!control && audio.relay)
          audio.fault();
        return false;
      }
    }
    audio.fault();
    command = *p;
    lastPoll = {};
    expectedPoll = p->get(4) + 1;
    pollSession = p->get(16);
    deferred = 0;
    state.store(Waiting);
    return false;
  }
  if (control) {
    audio.nack(r, 6);
    return true;
  }
  audio.tick(p, r, in, out);
  return p || audio.linked || r.b[3] == 6;
}
} // namespace engine
