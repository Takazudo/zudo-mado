#include "service.hpp"
#include "boot.hpp"
#include <cassert>
#include <cstdio>
#include <cstring>
#include <initializer_list>
#include <limits>
using namespace controller;
static Packet readPacket(const char *path) {
  Packet p;
  auto f = fopen(path, "rb");
  assert(f);
  assert(fread(&p, 1, 1024, f) == 1024);
  fclose(f);
  return p;
}
static uint32_t spread(int16_t code) {
  uint32_t bits = 0;
  for (int i = 0; i < 16; i++)
    bits |= uint32_t((code >> i) & 1) << (2 * i);
  return bits;
}
static void adcTest() {
  Adc a{};
  uint32_t raw[128]{};
  Packet p;
  p.sample = 112;
  p.epoch = 3;
  p.sequence = 7;
  for (int i = 0; i < 16; i++)
    raw[8 * i] = spread(-1672) | (spread(3277) << 1);
  raw[9] = spread(6554);
  assert(a.capture(p, raw, 128));
  assert(p.count == 2 && p.events[1].sample == 114);
  p.seal();
  Packet gold = readPacket("sensor");
  assert(!memcmp(&gold, &p, 1024));
  uint16_t words[512];
  p.words(words);
  assert(words[0] == 0x5a4d);
  gold.receive(words);
  assert(!memcmp(&gold, &p, 1024));
  assert(!a.capture(p, raw, 192) && a.overflow == 64);
  assert(!a.capture(p, raw, 120) && a.overflow == 72);
  for (unsigned i = 0; i < 128; i++)
    raw[i] = (i / 8) % 2 ? 0 : 0x3fffffffu;
  p = {};
  assert(!a.capture(p, raw, 128) && !p.count && p.type == 4);
}
static void panelTest() {
  Panel panel{};
  panel.enabled[0] = panel.enabled[100] = true;
  panel.boot(100);
  assert(panel.mode == Panel::Gallery && panel.cursor == 100);
  Packet p;
  uint32_t t = 0;
  auto scan = [&](int x) {
    for (int i = 0; i < 3; i++)
      assert(panel.scan(p, x, t++));
  };
  assert(panel.scan(p, 1, t++));
  scan(0);
  scan(1);
  scan(3);
  assert(panel.cursor == 0 && panel.encoder[0].total == 1);
  scan(7);
  scan(3);
  assert(panel.mode == Panel::Play && panel.selected == 0);
  scan(3 + 16);
  scan(3 + 24);
  assert(panel.encoder[1].total == -1 && p.events[0].a == -1);
  scan(7 + 24);
  t += 801;
  scan(7 + 24);
  scan(3 + 24);
  assert(panel.mode == Panel::Menu);
  scan(63);
  assert(!panel.scan(p, 63, t + 501));
  assert(panel.mode == Panel::Panic);
}
static void linkTest() {
  Link l;
  uint32_t seq = 0;
  Link timeout{};
  for (unsigned n = 0; n < 12000; n++) {
    assert(!timeout.exhausted());
    auto req = timeout.greeting(seq);
    assert(req.sequence == n % 3000 && req.epoch == n / 3000 + 1);
  }
  assert(timeout.exhausted() && !timeout.ready);
  auto first = l.greeting(seq);
  auto second = l.greeting(seq);
  assert(first.epoch == second.epoch && second.sequence == 1 &&
         second.type == 9 && !second.caps);
  first.sequence = 42;
  first.zero[0] = 1;
  first.seal();
  assert(!l.acceptHello(first));
  first = l.greeting(seq);
  first.sequence = 42;
  first.seal();
  assert(l.acceptHello(first) && l.expected == 43);
  Packet idle{};
  idle.type = 9;
  idle.epoch = l.epoch;
  idle.caps = 0;
  for (unsigned n = 0; n < 5; n++) {
    idle.sequence = 43 + n;
    idle.seal();
    assert(l.result(idle) == (n < 4));
  }
  assert(!l.ready && l.error == Sequence);
  Message quiet;
  assert(!l.midi.pop(quiet));
  auto another = l.greeting(seq);
  assert(first.epoch != another.epoch && !l.acceptHello(first));
  Packet p = readPacket("result");
  l.hello(3, 7, 112);
  assert(l.result(p));
  assert(!l.result(p) && l.ready);
  assert(!l.display.front);
  p.sequence++;
  p.tile++;
  p.sample += 16;
  assert(!l.result(p) && l.error == Crc && !l.ready && !l.display.tiles);
  l.hello(7, 41, 0);
  p.epoch = 7;
  p.seal();
  assert(!l.result(p) && l.error == Sequence);
  p = l.nack(42);
  Packet gold = readPacket("nack");
  assert(!memcmp(&p, &gold, sizeof p));
  l.hello(3, 7, 112);
  p = readPacket("result");
  assert(l.result(p));
  p.sequence++;
  p.sample += 16;
  p.tile = 2;
  p.seal();
  assert(!l.result(p) && l.error == Format);
  l.hello(3, 7, 90);
  p = readPacket("result");
  assert(!l.result(p) && l.error == State);
  l.hello(3, 0xffffffff, 0);
  p = {};
  p.type = 3;
  p.epoch = 3;
  for (unsigned i = 0; i < 128; i++) {
    p.sequence = i - 1;
    p.sample = i * 16 + (i == 127 ? 1 : 0);
    p.seal();
    assert(l.result(p));
  }
  assert(l.drift == 1 && l.next == 2049);
}
static void stress() {
  Link l{};
  l.hello(3, 0, 0);
  l.midi.enabled = true;
  MidiIn in{};
  uint32_t messages = 0;
  for (unsigned i = 0; i < 3000; i++) {
    Packet p{}, events{};
    p.type = 3;
    p.epoch = 3;
    p.sequence = i;
    p.sample = 16 * i;
    events.sample = p.sample;
    if (i % 100 < 8) {
      p.flags = 17;
      p.id = i / 100;
      p.tile = i % 100;
      p.mv[0][0] = int16_t(0xf800);
      p.mv[0][1] = 0x7e0;
      p.mv[0][2] = 31;
    }
    // 3125 timestamped bytes over one second of 30 Hz LED traffic.
    for (unsigned b = (i * 3125) / 3000; b < ((i + 1) * 3125) / 3000; b++) {
      uint8_t bytes[3] = {0x90, 55, 0};
      assert(in.byte(events, p.sample + 3, bytes[b % 3]));
      if (events.count) {
        assert(events.events[0].type == ZM_OFF &&
               events.events[0].sample == p.sample + 3);
        messages++;
        events.count = 0;
      }
    }
    p.seal();
    assert(l.result(p));
    if (i == 7)
      assert(l.display.rgb(0, 0, 4) == 9 && l.display.rgb(0, 1, 4) == 36 &&
             l.display.rgb(0, 2, 4) == 18);
  }
  assert(messages == 1041 && l.display.received == 30 && !l.display.dropped);
  for (int i = 0; i < 100; i++)
    assert(l.midi.push({0, ZM_CC, 0, 12, int16_t(i), 0}));
  assert(l.midi.count == 1 && l.midi.queue[0].bytes[2] == 99);
  for (int i = 0; i < 95; i++)
    assert(l.midi.push({0, ZM_ON, 1, int16_t(i), 127, 0}));
  for (int i = 0; i < 32; i++)
    assert(l.midi.push({0, ZM_OFF, 2, int16_t(i), 0, 0}));
  Message m;
  assert(l.midi.pop(m) && m.release);
  assert(l.midi.push({0, ZM_OFF, 2, 40, 0, 0}));
  assert(!l.midi.push({0, ZM_OFF, 2, 41, 0, 0}) && l.midi.dropped == 1);
  for (int i = 0; i < 64; i++)
    assert(l.midi.pop(m) && m.release);
  assert(!l.midi.pop(m));
  Packet events;
  for (auto b : {0x90, 60, 0xf8, 100, 61, 0})
    assert(in.byte(events, 5, b));
  assert(events.count == 3 && events.events[0].type == ZM_OFF &&
         events.events[1].type == ZM_TICK && events.events[2].type == ZM_ON);
}
static void bootTest() {
  loader::Boot os;
  loader::Record a{9, 1, 1, 0, true}, b{10, 2, 2, 1, true};
  os.reset(a, true, true);
  assert(os.recovery && os.thru);
  os.reset(a, false, false);
  assert(!os.agree(a));
  os.reset(a, false, true);
  assert(!os.stage(b, true, false, 0));
  assert(os.stage(b, true, true, UINT32_MAX - 4));
  os.tick(4996);
  assert(!os.trial.valid && os.committed.bank == 0);
  assert(os.stage(b, true, true, 0));
  assert(!os.healthy(b, a, 1, nullptr));
  assert(os.stage(b, true, true, 0));
  assert(!os.healthy(b, b, 1, [](auto) { return false; }));
  assert(os.committed.generation == 9 && os.muted);
  assert(os.stage(b, true, true, 0));
  assert(os.healthy(b, b, 1, [](auto) { return true; }));
  assert(!os.agree(a) && os.agree(b) && os.thru);
  auto f = fopen("cdc", "rb");
  assert(f);
  loader::Decoder decoder;
  int b0, frames = 0;
  while ((b0 = fgetc(f)) != EOF) {
    int n = decoder.byte(b0);
    assert(n >= 0);
    if (n) {
      frames++;
      decoder.reset();
    }
  }
  fclose(f);
  assert(frames == 5 && decoder.count == 0);
  for (int i = 0; i < 16; i++)
    decoder.byte(i == 0    ? 'Z'
                 : i == 1  ? 'M'
                 : i == 2  ? 1
                 : i == 3  ? 4
                 : i == 13 ? 5
                           : 0);
  assert(decoder.poisoned && decoder.byte(0) < 0);
}
int main() {
  adcTest();
  panelTest();
  linkTest();
  stress();
  bootTest();
  printf("host sizes Packet=%zu Link=%zu Panel=%zu ADC=%zu\n", sizeof(Packet),
         sizeof(Link), sizeof(Panel), sizeof(Adc));
}
