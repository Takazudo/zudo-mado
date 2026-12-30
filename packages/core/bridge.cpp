#include "core.hpp"
#include <string.h>
using namespace mado;
struct Input {
  zm1_slice slice;
  zm1_event events[29];
  uint32_t count, flags, probe, param;
  float value, amount;
};
struct Output {
  Block block;
  uint32_t frame, error;
  float probe[3];
  uint32_t reserved;
};
static_assert(sizeof(Input) == 1136 && sizeof(Output) == 632);
static Input input;
static Output result;
static uint8_t bytes[65536];
static Metadata meta;
static Budget usage;
extern "C" {
#if defined(__EMSCRIPTEN__) || defined(MADO_HOST)
static int16_t pcm[8][192000 * 2];
int16_t *zm_pcm(unsigned slot) {
  return slot < meta.slots ? pcm[slot] : nullptr;
}
int zm_attach(unsigned slot, unsigned frames, unsigned rate,
              unsigned channels) {
  if (slot >= meta.slots)
    return PARAM;
  return attach(slot, {frames ? pcm[slot] : nullptr, frames, rate, channels});
}
#endif
void *zm_address(int id) {
  switch (id) {
  case 0:
    return bytes;
  case 1:
    return &meta;
  case 2:
    return &input;
  case 3:
    return &result;
  case 4:
    return &usage;
  default:
    return nullptr;
  }
}
int zm_load(unsigned length) {
  auto e = loadVerified(bytes, length, meta);
  usage = budget();
  meta = metadata();
  return e;
}
int zm_step() {
  result = {};
  auto &t = input;
  if (t.count > 29) {
    panic();
    return QUEUE;
  }
  if (t.flags & 1)
    reset();
  if (t.flags & 2)
    disconnect();
  if (t.flags & 4)
    panic();
  if (t.flags & 8)
    midiEnable(true);
  if (t.flags & 16)
    midiEnable(false);
  if (t.flags & 32) {
    auto e = route(Route((t.flags >> 6) & 3), t.amount);
    if (e)
      return e;
  }
  if (t.flags & 256) {
    auto e = parameter(t.param, t.value);
    if (e)
      return e;
  }
  if (t.slice.first != epoch()) {
    panic();
    return TIME;
  }
  for (unsigned i = 0; i < t.count; i++) {
    auto e = enqueue(t.events[i]);
    if (e) {
      panic();
      return e;
    }
  }
  auto e = audio(t.slice, result.block);
  result.error = e;
  for (int j = 0; j < 3; j++)
    result.probe[j] = monitor(t.probe, j);
  if (!(t.flags & 512)) {
    Error frameError;
    result.frame = render(&frameError);
    if (frameError)
      return frameError;
  }
  return e == ASSET ? 0 : e;
}
const uint16_t *zm_front() { return front(); }
int zm_render() { return render(); }
}
#ifdef MADO_HOST
#include <stdio.h>
int main(int argc, char **argv) {
  // Recovery tests consume the status word for every completed slice.
  // The normal runner and errors before the callback still fail fast.
  bool traceQueue = argc == 2 && !strcmp(argv[1], "--trace-queue");
  bool assets = argc == 2 && !strcmp(argv[1], "--trace-assets");
  uint32_t size;
  if (fread(&size, sizeof(size), 1, stdin) != 1 || size > 65536 ||
      fread(&meta, sizeof(meta), 1, stdin) != 1 ||
      fread(bytes, 1, size, stdin) != size)
    return 100;
  if (int e = zm_load(size))
    return e;
  fwrite(&meta, sizeof(meta), 1, stdout);
  fwrite(&usage, sizeof(usage), 1, stdout);
  for (;;) {
    size_t n = fread(&input, 1, sizeof(input), stdin);
    if (!n && feof(stdin))
      break;
    if (n != sizeof(input))
      return 101;
    // Optional host-only fixture after each ordinary slice, outside audio.
    if (assets) {
      uint32_t header[4];
      if (fread(header, sizeof(header), 1, stdin) != 1)
        return 101;
      auto [index, frames, rate, channels] = header;
      if (index) {
        auto dest = zm_pcm(index - 1);
        if (!dest || frames > 192000 || channels > 2 || (frames && !channels))
          return PARAM;
        unsigned count = frames * channels;
        if (count && fread(dest, sizeof(int16_t), count, stdin) != count)
          return 101;
        int status = zm_attach(index - 1, frames, rate, channels);
        if (status != (frames ? OK : ASSET))
          return status ? status : FORMAT;
      }
    }
    int e = zm_step();
    if (e && !(traceQueue && e == QUEUE && result.error == QUEUE))
      return e;
    fwrite(&result, sizeof(result), 1, stdout);
    if (result.frame)
      fwrite(front(), 4096, 1, stdout);
  }
  return fflush(stdout) ? 102 : 0;
}
#endif
