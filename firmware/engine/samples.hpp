#pragma once
#include "../../packages/core/core.hpp"
#include <atomic>

namespace engine {
constexpr unsigned maxFrames = 192000;
struct Bank {
  alignas(32) int16_t pcm[maxFrames * 2];
};
struct Media {
  virtual bool open(const char *path, uint32_t &size) = 0;
  virtual bool read(uint32_t offset, void *dest, unsigned count) = 0;
  virtual void close() = 0;
};
struct Wave {
  uint32_t offset, bytes, rate, channels;
  bool parse(Media &, uint32_t size);
};
bool pathFor(const char *name, char (&path)[68]);

// A complete random-access window for K's bidirectional grain and sample
// readers.
struct Samples {
  enum Status { Detached, Unsupported, Loading, Ready, Failed };
  explicit Samples(Bank (&memory)[8][2]) : banks(memory) {}
  void mount(bool fat32);
  void detach(Media &);
  void service(Media &, const char *const names[], unsigned slots);
  void boundary(unsigned slots);
  void resetAudio();
  Status status = Detached;
  unsigned errors = 0;

private:
  Bank (&banks)[8][2];
  enum State : unsigned { Free, Filling, Published, Playing, Retiring };
  struct Page {
    std::atomic<unsigned> state{Free};
    mado::Source view{};
    unsigned generation = 0, fade = 0;
  } pages[8][2];
  std::atomic<unsigned> generation{1};
  unsigned slot = 0, side = 0, filled = 0;
  Wave wave{};
  bool reading = false;
};
static_assert(std::atomic<unsigned>::is_always_lock_free);
} // namespace engine
