#include "engine.hpp"
namespace engine {
namespace {
struct Table {
  uint32_t values[256]{};
  constexpr Table() {
    for (unsigned i = 0; i < 256; i++) {
      uint32_t v = i;
      for (unsigned k = 0; k < 8; ++k)
        v = (v >> 1) ^ ((v & 1) ? 0xedb88320u : 0);
      values[i] = v;
    }
  }
};
constexpr Table lookup{};
// The marker's sole MIDI sink echoes raw input. K enables a whole block at
// once, so reject invalid suppressed events and admit only consented ordinals.
bool validMidi(const zm1_event &e) {
  if (e.channel >= 16 || e.type > ZM_PROGRAM)
    return false;
  if (e.type >= ZM_TICK && e.type <= ZM_PANIC)
    return !e.channel && !e.a && !e.b;
  if (e.type == ZM_BEND)
    return e.a >= -8192 && e.a <= 8191 && !e.b;
  return e.a >= 0 && e.a <= 127 && e.b >= 0 && e.b <= 127 &&
         (!e.b || (e.type != ZM_PRESSURE && e.type != ZM_PROGRAM));
}
bool zero(const uint8_t *b, unsigned n) {
  while (n--)
    if (*b++)
      return false;
  return true;
}
} // namespace
uint32_t crc(const uint8_t *b, unsigned n) {
  uint32_t c = ~0u;
  while (n--)
    c = (c >> 8) ^ lookup.values[(c ^ *b++) & 255];
  return ~c;
}
void Packet::start(unsigned type, uint32_t seq, uint32_t epoch) {
  memset(b, 0, sizeof b);
  b[0] = 'Z';
  b[1] = 'M';
  b[2] = 1;
  b[3] = type;
  put(4, seq);
  put(16, epoch);
  b[20] = 1;
}
void Packet::seal() { put(1020, crc(b, 1020)); }
mado::Error Catalog::load() const {
  mado::Metadata meta;
  memcpy(&meta, metadata, sizeof meta);
  return mado::loadVerified(file, size, meta);
}
void Stats::profile(uint32_t start, uint32_t end, unsigned budget) {
  uint32_t elapsed = end - start;
  if (elapsed > worstCycles)
    worstCycles = elapsed;
  if (elapsed >= budget)
    ++overruns;
}
void Engine::silence() {
  mode = mado::Thru;
  gain = 0;
  relay = false;
  midiEnabled = confirm = midiConfirm = false;
  mado::panic();
}
void Engine::fault() {
  silence();
  linked = false;
  revision.fetch_add(1);
  tile = 0;
  staleSlices = window = 0;
  memset(pending, 0, sizeof pending);
}
void Engine::unload() {
  fault();
  mado::disconnect();
  samples.resetAudio();
  program = nullptr;
}
bool Engine::boot(const Catalog &candidate) {
  unload();
  if (candidate.load() != mado::OK)
    return false;
  program = &candidate;
  return true;
}
bool Engine::choose(mado::Route requested, float mix, bool local, bool midi) {
  if (!linked || !program || (!local && requested != mado::Thru) ||
      mado::route(requested, mix) != mado::OK)
    return false;
  midiEnabled = local && midi && requested != mado::Thru;
  mado::midiEnable(midiEnabled);
  mode = requested;
  return true;
}
void Engine::background() {
  auto v = revision.load();
  if (!program || !mado::render())
    return;
  if (published.load()) {
    ++stats.dropped;
    return;
  }
  memcpy(rgb, mado::front(), sizeof rgb);
  rendered = v;
  published.store(1);
}
void Engine::nack(Packet &p, unsigned reason) {
  ++stats.errors;
  fault();
  p.start(6, tx++, session);
  p.b[32] = reason;
  p.put(36, expected);
  p.seal();
}
void Engine::result(Packet &p, const mado::Block &block, uint64_t first) {
  p.start(3, tx++, session);
  p.put(8, first);
  p.b[20] = 1u << mode;
  p.b[30] = 255;
  p.put(22, uint16_t(block.messages));
  memcpy(p.b + 544, block.sent, block.messages * 16);
  if (published.load()) {
    if (rendered != revision.load())
      published.store(0);
    else {
      p.b[20] |= 16;
      p.put(24, frame);
      p.put(28, uint16_t(tile));
      memcpy(p.b + 32, rgb + tile * 256, 512);
      if (++tile == 8) {
        tile = 0;
        ++frame;
        published.store(0);
      }
    }
  }
  p.seal();
}
void Engine::tick(const Packet *rx, Packet &reply, const float in[16][2],
                  float out[16][2]) {
  memset(out, 0, 128);
  const auto now = mado::epoch();
  if (!rx) {
    if (!linked) {
      reply.start(9, tx++, session);
      reply.seal();
      return;
    }
    ++stats.missing;
    if (++staleSlices >= 2)
      return nack(reply, 2);
    // Discard any pending edge after a lost slice and require explicit re-arm.
    silence();
    memset(pending, 0, sizeof pending);
  } else {
    auto &p = *rx;
    if (p.get(1020) != crc(p.b, 1020))
      return nack(reply, 1);
    if (memcmp(p.b, "ZM\1", 3))
      return nack(reply, 4);
    auto seq = p.get(4), e = p.get(16);
    auto kind = p.b[3];
    if (known && session == e && seq == expected - 1) {
      if (memcmp(&lastRx, rx, sizeof lastRx))
        return nack(reply, 2);
      ++stats.duplicates;
      if (linked && kind == 2) {
        // An ignored duplicate still costs one observation deadline.
        if (++staleSlices >= 2)
          return nack(reply, 2);
        // Advance the codec and consume pending work once, without replaying
        // edges or fabricating a falling edge from an empty observation.
        auto &mv = pending[2].slice.mv;
        for (auto &sample : mv)
          memcpy(sample, pending[1].slice.mv[15], sizeof sample);
        return advance(reply, in, out);
      }
      reply.start(9, tx++, session);
      reply.seal();
      return;
    }
    lastRx = p;
    if (kind == 1) {
      if ((known && session == e) || !program || p.get<uint64_t>(8) ||
          p.get<uint16_t>(20) != 1 || !zero(p.b + 22, 8) ||
          p.get<uint16_t>(32) || p.get<uint16_t>(34) != 1 ||
          !zero(p.b + 40, 980))
        return nack(reply, 4);
      fault();
      mado::reset();
      samples.resetAudio();
      session = e;
      known = linked = true;
      expected = seq + 1;
      reply.start(1, tx++, session);
      reply.b[30] = 255;
      reply.b[34] = 1;
      reply.seal();
      return;
    }
    if (!known || e != session)
      return nack(reply, 3);
    if (seq != expected)
      return nack(reply, 2);
    ++expected;
    if (kind == 6 && (p.get<uint64_t>(8) || p.get(20) != 1 ||
                      p.get<uint64_t>(24) || p.b[32] < 1 || p.b[32] > 6 ||
                      !zero(p.b + 33, 3) || !zero(p.b + 40, 980)))
      return nack(reply, 4);
    if (kind == 4 || kind == 5 || kind == 6) {
      fault();
      reply.start(9, tx++, session);
      reply.seal();
      return;
    }
    if (!linked || !program)
      return nack(reply, 6);
    auto count = p.get<uint16_t>(22), flags = p.get<uint16_t>(20);
    if (kind != 2 || count > 29 || !(flags == 1 || flags == 2 || flags == 4) ||
        !zero(p.b + 24, 6) || !zero(p.b + 544 + 16 * count, 476 - 16 * count))
      return nack(reply, 4);
    const auto first = p.get<uint64_t>(8);
    if (first < now + 16 || first > now + 48)
      return nack(reply, 2);
    int skew = int(first - now) - 32;
    if (!window)
      initialSkew = skew;
    if (++window == 128) {
      stats.drift = skew - initialSkew;
      window = 0;
      ++stats.windows;
    }
    // Align the entire capture at the fixed lead. Preserve sample offsets and
    // order.
    auto &ahead = pending[2];
    memcpy(ahead.slice.mv, p.b + 32, 512);
    ahead.count = count;
    ahead.route = flags;
    for (unsigned j = 0; j < count; ++j) {
      auto event = p.get<zm1_event>(544 + 16 * j);
      if (event.sample < first || event.sample >= first + 16 ||
          (j &&
           (event.sample - first < ahead.events[j - 1].sample - now - 32 ||
            (event.sample - first == ahead.events[j - 1].sample - now - 32 &&
             event.ordinal <= ahead.events[j - 1].ordinal))))
        return nack(reply, 4);
      event.sample = now + 32 + (event.sample - first);
      ahead.events[j] = event;
    }
    staleSlices = 0;
  }
  advance(reply, in, out);
}
void Engine::advance(Packet &reply, const float in[16][2], float out[16][2]) {
  const auto now = mado::epoch();
  auto &input = pending[0];
  input.slice.first = now;
  memcpy(input.slice.stereo, in, 128);
  bool panic = false;
  for (unsigned j = 0; j < input.count; ++j) {
    auto event = input.events[j];
    if (program->rawMidiSend && !midiEnabled && event.type >= ZM_ON &&
        event.type != ZM_PANIC && event.type != ZM_STOP) {
      if (!validMidi(event))
        return nack(reply, 4);
      continue;
    }
    if (mado::enqueue(event) != mado::OK)
      return nack(reply, 4);
    if (event.type == ZM_PANIC || event.type == ZM_STOP)
      panic = true;
    // Require a local two-push gesture and an explicit route. Flags alone never
    // enable sound.
    if (event.channel == 0 && (event.type == ZM_DOWN || event.type == ZM_UP))
      confirm = event.type == ZM_DOWN;
    if (!panic && midiConfirm && event.channel == 0 && event.type == ZM_DOWN) {
      if (mode != mado::Thru) {
        midiEnabled = true;
        mado::midiEnable(true);
      }
      confirm = midiConfirm = false;
    } else if (!panic && confirm && event.channel == 1 &&
               event.type == ZM_DOWN) {
      choose(input.route == 4   ? mado::Engine
             : input.route == 2 ? mado::Mix
                                : mado::Thru,
             .5f, true, false);
      confirm = midiConfirm = false;
    } else if (event.channel == 1 &&
               (event.type == ZM_DOWN || event.type == ZM_UP)) {
      midiConfirm = event.type == ZM_DOWN;
    }
  }
  samples.boundary(program->metadata[6]);
  mado::Block block;
  auto status = mado::audio(input.slice, block);
  if (status == mado::QUEUE)
    ++stats.overruns;
  if (status == mado::ASSET)
    ++stats.assets;
  else if (status != mado::OK)
    return nack(reply, 6);
  if (panic) {
    mode = mado::Thru;
    gain = 0;
    relay = false;
    midiEnabled = confirm = midiConfirm = false;
  }
  if (mode != mado::Thru && !relay)
    relay = true;
  else
    for (unsigned i = 0; i < 16; ++i) {
      if (mode == mado::Thru) {
        if (gain)
          --gain;
      } else if (gain < 240)
        ++gain;
      for (unsigned c = 0; c < 2; ++c)
        out[i][c] = block.stereo[i][c] * (gain / 240.f);
    }
  if (!gain && mode == mado::Thru)
    relay = false;
  result(reply, block, now);
  pending[0] = pending[1];
  pending[1] = pending[2];
  pending[2] = {};
}
} // namespace engine
