#pragma once
#include "service.hpp"
#include <atomic>
namespace controller {
struct Frames {
  std::atomic<unsigned> mailbox{2};
  unsigned reading = 0;
  void publish(Display &display) {
    display.back = mailbox.exchange(display.front | 4u) & 3u;
  }
  bool take() {
    if (!(mailbox.load() & 4))
      return false;
    reading = mailbox.exchange(reading) & 3u;
    return true;
  }
};

// The channel reads/writes one slot until completion. Only the opposite
// slot may be inspected and prepared while DMA owns the active slot.
struct Stream {
  Packet tx[2]{}, rx[2]{};
  unsigned active = 1;
  bool hasReply = false, prepared = false;
  uint32_t seq = 0, accumulated = 0;
  void invalidate(Link &link, LinkError error) {
    link.stop(error);
    if (prepared)
      seq = tx[active ^ 1].sequence;
    hasReply = prepared = false;
  }
  void control(Link &link) {
    auto &out = tx[active ^ 1];
    if (link.error != Ok) {
      out = link.nack(seq++);
      link.error = Ok;
    } else {
      if (link.exhausted())
        return;
      out = link.greeting(seq);
      out.seal();
    }
    prepared = true;
  }
  void launched() {
    active ^= 1;
    prepared = false;
  }
  void consume(Link &link) {
    if (hasReply)
      link.received(rx[active ^ 1], accumulated);
    hasReply = link.error == Ok && tx[active].type != 6;
  }
  Packet &sensor(Link &link) {
    auto &next = tx[active ^ 1];
    next = {};
    next.epoch = link.epoch;
    next.sequence = seq++;
    next.sample = link.reserveSensor();
    return next;
  }
  void finish(Link &link, bool valid) {
    if (!valid) {
      --seq;
      invalidate(link, State);
      return;
    }
    tx[active ^ 1].seal();
    prepared = true;
  }
};
} // namespace controller
