#include "internal.hpp"
#include <stdlib.h>
namespace mado {
namespace {
struct Command {
  int x, y, u, v;
  uint16_t ink;
  float history[64];
  int next;
};
struct Picture {
  Command cmd[128];
  float cells[32][512];
  uint16_t buffers[2][2048];
  unsigned index, missed;
  unsigned ready;
  uint8_t order[4096];
} pic;
static_assert(__atomic_always_lock_free(sizeof(unsigned), nullptr));
static_assert(sizeof(pic) + sizeof(Runtime) + sizeof(Plan) - sizeof(rt.rings) <
              512 * 1024 - 16384);
uint16_t rgb(float r, float g, float b) {
  return (int(clamp(r) * 31) << 11) | (int(clamp(g) * 63) << 5) |
         int(clamp(b) * 31);
}
float hue(float h, float s, float v) {
  return v * (1 - s * clamp(2 - fabsf(frac(h) * 6 - 3)));
}
void field(int i, float a, float b, float c) {
  auto &n = plan.nodes[i];
  float *pool = rt.arena + fieldWords * n.offset;
  auto &s = rt.st[i];
  float *z = out(i);
  z[1] = 0;
  auto position = [&]() {
    return int(clamp(c, 0, 15)) * 32 + int(clamp(b, 0, 31));
  };
  if (n.mode == 2) {
    z[0] = rt.voronoi[position()];
    int near = int(z[0] * 11 + .5f);
    z[1] = near != s.key;
    s.key = near;
    return;
  }
  // Rotate three generations and advance one cell per sample. A hit
  // never initiates a whole grid traversal in the callback.
  float *f = pool + s.pos * 512;
  float *prev = pool + ((s.pos + 2) % 3) * 512;
  float *next = pool + ((s.pos + 1) % 3) * 512;
  int k = s.step;
  // Queue strikes for cells not yet visited, including the first generation.
  // Later arrivals update the completed cell and its running energy directly.
  auto hits = rt.strikes[n.offset];
  if (a > 0) {
    int p = position();
    if (p >= k || (s.started && k >= 512 && p >= k - 512))
      hits[p / 32] |= 1u << (p % 32);
    else {
      s.a += 1 - fabsf(next[p]);
      next[p] = 1;
    }
  }
  auto strike = [&](int j) {
    uint32_t bit = 1u << (j % 32);
    bool hit = hits[j / 32] & bit;
    hits[j / 32] &= ~bit;
    return hit;
  };
  if (++s.step == 1600)
    s.step = 0;
  if (k == 0) {
    s.a = 0;
    s.on = false;
  }
  if (k < 512) {
    auto read = [&](int j) { return s.filled ? f[j] : 0.f; };
    float v = read(k);
    switch (n.mode) {
    case 0: {
      if (!s.filled)
        break;
      // Strikes only change next. Reuse the left and center columns of
      // this immutable generation, wrapping each row independently.
      auto column = [&](int j) {
        return f[(j + 480) & 511] + f[j] + f[(j + 32) & 511];
      };
      if (!(k & 31)) {
        s.b = column(k + 31);
        s.c = column(k);
      }
      float right = column((k & 31) == 31 ? k - 31 : k + 1);
      float count = s.b + s.c + right - v;
      s.b = s.c;
      s.c = right;
      if (count == 3 && !v)
        s.on = true;
      v = count == 3 || (v && count == 2);
      break;
    }
    case 1: {
      int left = k % 32 ? k - 1 : k + 31, right = k % 32 == 31 ? k - 31 : k + 1;
      float neighbors = read(left) + read(right) + read((k + 480) % 512) +
                        read((k + 32) % 512);
      v = sample((.5f * neighbors - (s.filled > 1 ? prev[k] : 0)) * .965f);
      break;
    }
    case 3:
      v = .9f * v + .1f * random01(s.rng);
      break;
    case 4: {
      int up = (k + 480) % 512, down = (k + 32) % 512;
      if (k >= 480) {
        if (v > .5f)
          s.on = true;
        v *= .7f;
      } else if (read(down) < .1f)
        v = 0;
      if (k >= 32 && read(up) > .1f && read(k) < .1f)
        v = read(up);
      break;
    }
    }
    if (strike(k))
      v = 1;
    next[k] = v;
    s.a += fabsf(v);
    if (k == 511)
      s.started = !n.mode && !s.a;
  } else if (k < 1024 && s.started) {
    next[k - 512] = strike(k - 512) || random01(s.rng) < .2f;
    s.a += next[k - 512];
  }
  if (k == 1599) {
    s.pos = (s.pos + 1) % 3;
    if (s.filled < 2)
      ++s.filled;
    z[0] = s.a / 512;
    z[1] = s.on;
  }
}
bool coverage(int i, const Command &c, int x, int y) {
  auto &n = plan.nodes[i];
  int m = n.mode;
  int dx = x - c.x, dy = y - c.y;
  if (n.op == op_raster) {
    int k = src(i, 0);
    if (plan.nodes[k].op == op_field && m >= 2) {
      auto &grid = plan.nodes[k];
      auto cells = grid.mode == 2 ? rt.voronoi : pic.cells[grid.offset];
      return fabsf(cells[(y / 2) * 32 + x / 2]) > clamp(c.y / 32.f);
    }
    switch (m) {
    case 0:
      return !dx && !dy;
    case 1:
      return y == int(c.history[(c.next + x) % 64]);
    case 2:
      return x % (1 + abs(c.x)) == 0 || y % (1 + abs(c.y)) == 0;
    case 3:
      for (int j = 0; j < 32; j++) {
        int t = (c.next + 2 * j) % 64;
        if (x == int(c.history[t]) && y == int(c.history[t + 1]))
          return true;
      }
      return false;
    case 4:
      return (dx * dx + dy * dy) % 47 < 4;
    default:
      return dx >= 0 && dx < 8 && dy >= 0 && dy < 8 && ((dx ^ dy) & 1);
    }
  }
  int u = c.u - c.x, v = c.v - c.y;
  if (!m) {
    int len = u * u + v * v, dot = dx * u + dy * v, cross = dx * v - dy * u;
    return len ? dot >= 0 && dot <= len && 2 * abs(cross) <= abs(u) + abs(v)
               : !dx && !dy;
  }
  if (m == 1)
    return dx * (dx - u) <= 0 && dy * (dy - v) <= 0;
  if (m == 2)
    return int64_t(dx) * dx * c.v * c.v + int64_t(dy) * dy * c.u * c.u <=
               int64_t(c.u) * c.u * c.v * c.v &&
           abs(dx) <= abs(c.u) && abs(dy) <= abs(c.v);
  if (m == 3)
    return dy * (dy - c.v) <= 0 && abs(dx * c.v) <= abs(c.u * dy);
  return !dx && !dy;
}
uint16_t add(uint16_t a, uint16_t b) {
  int r = (a >> 11) + (b >> 11), g = ((a >> 5) & 63) + ((b >> 5) & 63),
      v = (a & 31) + (b & 31);
  return ((r > 31 ? 31 : r) << 11) | ((g > 63 ? 63 : g) << 5) |
         (v > 31 ? 31 : v);
}
} // namespace
void prepareVisual() {
  for (int i = 0; i < plan.n; ++i) {
    if (plan.nodes[i].op == op_field && plan.nodes[i].mode == 2) {
      for (int cell = 0; cell < 512; cell++) {
        int nearest = 0;
        float distance = 1e6f;
        uint32_t r = plan.meta.seed;
        for (int j = 0; j < 12; j++) {
          float dx = cell % 32 - 32 * random01(r),
                dy = cell / 32 - 16 * random01(r), d = dx * dx + dy * dy;
          if (d < distance) {
            distance = d;
            nearest = j;
          }
        }
        rt.voronoi[cell] = nearest / 11.f;
      }
      return;
    }
  }
}
void visualReset() {
  pic.index = pic.missed = 0;
  __atomic_store_n(&pic.ready, 0, __ATOMIC_RELEASE);
  memset(pic.buffers, 0, sizeof(pic.buffers));
}
unsigned dropped() { return pic.missed; }
const uint16_t *front() { return pic.buffers[pic.index]; }
void visualTick(int i) {
  auto &n = plan.nodes[i];
  auto &s = rt.st[i];
  float a = in(i, 0), b = in(i, 1), c = in(i, 2);
  auto z = out(i);
  if (n.op == op_field) {
    field(i, a, b, c);
    return;
  }
  if (n.op == op_particle) {
    z[1] = 0;
    if (a > 0) {
      s.x = b;
      s.y = c;
      s.a = -.8f;
      s.on = true;
    }
    if ((rt.now % 1600) == 0 && s.on) {
      if (n.mode == 0) {
        s.a += .1f;
        s.y += s.a;
        if (s.y >= 31) {
          s.y = 31;
          s.a *= -.65f;
          z[1] = 1;
          if (fabsf(s.a) < .06f)
            s.on = false;
        }
      }
      if (n.mode == 1) {
        s.x = 64 * frac((s.x + (random01(s.rng) < .5f ? 1 : -1)) / 64);
        s.y = 32 * frac((s.y + (random01(s.rng) < .5f ? 1 : -1)) / 32);
        z[1] = s.x == 0;
      }
      if (n.mode == 2) {
        float last = s.b;
        s.b = frac(s.b + clamp(b, 0, 15) / 30);
        s.y = 16 + 15 * sine(s.b);
        z[1] = int(last * 4) != int(s.b * 4);
      }
    }
    z[0] = s.on ? (n.mode == 1 ? s.x / 64 : clamp(1 - s.y / 32)) : 0;
  }
  if (n.op == op_color)
    *z = n.mode
             ? rgb(hue(a, b, c), hue(a - 1.f / 3, b, c), hue(a + 1.f / 3, b, c))
             : rgb(a, b, c);
  if (n.op == op_raster && !(rt.now % 25)) {
    if (n.mode == 1)
      s.history[s.pos++ % 64] = b;
    if (n.mode == 3) {
      s.history[s.pos++ % 64] = a;
      s.history[s.pos++ % 64] = b;
    }
  }
}
void snapshot() {
  if (__atomic_load_n(&pic.ready, __ATOMIC_ACQUIRE)) {
    pic.missed++;
    return;
  }
  for (int i = 0; i < plan.n; i++) {
    auto &n = plan.nodes[i];
    auto &s = rt.st[i];
    // Voronoi is immutable for this program. Only raster grid readers
    // need a snapshot of a mutable field.
    if (n.op == op_field && n.mode != 2 && plan.gridSnapshot[i]) {
      auto target = pic.cells[n.offset];
      if (s.filled)
        memcpy(target, rt.arena + n.offset * fieldWords + s.pos * 512,
               sizeof(rt.voronoi));
      else
        memset(target, 0, sizeof(rt.voronoi));
    }
    if (n.op != op_geometry && n.op != op_raster)
      continue;
    auto &cmd = pic.cmd[i];
    cmd.x = int(clamp(in(i, 0), -1024, 1024));
    cmd.y = int(clamp(in(i, 1), -1024, 1024));
    cmd.u = int(clamp(in(i, 2), -1024, 1024));
    cmd.v = int(clamp(in(i, 3), -1024, 1024));
    cmd.ink = uint16_t(in(i, n.op == op_geometry ? 4 : 2));
    cmd.next = s.pos % 64;
    memcpy(cmd.history, s.history, sizeof(s.history));
    if (n.op == op_raster && n.mode == 1) {
      int from = src(i, 1);
      if (plan.nodes[from].op == op_analyse && plan.nodes[from].mode == 5) {
        cmd.next = 0;
        for (int j = 0; j < 64; j++)
          cmd.history[j] = cmd.x + 15 * sample(rt.st[from].history[j]);
      }
    }
  }
  __atomic_store_n(&pic.ready, 1, __ATOMIC_RELEASE);
}
bool render(Error *error) {
  if (error)
    *error = OK;
  if (!__atomic_load_n(&pic.ready, __ATOMIC_ACQUIRE))
    return false;
  uint8_t stack[128] = {uint8_t(plan.root)};
  int top = 1, count = 0;
  while (top && count < 4096) {
    uint8_t instruction = stack[--top];
    int i = instruction & 127;
    bool mirror = instruction & 128;
    pic.order[count++] = instruction;
    if (plan.nodes[i].op == op_display)
      stack[top++] = src(i, 0);
    if (plan.nodes[i].op == op_layer) {
      stack[top++] = src(i, 0) | (mirror ? 128 : 0);
      stack[top++] =
          src(i, 1) | ((mirror ^ (plan.nodes[i].mode == 2)) ? 128 : 0);
    }
  }
  if (top || unsigned(count) != plan.usage.commands) {
    if (error)
      *error = BUDGET;
    __atomic_store_n(&pic.ready, 0, __ATOMIC_RELEASE);
    return false;
  }
  auto pixels = pic.buffers[1 - pic.index];
  for (int k = 0; k < 2048; k++) {
    int colors[128], depth = 0;
    colors[0] = -1;
    for (int j = count - 1; j > 0; j--) {
      int op = pic.order[j], i = op & 127;
      if (plan.nodes[i].op == op_layer) {
        int b = colors[--depth];
        int &a = colors[depth - 1];
        if (b >= 0)
          a = a >= 0 && plan.nodes[i].mode == 1 ? add(a, b) : b;
      } else {
        const auto &cmd = pic.cmd[i];
        colors[depth++] =
            coverage(i, cmd, op & 128 ? 63 - k % 64 : k % 64, k / 64) ? cmd.ink
                                                                      : -1;
      }
    }
    pixels[k] = colors[0] < 0 ? 0 : colors[0];
  }
  pic.index ^= 1;
  __atomic_store_n(&pic.ready, 0, __ATOMIC_RELEASE);
  return true;
}
} // namespace mado
