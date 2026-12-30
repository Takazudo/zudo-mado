#include "catalog.hpp"
#include "transfer.hpp"
#include <cassert>
#include <cmath>
#include <cstdio>
#include <vector>

using namespace engine;
static Bank banks[8][2];
struct Memory : Media {
  std::vector<uint8_t> data;
  bool slow = false;
  unsigned reads = 0;
  bool open(const char *path, uint32_t &size) override {
    assert(!strcmp(path, "/MADO/SAMPLES/marker.wav"));
    size = data.size();
    return true;
  }
  bool read(uint32_t pos, void *dest, unsigned count) override {
    ++reads;
    assert(pos <= data.size() && count <= data.size() - pos);
    if (slow && count > 16)
      return false;
    memcpy(dest, data.data() + pos, count);
    return true;
  }
  void close() override {}
  template <class T> void put(unsigned pos, T v) {
    memcpy(data.data() + pos, &v, sizeof v);
  }
  void wave(uint32_t rate = 48000, unsigned channels = 2,
            unsigned length = 2048) {
    unsigned size = length * 2 * channels;
    data.assign(54 + size, 0);
    memcpy(data.data(), "RIFF", 4);
    put(4, size + 46);
    memcpy(data.data() + 8, "WAVEJUNK", 8);
    put(16, 1u);
    memcpy(data.data() + 22, "fmt ", 4);
    put(26, 16u);
    put(30, uint16_t(1));
    put(32, uint16_t(channels));
    put(34, rate);
    put(38, rate * 2 * channels);
    put(42, uint16_t(2 * channels));
    put(44, uint16_t(16));
    memcpy(data.data() + 46, "data", 4);
    put(50, size);
    for (unsigned i = 0; i < length; ++i) {
      put(54 + i * channels * 2, int16_t(i ? 8192 : 16384));
      if (channels == 2)
        put(56 + i * channels * 2, int16_t(-8192));
    }
  }
};
struct Rig {
  Memory usb;
  Samples samples{banks};
  Engine e{samples};
  Transfer t{e, markerImage};
  Endpoint endpoint{e, t};
  float in[16][2]{}, out[16][2]{};
  Packet p{}, r{};
  unsigned seq = 0;
  Rig() {
    for (auto &pair : in) {
      pair[0] = .8f;
      pair[1] = -.4f;
    }
  }
  void hello(const Catalog &image = monitorImage) {
    assert(e.boot(image));
    p.start(1, seq++, 7);
    p.b[34] = 1;
    p.seal();
    assert(!endpoint.slice(&p, r, in, out));
    endpoint.service(0);
    assert(endpoint.slice(nullptr, r, in, out) && r.b[3] == 1 && e.linked &&
           !e.relay);
  }
  void sensor(int skew = 0) {
    p.start(2, seq++, 7);
    p.put(8, mado::epoch() + 32 + skew);
    p.b[30] = 255;
    for (unsigned i = 0; i < 16; ++i) {
      p.put(32 + 32 * i, int16_t(10000));
      p.put(34 + 32 * i, int16_t(-10000));
    }
  }
  void tick() {
    p.seal();
    e.tick(&p, r, in, out);
    assert(r.b[3] == 3 && r.get(1020) == crc(r.b, 1020));
  }
  void steps(unsigned n) {
    while (n--) {
      sensor();
      tick();
    }
  }
};
void audio() {
  Rig a;
  a.hello();
  assert(!a.e.choose(mado::Mix, .5, false, true));
  a.steps(1);
  a.e.background();
  assert(!a.e.relay && a.out[0][0] == 0);
  assert(a.e.choose(mado::Mix, .5, true, false));
  for (unsigned i = 0; i < 8; ++i) {
    a.steps(1);
    assert(a.r.b[20] == 18 && a.r.get<uint16_t>(28) == i);
    assert(!memcmp(a.r.b + 32, mado::front() + 256 * i, 512));
    if (!i)
      assert(a.out[15][0] == 0 && a.e.relay);
  }
  a.steps(10);
  assert(fabsf(a.out[15][0] - .6f) < .00001f &&
         fabsf(a.out[15][1] + .3f) < .00001f);
  assert(a.e.choose(mado::Engine, 1, true, false));
  a.steps(15);
  assert(fabsf(a.out[15][0] - .4f) < .00001f);
  assert(a.e.choose(mado::Thru, 0, false, false));
  a.steps(14);
  assert(a.e.relay);
  a.steps(1);
  assert(!a.e.relay && a.out[15][0] == 0);
  while (mado::epoch() < 127 * 16)
    a.steps(1);
  a.sensor(1);
  a.tick();
  assert(a.e.stats.windows == 1 && a.e.stats.drift == 1);
  a.sensor(17);
  a.p.seal();
  a.e.tick(&a.p, a.r, a.in, a.out);
  assert(a.r.b[3] == 6 && !a.e.linked);
  a.e.stats.profile(UINT32_MAX - 8, 1, 10);
  assert(a.e.stats.worstCycles == 10 && a.e.stats.overruns == 1);
}
void bridge(const char *path) {
  Rig a;
  auto *f = fopen(path, "rb");
  assert(f);
  Packet sensor, control;
  assert(fread(&sensor, 1024, 1, f) == 1 && fread(&control, 1024, 1, f) == 1);
  fclose(f);
  assert(a.e.boot(markerImage));
  a.p.start(1, 1, 3);
  a.p.b[34] = 1;
  a.p.seal();
  a.e.tick(&a.p, a.r, a.in, a.out);
  a.seq = 2;
  for (int i = 0; i < 5; ++i) {
    a.sensor();
    a.p.put(16, 3u);
    a.tick();
  }
  a.e.tick(&sensor, a.r, a.in, a.out);
  assert(a.r.b[3] == 3);
  a.e.tick(&sensor, a.r, a.in, a.out);
  assert(a.e.stats.duplicates == 1);
  sensor.b[50] ^= 1;
  a.e.tick(&sensor, a.r, a.in, a.out);
  assert(a.r.b[32] == 1 && !a.e.linked);
  a.e.session = 7;
  assert(a.t.exchange(control, a.r, 0) && a.r.b[35] == 16);
  control.b[49] ^= 1;
  control.seal();
  assert(!a.t.exchange(control, a.r, 0));
  Rig b;
  b.hello();
  b.steps(2);
  b.e.tick(nullptr, b.r, b.in, b.out);
  b.e.tick(nullptr, b.r, b.in, b.out);
  assert(!b.e.linked && b.e.stats.missing == 2);
  Rig c;
  c.hello();
  c.sensor();
  c.p.b[22] = 30;
  c.p.seal();
  c.e.tick(&c.p, c.r, c.in, c.out);
  assert(c.r.b[32] == 4);
}
void notes() {
  Rig a;
  a.hello(markerImage);
  a.e.choose(mado::Engine, 1, true, false);
  a.sensor();
  a.p.b[22] = 3;
  a.p.put(544, zm1_event{32, ZM_DOWN, 1, 0, 0, 0});
  a.p.put(560, zm1_event{32, ZM_DOWN, 0, 0, 0, 1});
  a.p.put(576, zm1_event{33, ZM_ON, 4, 64, 92, 2});
  a.tick();
  a.steps(2);
  assert(a.r.b[22] == 1 && a.r.b[552] == ZM_ON);
  a.e.unload();
  assert(!a.e.relay && !a.e.program);
  assert(a.e.boot(markerImage));
  zm1_slice slice{};
  mado::Block b;
  mado::audio(slice, b);
  assert(!b.held && b.messages == 1 && b.sent[0].type == ZM_OFF &&
         b.sent[0].a == 64);
}
void waves() {
  Memory m;
  Wave w;
  for (auto rate : {44100, 48000})
    for (auto ch : {1, 2}) {
      m.wave(rate, ch);
      assert(w.parse(m, m.data.size()) && w.channels == unsigned(ch) &&
             w.offset == 54);
    }
  char path[68];
  for (auto p : {"../evil.wav", "X.WAV", "a/b.wav", "bad.wav.exe", "x:y.wav",
                 "a\\b.wav", ".wav"})
    assert(!pathFor(p, path));
  for (auto pos : {0, 4, 8, 16, 26, 30, 32, 34, 38, 42, 44, 50}) {
    m.wave();
    m.put(pos, 0xffffffffu);
    assert(!w.parse(m, m.data.size()));
  }
  m.wave(48000, 1, 0);
  assert(!w.parse(m, m.data.size()));
  m.wave(48000, 1, 192001);
  assert(!w.parse(m, m.data.size()));
  m.wave(96000);
  assert(!w.parse(m, m.data.size()));
  Rig a;
  a.hello(markerImage);
  a.usb.wave();
  auto &s = a.samples;
  auto service = [&]() { s.service(a.usb, markerImage.slots, 1); };
  s.mount(false);
  service();
  assert(s.status == Samples::Unsupported && !a.usb.reads);
  s.detach(a.usb);
  s.mount(true);
  a.usb.slow = true;
  service();
  service();
  assert(s.errors == 1);
  a.steps(64);
  assert(a.e.stats.assets);
  s.detach(a.usb);
  s.mount(true);
  a.usb.slow = false;
  service();
  service();
  unsigned reads = a.usb.reads;
  a.steps(120);
  assert(a.usb.reads == reads);
  service();
  service();
  assert(s.status == Samples::Ready);
  assert(a.e.choose(mado::Engine, 1, true, false));
  a.steps(20);
  assert(a.out[15][0] == .25f && a.out[15][1] == -.25f);
  s.detach(a.usb);
  a.steps(1);
  assert(a.out[15][0] > 0 && a.out[15][0] < .25f);
  a.usb.wave(44100, 1);
  s.mount(true);
  service();
  service();
  service();
  a.steps(31);
  assert(a.out[15][0] == a.out[15][1] && a.out[15][0] > .24f);
}
void contention() {
  Queue q;
  Packet p{};
  for (unsigned n = 0; n < 100; n++) {
    for (unsigned k = 0; k < 4; k++) {
      p.start(2, n * 4 + k, 7);
      p.seal();
      assert(q.push(p));
    }
    assert(!q.push(p));
    for (unsigned k = 0; k < 4; k++) {
      assert(q.pop(p) && p.get(4) == n * 4 + k &&
             p.get(1020) == crc(p.b, 1020));
    }
    assert(!q.pop(p));
  }
  Rig a;
  a.hello();
  a.sensor();
  a.p.b[20] = 4;
  a.tick();
  a.steps(2);
  assert(!a.e.relay);
  a.sensor();
  a.p.b[20] = 4;
  a.p.b[22] = 2;
  auto first = a.p.get<uint64_t>(8);
  a.p.put(544, zm1_event{first, ZM_DOWN, 0, 0, 0, 0});
  a.p.put(560, zm1_event{first + 1, ZM_DOWN, 1, 0, 0, 1});
  a.tick();
  a.steps(2);
  assert(a.e.relay);
  a.steps(15);
  a.sensor();
  a.p.b[22] = 1;
  a.p.put(544, zm1_event{a.p.get<uint64_t>(8), ZM_PANIC, 0, 0, 0, 0});
  a.tick();
  a.steps(2);
  assert(!a.e.relay && a.out[15][0] == 0);
}
int main(int argc, char **argv) {
  assert(argc == 2);
  if (!strcmp(argv[1], "transfer") || !strcmp(argv[1], "commit") ||
      !strcmp(argv[1], "corrupt")) {
    Rig a;
    a.hello();
    while (fread(&a.p, 1024, 1, stdin) == 1) {
      assert(!a.endpoint.slice(&a.p, a.r, a.in, a.out));
      assert(!a.e.relay);
      Packet poll;
      poll.start(9, a.p.get(4) + 1, 7);
      poll.seal();
      assert(!a.endpoint.slice(&poll, a.r, a.in, a.out));
      a.endpoint.service(2);
      poll.start(9, a.p.get(4) + 2, 7);
      poll.seal();
      assert(a.endpoint.slice(&poll, a.r, a.in, a.out));
      assert(fwrite(&a.r, 1024, 1, stdout) == 1);
    }
    if (!strcmp(argv[1], "corrupt")) {
      assert(a.t.phase == Transfer::Rollback && a.e.program == &monitorImage &&
             !a.e.relay);
      return 0;
    }
    assert(a.t.phase == Transfer::Trial && !a.t.committed(2, true));
    if (!strcmp(argv[1], "commit")) {
      assert(!a.t.committed(1, false));
      assert(a.t.committed(1, true) && a.e.program == &markerImage &&
             a.t.generation == 1 && !a.e.relay);
      assert(!a.t.committed(1, true));
      return 0;
    }
    a.t.disconnect();
    a.t.watchdog(5001);
    assert(a.t.phase == Transfer::Trial);
    a.t.watchdog(5002);
    assert(a.t.phase == Transfer::Rollback && a.e.program == &monitorImage &&
           !a.e.relay);
    return 0;
  }
  contention();
  audio();
  bridge(argv[1]);
  notes();
  waves();
  puts("Host engine, F vectors, MIDI release, wave bounds, slow media, hotplug "
       "OK");
}
