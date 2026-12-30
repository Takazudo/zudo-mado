#pragma once
#include "../contract/zm1.h"
#include <stddef.h>

namespace mado {
enum Error {
  OK,
  FORMAT,
  VERSION,
  CAPABILITY,
  PARAM,
  SIZE,
  BUDGET,
  TRUNCATED,
  CANONICAL,
  DIGEST,
  OPCODE,
  PORT,
  CYCLE,
  OUTPUT,
  TIME,
  QUEUE,
  ASSET
};
struct Parameter {
  float min, max, value;
};
struct Metadata {
  uint32_t seed;
  uint8_t capabilities, parameters, slots, reserved;
  uint8_t fallback[8];
  Parameter ranges[32];
};
struct Budget {
  uint32_t cost, ringBytes, commands, stateBytes;
};
static_assert(sizeof(Metadata) == 400 && sizeof(zm1_event) == 16 &&
              sizeof(zm1_slice) == 648);
struct Block {
  float stereo[16][2];
  zm1_event sent[29];
  uint32_t messages, held, drops, actions;
};
struct Source {
  const int16_t *pcm;
  uint32_t frames, rate, channels;
};
enum Route { Thru, Mix, Engine };
Error loadVerified(const uint8_t *file, size_t length, const Metadata &meta,
                   uint8_t available = 255);
Budget budget();
Metadata metadata();
void reset();
void panic();
void disconnect();
Error parameter(unsigned index, float value);
Error route(Route selected, float amount = 1);
void midiEnable(bool enabled);
Error attach(unsigned slot, Source buffer);
Error enqueue(zm1_event event);
Error audio(const zm1_slice &input, Block &output);
bool render(Error *error = nullptr);
const uint16_t *front();
float monitor(unsigned node, unsigned port = 0);
uint64_t epoch();
} // namespace mado
