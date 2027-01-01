#pragma once
#include <initializer_list>
#include <memory>

#if defined(WITH_ENGINE) && __has_include("bridge.hpp")
#include "bridge.hpp"
struct QueuedBus : engine::Bus {
  engine::Bank banks[8][2]{};
  engine::Samples samples{banks};
  engine::Engine dsp{samples};
  engine::Transfer transfer{dsp, engine::markerImage};
  engine::Endpoint endpoint{dsp, transfer};
  engine::Packet rx{}, tx{};
  engine::Bridge bridge{*this, endpoint, rx, tx};
  bool init() override { return true; }
  bool start(engine::Packet &out, engine::Packet &in) override {
    assert(&out == &tx && &in == &rx &&
           out.get(1020) == engine::crc(out.b, 1020));
    return true;
  }
  void relay(bool active) override { assert(!active); }
  QueuedBus() {
    assert(dsp.boot(engine::monitorImage));
    bridge.start();
  }
  Packet exchange(const Packet &sent, unsigned n, unsigned frames,
                  unsigned phase, unsigned delay) {
    Packet reply;
    memcpy(static_cast<void *>(&reply), tx.b, sizeof reply);
    memcpy(rx.b, &sent, sizeof sent);
    bridge.complete(true);
    if (frames == 16 || (n & 1) == phase) {
      float in[16][2]{}, out[16][2]{};
      for (unsigned i = 0; i < frames; i += 16)
        bridge.slice(in, out, dsp.stats);
    }
    if (n >= delay)
      bridge.service(n / 3);
    assert(!endpoint.active() && !dsp.stats.overruns);
    return reply;
  }
};

static bool startup(unsigned frames, unsigned phase, unsigned delay,
                    unsigned fault) {
  auto peer = std::make_unique<QueuedBus>();
  controller::Stream stream;
  Link rp;
  stream.control(rp);
  unsigned nacks = 0, greetings = 0, stale = 0, gap = 0;
  for (unsigned n = 0; n < 600; n++) {
    if (!stream.prepared)
      break;
    stream.launched();
    const unsigned active = stream.active;
    auto &sent = stream.tx[active];
    if (sent.type == 6) {
      ++nacks;
      assert(n == fault + 2 && sent.epoch == 1 &&
             sent.mv[0][0] == controller::Crc);
    }
    if (sent.type == 1) {
      ++greetings;
      assert(sent.epoch == greetings && !sent.sequence);
      if (greetings == 2)
        assert(n == fault + 3);
    }
    auto reply = peer->exchange(sent, n, frames, phase, delay);
    const auto &prev = stream.rx[active ^ 1];
    bool old = stream.hasReply && !rp.ready && prev.epoch == 1 &&
               rp.epoch == 2 && prev.type == 3;
    bool between =
        stream.hasReply && rp.ready && rp.slices == 1 && prev.type == 9;
    const auto sample = rp.next;
    const bool wasReady = rp.ready;
    stream.consume(rp);
    if (fault && n == fault + 1)
      assert(!rp.ready && rp.error == controller::Crc);
    if (frames == 32 && phase == 0 && delay == 3) {
      if (n == 7)
        assert(!wasReady && rp.ready && prev.type == 1);
      if (n == 11)
        assert(prev.type == 3 && rp.slices == 1 && !prev.sample);
      if (n == 12)
        assert(between && rp.next == 16);
      if (n == 13)
        assert(prev.type == 3 && rp.slices == 2 && prev.sample == 16);
    }
    if (frames == 16 && fault == 80 && n == 84)
      assert(old);
    if (rp.error != controller::Ok &&
        !(fault && n == fault + 1 && rp.error == controller::Crc)) {
      fprintf(stderr,
              "frames=%u phase=%u delay=%u fault=%u at=%u epoch=%u rx=%u/%u "
              "slices=%u priming=%u error=%u\n",
              frames, phase, delay, fault, n, rp.epoch, prev.epoch, prev.type,
              rp.slices, rp.priming, unsigned(rp.error));
      return false;
    }
    if (old) {
      ++stale;
      assert(!rp.ready && rp.next == sample);
    }
    if (between) {
      ++gap;
      assert(rp.ready && rp.next == sample);
    }
    if (!rp.ready) {
      stream.control(rp);
    } else {
      auto &out = stream.sensor(rp);
      out.mv[0][0] = int16_t(n);
      stream.finish(rp, true);
    }
    if (fault && n == fault)
      reply.checksum ^= 1;
    stream.rx[active] = reply;
    stream.accumulated = controller::crc(&reply, sizeof reply);
    if (rp.ready && rp.slices == 300) {
      assert(rp.next == 4800 && !rp.drift && !peer->dsp.stats.missing &&
             !peer->dsp.stats.errors);
      assert(nacks == (fault ? 1u : 0u) && greetings == nacks + 1);
      assert(gap == (frames == 32 ? greetings : 0u));
      if (fault)
        assert(stale);
      return true;
    }
  }
  return false;
}
static void immediate(unsigned frames, unsigned phase, unsigned delay) {
  auto peer = std::make_unique<QueuedBus>();
  Link rp;
  uint32_t seq = 0;
  unsigned polls = 0;
  for (unsigned n = 0; n < 450 && rp.slices < 300; n++) {
    Packet tx;
    if (rp.ready) {
      tx.epoch = rp.epoch;
      tx.sequence = seq++;
      tx.sample = rp.reserveSensor();
    } else
      tx = rp.greeting(seq);
    tx.seal();
    auto response = peer->exchange(tx, n, frames, phase, delay);
    if (!rp.ready)
      rp.acceptHello(response);
    else {
      if (response.type == 9) {
        ++polls;
        assert(!rp.slices);
      }
      assert(rp.result(response));
    }
    assert(rp.error == controller::Ok && rp.epoch == 1);
  }
  assert(polls <= 4 && rp.slices == 300 && rp.next == 4800 && !rp.drift);
}
static void bridgeMatrix() {
  unsigned failures = 0;
  for (unsigned frames : {16u, 32u})
    for (unsigned phase = 0; phase < frames / 16; phase++) {
      for (unsigned delay : {0u, 3u, 5u, 17u, 31u, 91u}) {
        immediate(frames, phase, delay);
        failures += !startup(frames, phase, delay, 0);
      }
      for (unsigned fault = 80; fault < 86; fault++)
        failures += !startup(frames, phase, 3, fault);
    }
  assert(!failures);
  puts("Bridge: immediate and pipelined 16/32 frames, both phases, six service "
       "delays and six CRC "
       "placements, 300 results per run");
}
#endif
