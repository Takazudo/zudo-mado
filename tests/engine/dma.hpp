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
