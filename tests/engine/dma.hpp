#pragma once
#include "../../firmware/engine/bridge.hpp"

struct SyntheticBus : engine::Bus {
  unsigned starts = 0, inits = 0;
  bool high = false, failStart = false, failInit = false;
  bool init() override {
    ++inits;
    return !failInit;
  }
  bool start(Packet &tx, Packet &) override {
    ++starts;
    assert(tx.get(1020) == crc(tx.b, 1020));
    return !failStart;
  }
  void relay(bool active) override { high = active; }
};

void dmaRecovery(unsigned block) {
  Rig a;
  assert(a.e.boot(markerImage));
  SyntheticBus bus;
  Packet rx{}, tx{};
  Bridge dma(bus, a.endpoint, rx, tx);
  bus.failStart = true;
  dma.start();
  assert(bus.starts == 1 && !bus.high);
  bus.failStart = false;
  dma.service(0);
  assert(bus.starts == 2 && bus.inits == 2 && tx.b[3] == 9);
  unsigned calls = 0;
  auto exchange = [&]() {
    rx.seal();
    const auto result = tx;
    dma.complete(true);
    if (++calls % (block / 16) == 0)
      for (unsigned k = 0; k < block; k += 16)
        dma.slice(a.in, a.out, a.e.stats);
    if (calls >= 31)
      dma.service(calls / 3);
    return result;
  };
  for (unsigned epoch : {7, 8, 9}) {
    unsigned seq = 0, replies = 0, poll = 0;
    uint64_t first = 32;
    bool ready = false;
    for (unsigned i = 0; i < 360 && replies < 300; ++i) {
      rx.start(ready ? 2 : seq ? 9 : 1, seq, epoch);
      if (!seq)
        rx.b[34] = 1;
      if (ready) {
        rx.put(8, first);
        first += 16;
      }
      ++seq;
      auto result = exchange();
      if (!ready) {
        if (result.b[3] == 9)
          continue;
        assert(result.b[3] == 1 && result.get(16) == epoch);
        if (epoch == 7)
          assert(i >= 31);
        ready = true;
        assert(!bus.high && a.e.choose(mado::Engine, 1, true, false));
      } else if (result.b[3] == 9) {
        assert(!replies && ++poll <= 4);
      } else {
        assert(result.b[3] == 3 && result.get(16) == epoch);
        assert(result.get<uint64_t>(8) == 16 * replies);
        ++replies;
      }
    }
    assert(replies == 300 && bus.high && !a.e.stats.missing);
    if (epoch == 9)
      break;
    auto starts = bus.starts;
    if (epoch == 7) {
      dma.complete(false);
    } else {
      bus.failStart = true;
      dma.complete(true);
      bus.failStart = false;
      ++starts;
    }
    assert(!bus.high);
    dma.slice(a.in, a.out, a.e.stats);
    assert(!a.out[0][0] && !a.out[15][1]);
    dma.service(1000);
    assert(bus.starts == starts + 1 && !a.e.linked && !bus.high);
    assert(tx.b[3] == 9 && !tx.get(16));
    calls = 400;
    for (unsigned i = 0; i < 4; ++i) {
      rx.start(i ? 2 : 1, i, epoch);
      if (!i)
        rx.b[34] = 1;
      assert(exchange().b[3] == 9 && !bus.high && !a.e.linked);
    }
  }
  dma.complete(false);
  bus.failInit = true;
  unsigned attempts = bus.inits;
  for (unsigned i = 0; i < 64; ++i)
    dma.service(2000 + i);
  assert(bus.inits == attempts + 3 && !bus.high && !a.e.linked);
}

void sensorFreshness(unsigned block) {
  Rig a;
  a.hello();
  assert(a.e.choose(mado::Engine, 1, true, false));
  a.steps(32);
  assert(a.e.relay && a.out[15][0] > .39f);
  // A queued press must not survive expiry or be replayed by the duplicate.
  a.sensor();
  a.p.b[22] = 1;
  a.p.put(544, zm1_event{a.p.get<uint64_t>(8), ZM_DOWN, 0, 0, 0, 0});
  a.tick();
  SyntheticBus bus;
  Packet rx = a.p, tx{};
  Bridge dma(bus, a.endpoint, rx, tx);
  dma.start();
  const unsigned slices = block / 16;
  for (unsigned n = 0; n < 128; n += slices) {
    for (unsigned i = 0; i < slices; ++i)
      dma.complete(true);
    for (unsigned i = 0; i < slices; ++i) {
      dma.slice(a.in, a.out, a.e.stats);
      if (!n && !i) {
        assert(bus.high && a.e.linked && !a.e.stats.missing);
        continue;
      }
      assert(!bus.high && !a.e.relay && !a.e.linked);
      for (auto &pair : a.out)
        assert(pair[0] == 0 && pair[1] == 0);
    }
    dma.service(n / 3);
  }
  assert(a.e.stats.duplicates == 128 && !a.e.stats.missing);
  assert(!a.e.choose(mado::Engine, 1, true, false));
  a.sensor();
  a.p.seal();
  assert(a.endpoint.slice(&a.p, a.r, a.in, a.out) && a.r.b[3] == 6);
  a.p.start(1, 0, 8);
  a.p.b[34] = 1;
  a.p.seal();
  assert(!a.endpoint.slice(&a.p, a.r, a.in, a.out));
  a.endpoint.service(50);
  assert(a.endpoint.slice(nullptr, a.r, a.in, a.out) && a.r.b[3] == 1);
  assert(a.e.linked && !a.e.relay);
  for (unsigned i = 1; i < 5; ++i) {
    a.p.start(2, i, 8);
    a.p.put(8, mado::epoch() + 32);
    a.p.b[20] = 4;
    if (i == 1) {
      a.p.b[22] = 1;
      a.p.put(544, zm1_event{32, ZM_DOWN, 1, 0, 0, 0});
    }
    a.tick();
    assert(!a.e.relay);
  }
}

void mixedLoss(bool duplicateFirst) {
  Rig a;
  a.hello();
  a.steps(1);
  for (bool duplicate : {duplicateFirst, !duplicateFirst})
    a.e.tick(duplicate ? &a.p : nullptr, a.r, a.in, a.out);
  assert(!a.e.linked && a.e.stats.missing == 1 && a.e.stats.duplicates == 1);
  assert(a.r.b[3] == 6 && a.r.b[32] == 2);
}

void healthBoundary(Rig &a, unsigned block, const char *mode) {
  assert(a.t.phase == Transfer::Trial);
  assert(fread(&a.p, 1024, 1, stdin) == 1 && a.p.b[35] == 14);
  // ACTIVATE ran at tick 2. Build the response exactly 4999 ms later.
  constexpr unsigned before = 5001, deadline = 5002;
  assert(!a.endpoint.slice(&a.p, a.r, a.in, a.out));
  a.endpoint.service(before);
  assert(a.t.phase == Transfer::Trial);
  if (!strcmp(mode, "mailbox")) {
    a.t.watchdog(deadline);
    assert(a.endpoint.slice(nullptr, a.r, a.in, a.out));
    for (unsigned k = 16; k < block; k += 16) {
      Packet ignored{};
      assert(!a.endpoint.slice(nullptr, ignored, a.in, a.out));
    }
  } else {
    SyntheticBus bus;
    Packet rx{}, tx{};
    static uint32_t now;
    now = before;
    Bridge dma(bus, a.endpoint, rx, tx, [] { return now; });
    dma.start();
    for (unsigned n = 0; n < block; n += 16)
      dma.slice(a.in, a.out, a.e.stats);
    assert(!bus.high && a.t.phase == Transfer::Trial);
    if (!strcmp(mode, "queued"))
      dma.service(deadline);
    else if (!strcmp(mode, "arm"))
      now = deadline;
    else if (!strcmp(mode, "codec")) {
      // One ACTIVATE reply and one HEALTH request preceded this callback.
      for (unsigned n = 2 + block / 16; n < 14999; ++n)
        a.t.codecTick();
      assert(a.t.phase == Transfer::Trial);
      a.t.codecTick();
      assert(a.t.phase == Transfer::Rollback);
    } else if (!strcmp(mode, "generation"))
      ++a.t.generation;
    else if (!strcmp(mode, "committed"))
      assert(a.t.committed(1, true));
    else
      assert(!strcmp(mode, "valid"));
    rx.start(9, a.p.get(4) + 1, 7);
    rx.seal();
    dma.complete(true);
    a.r = tx;
  }
  assert(!a.e.relay && a.r.b[3] == 8 && a.r.get(36) == a.p.get(36));
  if (!strcmp(mode, "mailbox") || !strcmp(mode, "queued") ||
      !strcmp(mode, "arm") || !strcmp(mode, "codec"))
    assert(a.t.phase == Transfer::Rollback);
  assert(fwrite(&a.r, 1024, 1, stdout) == 1);
}
