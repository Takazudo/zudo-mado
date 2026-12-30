#include "core.hpp"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
using namespace mado;
#define CHECK(expr)                                                            \
  do {                                                                         \
    if (!(expr)) {                                                             \
      fprintf(stderr, "failed line %d: %s\n", __LINE__, #expr);                \
      abort();                                                                 \
    }                                                                          \
  } while (0)
int main(int argc, char **argv) {
  CHECK(argc == 2);
  FILE *f = fopen(argv[1], "rb");
  CHECK(f);
  static uint8_t file[65536];
  size_t len = fread(file, 1, sizeof(file), f);
  fclose(f);
  Metadata meta{1, 34, 1, 0, 0, {}, {{0, 1, .5f}}};
  CHECK(loadVerified(file, len, meta) == OK);
  CHECK(loadVerified(file, len - 1, meta) == TRUNCATED);
  CHECK(loadVerified(file, len, meta, 2) == CAPABILITY);
  uint8_t *node = file + len - 32 - 16 * 9;
  node[0] = 255;
  CHECK(loadVerified(file, len, meta) == OPCODE);
  node[0] = 2;
  node[32 + 6] = 2;
  CHECK(loadVerified(file, len, meta) == CYCLE);
  node[32 + 6] = 0;
  node[32 + 7] = 2;
  CHECK(loadVerified(file, len, meta) == PORT);
  node[32 + 7] = 0;
  CHECK(parameter(0, NAN) == PARAM && parameter(1, 0) == PARAM);
  zm1_slice s{};
  Block b{};
  for (auto &p : s.stereo) {
    p[0] = 1;
    p[1] = -.25f;
  }
  CHECK(audio(s, b) == OK && b.stereo[15][0] == 1 && b.stereo[0][1] == -.25f);
  CHECK(route(Mix, .5f) == OK);
  for (int i = 0; i < 15; i++) {
    s.first = epoch();
    CHECK(audio(s, b) == OK);
  }
  CHECK(b.stereo[15][0] == .75f);
  CHECK(route(Engine) == OK);
  for (int i = 0; i < 100; i++) {
    s.first = epoch();
    CHECK(audio(s, b) == OK);
  }
  CHECK(b.stereo[15][0] == .5f && b.drops == 1 && render() && !render() &&
        front()[0] != 0);
  CHECK(enqueue({0, ZM_START, 0, 0, 0, 0}) == TIME);
  for (int i = 0; i < 29; i++)
    CHECK(enqueue({epoch(), ZM_TICK, 0, 0, 0, uint16_t(i)}) == OK);
  CHECK(enqueue({epoch(), ZM_TICK, 0, 0, 0, 29}) == QUEUE);
  s.first = epoch();
  CHECK(audio(s, b) == OK && b.stereo[0][0] == 1);
  reset();
  CHECK(epoch() == 0 && front()[0] == 0);
  return 0;
}
