#include "core.hpp"
#include <cassert>
#include <cstdio>
using namespace mado;

int main() {
  Metadata meta{};
  uint8_t file[ZM1_MAX_BYTES];
  int16_t pcm[4096 * 2];
  assert(fread(&meta, sizeof meta, 1, stdin) == 1);
  assert(fread(pcm, sizeof pcm, 1, stdin) == 1);
  auto length = fread(file, 1, sizeof file, stdin);
  assert(loadVerified(file, length, meta) == OK);
  assert(attach(0, {pcm, 4096, 48000, 2}) == OK);
  assert(route(Engine) == OK);
  for (unsigned at = 0; at < 6400; at += 16) {
    zm1_slice slice{};
    slice.first = at;
    for (unsigned j = 0; j < 16; ++j)
      slice.mv[j][2] = at + j >= 3203 && at + j < 4163 ? 5000 : 0;
    if (at == 3952)
      assert(attach(0, {}) == ASSET);
    Block block{};
    assert(audio(slice, block) == (at < 3952 ? OK : ASSET));
    if (at % 1600 == 0)
      assert(render());
    assert(fwrite(block.stereo, sizeof block.stereo, 1, stdout) == 1);
  }
}
