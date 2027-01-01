#pragma once
#include "transfer.hpp"

namespace engine {
struct Bus {
  virtual bool init() = 0;
  virtual bool start(Packet &tx, Packet &rx) = 0;
  virtual void relay(bool active) = 0;
};

// One DMA producer and one codec consumer, reversed for the return path.
// Reinitialization runs in the foreground only while both paths are stopped.
class Bridge {
public:
  Bridge(Bus &b, Endpoint &e, Packet &receive, Packet &transmit,
         uint32_t (*clock)() = nullptr)
      : bus(b), endpoint(e), rx(receive), tx(transmit), clock(clock) {}
  void start() {
    if (!bus.init()) {
      fail();
      return;
    }
    stopped.store(false);
    arm();
  }
  void complete(bool ok) {
    if (stopped.load())
      return;
    if (!ok) {
      fail();
      return;
    }
    retries = 0;
    if (!incoming.push(rx))
      overflow.store(true);
    arm();
  }
  void service(uint32_t ms) {
    if (!stopped.load()) {
      endpoint.service(ms);
      return;
    }
    if (!retries) {
      endpoint.resetLink();
      incoming.clear();
      outgoing.clear();
      overflow.store(false);
      sequence = wireEpoch = 0;
      tx = rx = {};
    }
    if (retries < 3) {
      ++retries;
      start();
    }
  }
  void fault() {
    overflow.store(true);
    bus.relay(false);
  }
  void slice(const float in[16][2], float out[16][2], Stats &stats) {
    memset(out, 0, 128);
    if (stopped.load()) {
      endpoint.mutedTick();
      return;
    }
    Packet request{}, response{};
    HealthStamp stamp;
    const bool send = endpoint.slice(incoming.pop(request) ? &request : nullptr,
                                     response, in, out, &stamp);
    if (overflow.exchange(false) || (send && !outgoing.push(response, stamp))) {
      ++stats.overruns;
      endpoint.abort();
      memset(out, 0, 128);
      bus.relay(false);
      return;
    }
    bus.relay(endpoint.active());
    if (stopped.load()) {
      memset(out, 0, 128);
      bus.relay(false);
    }
  }

private:
  void fail() {
    stopped.store(true);
    bus.relay(false);
  }
  void arm() {
    HealthStamp stamp;
    if (!outgoing.pop(tx, &stamp))
      tx.start(9, sequence, wireEpoch);
    else
      wireEpoch = tx.get(16);
    tx.put(4, sequence++);
    tx.seal();
    endpoint.beforeSend(tx, stamp, clock);
    if (!bus.start(tx, rx))
      fail();
  }
  Bus &bus;
  Endpoint &endpoint;
  Packet &rx, &tx;
  uint32_t (*clock)();
  Queue incoming, outgoing;
  uint32_t sequence = 0, wireEpoch = 0;
  std::atomic<unsigned> retries{0};
  std::atomic<bool> overflow{false}, stopped{true};
};
} // namespace engine
