#include "stream.hpp"
#include <cassert>
#include <cstdio>
#include <cstring>
#ifdef WITH_ENGINE
#include "catalog.hpp"
#include "transfer.hpp"
#endif
using controller::Link;
using controller::Packet;
#include "startup.hpp"

struct Peer {
#ifdef WITH_ENGINE
  engine::Bank banks[8][2]{};
  engine::Samples samples{banks};
  engine::Engine engine{samples};
  engine::Transfer transfer{engine, engine::markerImage};
  engine::Endpoint endpoint{engine, transfer};
  engine::Queue outgoing;
#else
  Packet pending{};
  bool waiting = false;
#endif
  Packet armed{};
  uint32_t session = 0, sequence = 400, exchanges = 0, sensors = 0;
  Peer() {
#ifdef WITH_ENGINE
    assert(engine.boot(engine::monitorImage));
#endif
    arm();
  }
  void arm() {
    armed = {};
    armed.type = 9;
    armed.caps = 0;
    armed.epoch = session;
#ifdef WITH_ENGINE
    engine::Packet next;
    if (outgoing.pop(next))
      memcpy(static_cast<void *>(&armed), next.b, 1024);
#else
    if (waiting) {
      armed = pending;
      waiting = false;
    }
#endif
    session = armed.epoch;
    armed.sequence = sequence++;
    armed.seal();
  }
#ifdef WITH_ENGINE
  void control() {
    engine::Packet request, response;
    while (fread(request.b, 1, 1024, stdin) == 1024) {
      auto returned = armed;
      arm();
      float in[16][2]{}, out[16][2]{};
      if (endpoint.slice(&request, response, in, out))
        assert(outgoing.push(response));
      if (exchanges >= 3)
        endpoint.service(exchanges / 3);
      assert(!endpoint.active() && !engine.stats.errors);
      ++exchanges;
      assert(fwrite(&returned, 1, 1024, stdout) == 1024);
    }
  }
#endif
  Packet exchange(Packet sent) {
    sent.seal();
    uint16_t words[512];
    sent.words(words);
    Packet wire;
    wire.receive(words);
    auto returned = armed;
    // seed.cpp re-arms DMA before the codec callback consumes this request.
    arm();
    if (!exchanges)
      assert(wire.type == 1 && wire.sequence == 0);
    else if (wire.type == 2) {
      assert(wire.sample == 32 + 16 * sensors);
      ++sensors;
    } else
      assert(wire.type == 9 && wire.flags == 1 && !wire.caps);
    assert(wire.sequence == exchanges && wire.epoch == 1);
#ifdef WITH_ENGINE
    engine::Packet input, response;
    memcpy(input.b, &wire, 1024);
    float in[16][2]{}, out[16][2]{};
    if (endpoint.slice(&input, response, in, out)) {
      assert(response.b[3] == 1 || response.b[3] == 3);
      assert(outgoing.push(response));
    }
    if (exchanges >= 3)
      endpoint.service(exchanges / 3);
    assert(!endpoint.active() && !engine.stats.errors);
#else
    if (exchanges == 4) {
      pending = {};
      pending.type = 1;
      pending.mv[0][1] = 1;
      pending.epoch = wire.epoch;
      waiting = true;
    } else if (wire.type == 2) {
      pending = {};
      pending.type = 3;
      pending.sample = wire.sample - 32;
      pending.epoch = wire.epoch;
      waiting = true;
    }
#endif
    ++exchanges;
    return returned;
  }
};

static void pipelined() {
  static Peer e;
  controller::Stream stream;
  Link rp;
  stream.control(rp);
  unsigned priming = 0;
  for (unsigned n = 0; n < 311; n++) {
    assert(stream.prepared);
    stream.launched();
    unsigned active = stream.active;
    const auto sending = stream.tx[active];
    assert(sending.checksum == controller::crc(&sending, 1020));
    auto reply = e.exchange(sending);
    bool ready = rp.ready;
    // The active receive slot is unavailable until the next completion.
    memset(static_cast<void *>(&stream.rx[active]), 0xcc, 1024);
    stream.consume(rp);
    assert(rp.error == controller::Ok);
    if (rp.ready) {
      if (!ready)
        assert(n == 7 && rp.expected == 407);
      else if (!rp.slices)
        ++priming;
      auto &tx = stream.sensor(rp);
      tx.mv[0][0] = int16_t(n);
      stream.finish(rp, true);
    } else
      stream.control(rp);
    assert(!memcmp(&sending, &stream.tx[active], 1024));
    stream.rx[active] = reply;
    stream.accumulated = controller::crc(&reply, 1024);
    assert(stream.accumulated == Link::residue);
  }
  assert(priming == 3 && rp.slices == 300 && rp.next == 4800 && !rp.drift);
  stream.launched();
  stream.accumulated ^= 1;
  stream.consume(rp);
  assert(!rp.ready && rp.error == controller::Crc);
  puts("DMA overlap: extra POLL 7, 300 RESULT, CRC fault under THRU");
}
int main(int argc, char **) {
  static Peer e;
#ifdef WITH_ENGINE
  if (argc == 2) {
    e.control();
    return 0;
  }
#else
  assert(argc == 1);
#endif
  Link rp;
  uint32_t seq = 0;
  for (int n = 0; n < 8 && !rp.ready; n++) {
    auto tx = rp.greeting(seq);
    auto rx = e.exchange(tx);
    rp.acceptHello(rx);
    assert(rp.error == controller::Ok);
  }
  assert(rp.ready && seq == 7 && rp.expected == 407);
  for (unsigned i = 0; i < 302; i++) {
    Packet tx;
    tx.sequence = seq++;
    tx.epoch = rp.epoch;
    tx.sample = rp.reserveSensor();
    tx.mv[0][0] = int16_t(i);
    auto rx = e.exchange(tx);
    assert(rp.result(rx));
    if (i < 2)
      assert(!rp.slices && !rp.next && rx.type == 9);
    else
      assert(rx.type == 3 && rx.sample == (i - 2) * 16);
  }
  assert(rp.slices == 300 && rp.next == 4800 && rp.drift == 0);
#ifdef WITH_ENGINE
  assert(e.engine.stats.windows == 2 && e.engine.stats.drift == 0 &&
         rp.display.received >= 2);
#endif
  pipelined();
#if defined(WITH_ENGINE) && __has_include("bridge.hpp")
  bridgeMatrix();
#endif
  printf("HELLO 0, POLL 1..6, delayed HELLO 406, POLL 407..408, 300 RESULT, "
         "lead 32, THRU\n");
}
