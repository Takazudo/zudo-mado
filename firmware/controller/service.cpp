#include "service.hpp"
#include <limits.h>
#include <string.h>
namespace controller {
static constexpr uint32_t entry(uint32_t n) {
  for (int i = 0; i < 8; i++)
    n = (n >> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  return n;
}
struct Table {
  uint32_t t[4][256]{};
  constexpr Table() {
    for (unsigned i = 0; i < 256; i++) {
      uint32_t value = i;
      for (unsigned k = 0; k < 4; k++)
        t[k][i] = value = entry(value);
    }
  }
};
uint32_t crc(const void *p, size_t n) {
#if defined(PICO_RP2350)
  static constexpr Table table __attribute__((section(".time_critical.crc"))){};
#else
  static constexpr Table table;
#endif
  auto b = static_cast<const uint8_t *>(p);
  uint32_t c = ~0u;
  while (n >= 4) {
    uint32_t x;
    memcpy(&x, b, 4);
    x ^= c;
    c = table.t[3][x & 255] ^ table.t[2][(x >> 8) & 255] ^
        table.t[1][(x >> 16) & 255] ^ table.t[0][x >> 24];
    b += 4;
    n -= 4;
  }
  while (n--)
    c = (c >> 8) ^ table.t[0][(c ^ *b++) & 255];
  return ~c;
}
void Packet::words(uint16_t *dest) const {
  auto b = reinterpret_cast<const uint8_t *>(this);
  for (int i = 0; i < 512; i++)
    dest[i] = (b[i * 2] << 8) | b[i * 2 + 1];
}
void Packet::receive(const uint16_t *src) {
  auto b = reinterpret_cast<uint8_t *>(this);
  for (int i = 0; i < 512; i++) {
    b[2 * i] = src[i] >> 8;
    b[2 * i + 1] = src[i];
  }
}
static unsigned priority(int type) {
  return type == ZM_PANIC || type == ZM_STOP ? 0
         : type == ZM_OFF || type == ZM_FALL ? 1
                                             : 2;
}
static bool add(Packet &p, uint64_t sample, uint8_t type, uint8_t channel = 0,
                int16_t a = 0, int16_t b = 0) {
  if (p.count >= 29 || sample < p.sample || sample - p.sample >= 16) {
    p.type = 4;
    p.count = 0;
    memset(p.events, 0, sizeof p.events);
    return false;
  }
  unsigned i = p.count++;
  while (i) {
    auto e = p.events[i - 1];
    if (e.sample < sample ||
        (e.sample == sample && priority(e.type) <= priority(type)))
      break;
    e.ordinal = i;
    p.events[i--] = e;
  }
  p.events[i] = {sample, type, channel, a, b, uint16_t(i)};
  return true;
}
static int16_t compact(uint32_t v) {
  v &= 0x55555555;
  v = (v | v >> 1) & 0x33333333;
  v = (v | v >> 2) & 0x0f0f0f0f;
  v = (v | v >> 4) & 0x00ff00ff;
  return int16_t(v | v >> 8);
}
bool Adc::capture(Packet &p, const uint32_t *pairs, unsigned available) {
  if (available != 128) {
    overflow += available > 128 ? available - 128 : 128 - available;
    gates = 0;
    p.type = 5;
    return false;
  }
  for (unsigned t = 0; t < 16; t++)
    for (unsigned i = 0; i < 16; i++) {
      const int32_t code = compact(pairs[t * 8 + i / 2] >> (i & 1));
      int32_t mv = code * (gain[i] ? gain[i] : 10000) / 32768 + offset[i];
      p.mv[t][i] = mv > 32767 ? 32767 : mv < -32768 ? -32768 : mv;
      bool high = gates & (1u << i);
      if (high ? mv <= 1000 : mv >= 2000) {
        gates ^= 1u << i;
        if (!add(p, p.sample + t, high ? ZM_FALL : ZM_RISE, i, p.mv[t][i])) {
          gates = 0;
          return false;
        }
      }
    }
  return true;
}
int Encoder::scan(unsigned pins, uint32_t ms, int &delta) {
  static constexpr int8_t step[16] = {0, 1, -1, 0,  -1, 0,  0, 1,
                                      1, 0, 0,  -1, 0,  -1, 1, 0};
  delta = 0;
  if (last != pins) {
    last = pins;
    stable = 1;
  } else if (stable < 3)
    ++stable;
  if (stable < 3)
    return 0;
  unsigned now = pins & 3;
  if ((ab ^ now) == 3)
    half = 0;
  else
    half += step[4 * ab + now];
  ab = now;
  if (half == 2 || half == -2) {
    delta = half / 2;
    half = 0;
    if ((delta > 0 && total < INT_MAX) || (delta < 0 && total > INT_MIN))
      total += delta;
  }
  if (pressed != bool(pins & 4)) {
    pressed = !pressed;
    since = ms;
    held = false;
    return pressed ? ZM_DOWN : ZM_UP;
  }
  if (pressed && !held && ms - since >= 800) {
    held = true;
    return -1;
  }
  return 0;
}
void Panel::boot(unsigned lastGood) {
  cursor = selected = lastGood < 128 && enabled[lastGood] ? lastGood : 0;
  mode = Gallery;
}
bool Panel::scan(Packet &p, unsigned pins, uint32_t ms) {
  int action[2], d[2];
  bool wasHeld[2] = {encoder[0].held, encoder[1].held};
  for (int i = 0; i < 2; i++)
    action[i] = encoder[i].scan((pins >> (3 * i)) & 7, ms, d[i]);
  if (encoder[0].pressed && encoder[1].pressed) {
    chord = true;
    if (ms - encoder[0].since >= 500 && ms - encoder[1].since >= 500) {
      mode = Panic;
      p.type = 4;
      return false;
    }
  }
  auto release = [&]() {
    if (!announced)
      return true;
    announced = false;
    return add(p, p.sample, ZM_UP, 1);
  };
  if (chord) {
    if (!release())
      return false;
    if (!encoder[0].pressed && !encoder[1].pressed)
      chord = false;
    return true;
  }
  for (int i = 0; i < 2; i++) {
    if (action[i] == -1) {
      mode = Menu;
      continue;
    }
    if (i == 0) {
      if (d[0]) {
        for (int n = 0; n < 128; n++) {
          cursor = (cursor + d[0] + 128) % 128;
          if (enabled[cursor])
            break;
        }
        mode = Gallery;
      }
      if (action[0] == ZM_UP && !wasHeld[0] && enabled[cursor]) {
        mode = Play;
        selected = cursor;
      }
    } else if (mode == Play) {
      if (d[1]) {
        parameter += d[1];
        if (parameter > 127)
          parameter = 127;
        if (parameter < 0)
          parameter = 0;
        if (!add(p, p.sample, ZM_TURN, 1, d[1]))
          return false;
      }
      if (action[1] == ZM_DOWN) {
        if (!add(p, p.sample, ZM_DOWN, 1))
          return false;
        announced = true;
      }
    }
  }
  return (mode == Play && encoder[1].pressed) || release();
}
bool MidiIn::byte(Packet &p, uint64_t sample, uint8_t b) {
  if (b >= 0xf8) {
    int t = b == 0xf8   ? ZM_TICK
            : b == 0xfa ? ZM_START
            : b == 0xfb ? ZM_CONTINUE
            : b == 0xfc ? ZM_STOP
            : b == 0xff ? ZM_PANIC
                        : 0;
    if (t == ZM_STOP || t == ZM_PANIC)
      *this = {};
    return !t || add(p, sample, t);
  }
  if (b & 128) {
    pending = false;
    status = b < 0xf0 ? b : 0;
    return true;
  }
  if (!status)
    return true;
  auto ch = status & 15;
  unsigned op = status >> 4;
  if (op == 12 || op == 13)
    return add(p, sample, op == 12 ? ZM_PROGRAM : ZM_PRESSURE, ch, b);
  if (!pending) {
    first = b;
    pending = true;
    return true;
  }
  pending = false;
  if (op == 14)
    return add(p, sample, ZM_BEND, ch, (b << 7) + first - 8192);
  return add(p, sample,
             op == 8 || (op == 9 && !b) ? ZM_OFF
             : op == 9                  ? ZM_ON
             : op == 10                 ? ZM_POLY_PRESSURE
                                        : ZM_CC,
             ch, first, b);
}
void MidiOut::flush() {
  // A fresh channel status abandons an unfinished UART message.
  partial = {};
  count = sent = group = panicIndex = 0;
}
void MidiOut::panic() {
  if (enabled)
    flush();
  enabled = false;
}
bool MidiOut::push(zm1_event e) {

  if (e.channel >= 16 || e.type < ZM_ON || e.type > ZM_PROGRAM)
    return false;
  if (e.type == ZM_PANIC) {
    panic();
    return false;
  }
  static constexpr uint8_t status[] = {0x90, 0x80, 0xb0, 0xe0, 0xd0, 0xf8,
                                       0xfa, 0xfb, 0xfc, 0,    0xa0, 0xc0};
  uint8_t s = status[e.type - ZM_ON];
  Message m{{uint8_t(s | e.channel), 0, 0}, 3, false};
  if (s >= 0xf8) {
    if (e.channel || e.a || e.b)
      return false;
    m.size = 1;
  } else if (s == 0xe0) {
    if (e.a < -8192 || e.a > 8191 || e.b)
      return false;
    m.bytes[1] = (e.a + 8192) & 127;
    m.bytes[2] = (e.a + 8192) >> 7;
  } else {
    if (e.a < 0 || e.a > 127 || e.b < 0 || e.b > 127)
      return false;
    if (s == 0xd0 || s == 0xc0) {
      if (e.b)
        return false;
      m.size = 2;
    }
    m.bytes[1] = e.a;
    m.bytes[2] = e.b;
    if (enabled && s == 0xb0)
      for (unsigned i = 0; i < count; i++)
        if (queue[i].bytes[0] == m.bytes[0] && queue[i].bytes[1] == e.a) {
          queue[i].bytes[2] = e.b;
          queue[i].release = e.a == 64 && e.b < 64;
          return true;
        }
  }
  if (!enabled)
    return true;
  if (s == 0xfc) {
    flush();
    stopping = true;
    return true;
  }
  m.release =
      s == 0x80 || (s == 0x90 && !e.b) || (s == 0xb0 && e.a == 64 && e.b < 64);
  if (count >= (m.release ? 128u : 96u)) {
    dropped++;
    panic();
    return false;
  }
  queue[count++] = m;
  return true;
}
void MidiOut::issued(const Message &m) {
  const auto op = m.bytes[0] & 0xf0;
  if (op != 0x80 && op != 0x90)
    return;
  unsigned n = (m.bytes[0] & 15) * 128 + m.bytes[1];
  auto bit = 1u << (n % 32);
  if (op == 0x90 && m.bytes[2])
    held[n / 32] |= bit;
  else
    held[n / 32] &= ~bit;
}
bool MidiOut::pop(Message &m) {
  if (partial.size || !take(m))
    return false;
  issued(m);
  return true;
}
bool MidiOut::byte(uint8_t &b) {
  if (!partial.size && !take(partial))
    return false;
  b = partial.bytes[sent++];
  if (sent == partial.size) {
    issued(partial);
    sent = partial.size = 0;
  }
  return true;
}
bool MidiOut::take(Message &m) {
  if (stopping) {
    stopping = false;
    m = {{0xfc, 0, 0}, 1, true};
    return true;
  }
  while (group < 64 && !held[group])
    ++group;
  if (group < 64) {
    const unsigned n = group * 32 + __builtin_ctz(held[group]);
    m = {{uint8_t(0x80 | (n / 128)), uint8_t(n % 128), 0}, 3, true};
    return true;
  }
  if (panicIndex < 64) {
    unsigned n = panicIndex++;
    static constexpr uint8_t commands[] = {120, 123, 64, 0};
    m = {{uint8_t((n < 48 ? 0xb0 : 0xe0) | (n % 16)), commands[n / 16],
          uint8_t(n < 48 ? 0 : 64)},
         3,
         true};
    return true;
  }
  if (!count)
    return false;
  unsigned i = 0;
  // Never leave a queued attack behind its own release.
  for (unsigned j = 0; j < count; j++)
    if (queue[j].release) {
      i = j;
      if ((queue[j].bytes[0] & 0xf0) == 0x80 ||
          (queue[j].bytes[0] & 0xf0) == 0x90)
        for (unsigned k = 0; k < j; k++)
          if (queue[k].bytes[0] == (0x90 | (queue[j].bytes[0] & 15)) &&
              queue[k].bytes[1] == queue[j].bytes[1]) {
            i = k;
            break;
          }
      break;
    }
  m = queue[i];
  if ((m.bytes[0] & 0xf0) == 0x90 && m.bytes[2]) {
    unsigned n = (m.bytes[0] & 15) * 128 + m.bytes[1];
    if (held[n / 32] & (1u << (n % 32))) {
      m = {{uint8_t(0x80 | (n / 128)), uint8_t(n % 128), 0}, 3, true};
      return true;
    }
  }
  --count;
  memmove(queue + i, queue + i + 1, (count - i) * sizeof m);
  return true;
}
bool Display::accept(const Packet &p) {
  if (!(p.flags & 16)) {
    if (tiles) {
      dropped++;
      tiles = 0;
    }
    return true;
  }
  if (!p.tile) {
    if (started && int32_t(p.id - id) <= 0) {
      dropped++;
      return false;
    }
    if (tiles)
      dropped++;
    started = true;
    id = p.id;
    tiles = 0;
  }
  if (!started || p.id != id || p.tile != tiles || tiles >= 8) {
    tiles = 0;
    dropped++;
    return false;
  }
  memcpy(frame[back] + 256 * tiles, p.mv, 512);
  if (++tiles == 8) {
    auto old = front;
    front = back;
    back = old;
    tiles = 0;
    received++;
  }
  return true;
}
uint8_t Display::rgbAt(unsigned index, unsigned row, unsigned x,
                       unsigned plane) const {
  unsigned v = 0;
  for (unsigned half = 0; half < 2; half++) {
    uint16_t c = frame[index][64 * (row + 16 * half) + x];
    unsigned bits = ((c >> (11 + plane)) & 1) | (((c >> plane) & 1) << 1) |
                    (((c >> (6 + plane)) & 1) << 2);
    v |= bits << (3 * half);
  }
  return v;
}
void Link::stop(LinkError e) {
  if (display.tiles)
    display.dropped++;
  display.tiles = 0;
  draining = ready;
  ready = false;
  attempts = 0;
  error = e;
  midi.panic();
}
Packet Link::greeting(uint32_t &seq) {
  // The slave can only echo a newly received epoch on a subsequent exchange.
  if (!attempts || attempts == 3000) {
    if (attempts)
      draining = false;
    ++epoch;
    ++sessions;
    attempts = seq = 0;
  }
  ++attempts;
  Packet p;
  p.sequence = seq++;
  p.epoch = epoch;
  if (attempts == 1) {
    p.type = 1;
    p.mv[0][1] = 1;
  } else {
    p.type = 9;
    p.caps = 0;
  }
  return p;
}
bool Link::acceptHello(const Packet &p) {
  if (!attempts)
    return false;
  if (p.checksum != crc(&p, 1020)) {
    stop(Crc);
    return false;
  }
  return helloBody(p);
}
bool Link::helloBody(const Packet &p) {
  // Seed re-arms DMA before its callback retires our NACK. Drain only the
  // previous session's queued results, never their samples, events or tiles.
  if (draining && attempts <= 5 && p.epoch == epoch - 1 && p.type == 3 &&
      !memcmp(p.magic, "ZM\1", 3))
    return false;
  if (p.type == 9) {
    Packet poll{};
    poll.sequence = p.sequence;
    poll.epoch = p.epoch;
    poll.type = 9;
    poll.caps = 0;
    if (memcmp(&poll, &p, 1020))
      stop(Format);
    return false;
  }
  if (memcmp(p.magic, "ZM\1", 3) || p.type != 1 || p.epoch != epoch ||
      p.flags != 1 || p.count || p.id || p.tile || p.caps != 255 ||
      p.mv[0][0] != 0 || p.mv[0][1] != 1 || p.mv[0][2] != 0 ||
      p.mv[0][3] != 0 || p.sample > UINT64_MAX - 64) {
    stop(Format);
    return false;
  }
  auto raw = reinterpret_cast<const uint8_t *>(&p);
  for (unsigned i = 40; i < 1020; i++)
    if (raw[i]) {
      stop(Format);
      return false;
    }
  hello(epoch, p.sequence + 1, p.sample);
  return true;
}
void Link::hello(uint32_t session, uint32_t seq, uint64_t first) {
  epoch = session;
  expected = seq;
  next = first;
  ready = true;
  draining = false;
  startup = Initial;
  error = Ok;
  missed = slices = 0;
  drift = 0;
  attempts = priming = 0;
  firstSensor = first + 32;
  display.received = 0;
  display.started = false;
  display.tiles = 0;
}
bool Link::result(const Packet &p) {
  if (!ready)
    return false;
  if (p.checksum != crc(&p, 1020)) {
    stop(Crc);
    return false;
  }
  return resultBody(p);
}
bool Link::received(const Packet &p, uint32_t accumulated) {
  if (accumulated != residue) {
    stop(Crc);
    return false;
  }
  if (ready)
    return resultBody(p);
  return attempts && helloBody(p);
}
static bool blank(const uint8_t *data, unsigned n) {
  uint32_t any = 0;
  for (unsigned i = 0; i < n; i += 4) {
    uint32_t word;
    memcpy(&word, data + i, sizeof word);
    any |= word;
  }
  return !any;
}
bool Link::resultBody(const Packet &p) {
  // A 32-frame callback can first consume POLL + SENSOR, producing just
  // one RESULT. Its fourth startup POLL then falls between RESULT 0 and 1.
  if (p.type == 9 && startup != Closed) {
    if (startup == Split)
      startup = Closed;
    Packet poll{};
    poll.sequence = expected;
    poll.epoch = epoch;
    poll.type = 9;
    poll.caps = 0;
    if (memcmp(&poll, &p, 1020) || ++priming > 4) {
      stop(Sequence);
      return false;
    }
    ++expected;
    return true;
  }
  if (startup == Split)
    startup = Closed;
  if (memcmp(p.magic, "ZM\1", 3) || p.type != 3 || p.count > 29 ||
      p.caps != 255 || p.sample > UINT64_MAX - 64 || (p.flags & ~23) ||
      !(p.flags & 7) || ((p.flags & 7) & ((p.flags & 7) - 1))) {
    stop(Format);
    return false;
  }
  if (p.epoch != epoch) {
    stop(Epoch);
    return false;
  }
  if (p.sequence == expected - 1 && slices) {
    if (++missed >= 2)
      stop(Sequence);
    return false;
  }
  if (p.sequence != expected) {
    stop(Sequence);
    return false;
  }
  if ((p.sample > next ? p.sample - next : next - p.sample) > 16) {
    stop(State);
    return false;
  }
  auto raw = reinterpret_cast<const uint8_t *>(&p);
  const unsigned used = 544 + p.count * 16;
  if (!blank(raw + used, 1020 - used) ||
      (!(p.flags & 16) && (p.tile || p.id || !blank(raw + 32, 512)))) {
    stop(Format);
    return false;
  }
  for (unsigned i = 0; i < p.count; i++) {
    const auto &e = p.events[i];
    if (e.sample < p.sample || e.sample - p.sample >= 16 ||
        (i && (p.events[i - 1].sample > e.sample ||
               (p.events[i - 1].sample == e.sample &&
                p.events[i - 1].ordinal >= e.ordinal))) ||
        !midi.push(e)) {
      stop(Format);
      return false;
    }
  }
  if (!display.accept(p)) {
    stop(Format);
    return false;
  }
  startup =
      startup == Initial && priming == 3 && (p.flags & 7) == 1 ? Split : Closed;
  missed = sessions = 0;
  expected++;
  if (++slices % 128 == 0) {
    drift = p.sample >= next ? int(p.sample - next) : -int(next - p.sample);
    if (p.sample > next) {
      firstSensor += p.sample - next;
      next = p.sample;
    }
  }
  next += 16;
  return true;
}
Packet Link::nack(uint32_t seq) const {
  Packet p{};
  p.type = 6;
  p.sequence = seq;
  p.epoch = epoch;
  p.caps = 0;
  auto b = reinterpret_cast<uint8_t *>(&p);
  b[32] = error;
  memcpy(b + 36, &expected, 4);
  p.seal();
  return p;
}
} // namespace controller
