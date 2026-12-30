#pragma once
#include "core.hpp"
#include "operators.hpp"
#include <math.h>
#include <string.h>
namespace mado {
inline float clamp(float x, float lo = 0, float hi = 1) {
  return x < lo ? lo : x > hi ? hi : x;
}
inline float safe(float x) { return isfinite(x) ? clamp(x, -1e6f, 1e6f) : 0; }
inline float frac(float x) { return x - floorf(x); }
inline float sine(float phase) {
  float t = frac(phase) * 2048;
  int i = int(t) & 2047;
  return wave[i] + (wave[i + 1] - wave[i]) * (t - floorf(t));
}
inline float fold(float x) { return 1 - fabsf(frac((x + 1) * .25f) * 4 - 2); }
inline float sample(float x) { return clamp(safe(x), -1, 1); }
inline uint32_t seedFor(uint32_t seed, int i) {
  auto r = seed ^ (0x9e3779b9u * i);
  return r ? r : 0x9e3779b9u;
}
inline float random01(uint32_t &r) {
  r ^= r << 13;
  r ^= r >> 17;
  r ^= r << 5;
  return float(r >> 8) * (1.f / 16777216);
}
struct Node {
  uint8_t op, mode;
  uint16_t ref[5];
  float v;
  unsigned offset;
};
struct Plan {
  Node nodes[128];
  Metadata meta;
  int n, root, voices;
  Budget usage;
};
extern Plan plan;
struct State {
  float a, b, c, d, last, x, y, history[64];
  uint32_t pos, filled, step, rng;
  uint64_t time;
  int key;
  bool on, started;
  zm1_event message;
};
struct Spectrum {
  float data[1024], prior[512];
};
struct Grid {
  float cells[512], prev[512];
};
struct Slot {
  Source source;
  int blend;
  bool removing;
};
struct Timer {
  uint64_t due;
  int node, remaining, spacing;
  float event;
};
struct Voice {
  uint64_t age;
  int key, channel, velocity, edge;
  bool on, sustained;
};
struct Runtime {
  State st[128];
  float ports[384], params[32];
  float rings[1048576];
  Spectrum spectra[16];
  float re[1024], im[1024];
  Grid grids[32];
  float scratch[512];
  Slot slots[8];
  Timer timers[256];
  int pending;
  Voice voices[16];
  uint64_t age;
  bool high[16], sustain[16], running;
  zm1_event events[256], incoming[29];
  int queued, received;
  int turn[2], push[2], edges[16], ticks;
  uint64_t now;
  float mix, target, delta;
  int ramp;
  Error fault;
  int actions;
  bool assetWarning;
};
extern Runtime rt;
inline float in(int i, int j) { return rt.ports[plan.nodes[i].ref[j]]; }
inline int src(int i, int j) { return plan.nodes[i].ref[j] / 3; }
inline float *out(int i) { return rt.ports + i * 3; }
inline bool action() {
  if (rt.actions >= 64) {
    rt.fault = QUEUE;
    return false;
  }
  ++rt.actions;
  return true;
}
void visualReset();
void snapshot();
void visualTick(int);
void dsp(int);
void controls(int);
void messages(int);
void receive(zm1_event e);
void flush();
void restartMidi();
void drain(Block &);
unsigned dropped();
} // namespace mado
