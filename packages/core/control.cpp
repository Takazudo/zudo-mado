#include "internal.hpp"
namespace mado {
// A schedule sees only its own deadline heap. Each insertion/removal
// travels at most eight levels and ties retain creation order.
static bool earlier(uint8_t a, uint8_t b) {
  auto &x = rt.timers[a], &y = rt.timers[b];
  return x.due < y.due || (x.due == y.due && x.ordinal < y.ordinal);
}
static void pushTimer(uint8_t *heap, uint32_t &size, uint8_t id) {
  unsigned j = size++;
  while (j && earlier(id, heap[(j - 1) / 2])) {
    heap[j] = heap[(j - 1) / 2];
    j = (j - 1) / 2;
  }
  heap[j] = id;
}
static void popTimer(uint8_t *heap, uint32_t &size) {
  uint8_t last = heap[--size];
  unsigned j = 0;
  while (2 * j + 1 < size) {
    unsigned k = 2 * j + 1;
    if (k + 1 < size && earlier(heap[k + 1], heap[k]))
      ++k;
    if (!earlier(heap[k], last))
      break;
    heap[j] = heap[k];
    j = k;
  }
  heap[j] = last;
}
static void schedule(int i, float a, float b, float c) {
  auto &s = rt.st[i];
  int m = plan.nodes[i].mode;
  auto &z = *out(i);
  z = 0;
  if (m == 2) {
    if (a > 0 && random01(s.rng) < clamp(c) && action())
      z = a;
    return;
  }
  auto heap = rt.heap[i];
  // Every iteration spends one of the slice's 64 actions or exits.
  while (s.filled && rt.timers[heap[0]].due <= rt.now) {
    if (!action())
      return;
    uint8_t id = heap[0];
    auto &t = rt.timers[id];
    popTimer(heap, s.filled);
    z = t.event;
    if (--t.remaining) {
      t.due += t.spacing;
      pushTimer(heap, s.filled, id);
    } else
      rt.freeTimers[--rt.pending] = id;
  }
  if (a <= 0)
    return;
  if (!action() || rt.pending + rt.queued >= 256) {
    rt.fault = QUEUE;
    return;
  }
  int count = m == 3 ? int(clamp(c, 1, 16)) : 1;
  int spacing = int(clamp(b, 1, 48000 / count));
  if (m)
    z = a;
  uint8_t id = rt.freeTimers[rt.pending++];
  rt.timers[id] = {rt.now + spacing, rt.nextTimer++, count, spacing,
                   m == 1 ? -1.f : a};
  pushTimer(heap, s.filled, id);
}
static void clock(int i, float a, float b, float c) {
  auto &s = rt.st[i];
  int m = plan.nodes[i].mode;
  auto z = out(i);
  z[0] = 0;
  int length = int(clamp(b, 1, 64));
  if (a == -2) {
    s = {};
    z[1] = 0;
    return;
  }
  if (m == 4) {
    s.a += clamp(b, 0, 24000) / 48000;
    if (a > 0 || s.a >= 1) {
      s.a = a > 0 ? 0 : frac(s.a);
      z[0] = 1;
    }
  } else if (m == 0 || m == 2) {
    if (a > 0) {
      int beats = int(clamp(c, 0, length));
      if (m == 0 ? ((s.step + unsigned(clamp(c, 0, 63))) % length == 0)
                 : (int(s.step * beats % length) < beats))
        z[0] = 1;
      s.step = (s.step + 1) % length;
    }
    s.a = float(s.step) / length;
  } else {
    if (a > 0) {
      s.b = s.started ? clamp(float(rt.now - s.time), 1, 48000)
                      : clamp(c, 1, 48000);
      s.time = rt.now;
      s.started = true;
      s.step = 1;
      z[0] = 1;
    }
    if (s.started) {
      s.a = clamp(float(rt.now - s.time) / s.b);
      if (!z[0] && s.step < unsigned(length) && s.a * length >= s.step) {
        s.step++;
        z[0] = 1;
      }
      if (m == 1 && s.a == 1) {
        s.time = rt.now;
        s.step = 1;
        z[0] = 1;
      }
    }
  }
  z[1] = s.a;
}
void controls(int i) {
  auto n = plan.nodes[i];
  auto &s = rt.st[i];
  int m = n.mode;
  float a = in(i, 0), b = in(i, 1), c = in(i, 2), v = n.v;
  auto z = out(i);
  auto &y = z[0];
  switch (n.op) {
  case op_math:
    switch (m) {
    case 0:
      y = a + b;
      break;
    case 1:
      y = a - b;
      break;
    case 2:
      y = a * b;
      break;
    case 3:
      y = b ? a / b : 0;
      break;
    case 4:
      y = fminf(a, b);
      break;
    case 5:
      y = fmaxf(a, b);
      break;
    case 6:
      y = powf(a, b);
      break;
    case 7:
      y = b ? fmodf(a, b) : 0;
      break;
    case 8:
      y = atan2f(a, b);
      break;
    case 9:
      y = sqrtf(a * a + b * b);
      break;
    }
    break;
  case op_curve:
    switch (m) {
    case 0:
      y = exp2f(clamp(a * v, -24, 19));
      break;
    case 1:
      y = a > 0 ? log2f(a) * v : 0;
      break;
    case 2:
      y = sine(a * v);
      break;
    case 3:
      y = sine(a * v + .25f);
      break;
    case 4:
      y = fabsf(a);
      break;
    case 5:
      y = floorf(a);
      break;
    case 6:
      y = roundf(a);
      break;
    case 7:
      y += (a - y) / clamp(v * 48000, 1, 1e6f);
      break;
    case 8:
      y = clamp(a, -fabsf(v), fabsf(v));
      break;
    case 9:
      y = fold(a * v);
      break;
    }
    break;
  case op_logic: {
    bool high = m == 0   ? a > b
                : m == 1 ? a < b
                : m == 2 ? a == b
                : m == 3 ? a && b
                : m == 4 ? a || b
                : m == 5 ? bool(a) != bool(b)
                : m == 6 ? a > (s.on ? .5f * b : b)
                         : a >= b;
    y = high;
    z[1] = int(high) - int(s.on);
    s.on = high;
    break;
  }
  case op_hold:
    if (m == 2)
      y = b > 0 ? 0 : y + a;
    else if (b > 0) {
      if (!m)
        y = a;
      else if (m == 1)
        y = !y;
      else if (m == 3)
        y = fmodf(y + 1, clamp(a, 1, 1e6f));
      else {
        y = float(rt.now - s.time);
        s.time = rt.now;
      }
    }
    break;
  case op_select:
    y = m ? a + (b - a) * clamp(c) : c >= .5f ? b : a;
    break;
  case op_events:
    y = m == 0 ? (b ? b : a) : b > 0 ? (m == 1 ? -3.f : -2.f) : a;
    break;
  case op_clock:
    clock(i, a, b, c);
    break;
  case op_sequence: {
    int steps = int(clamp(b, 1, 64));
    z[1] = 0;
    if (a == -2) {
      s.step = 0;
      s.on = false;
      s.rng = seedFor(plan.meta.seed, i);
      y = 0;
    }
    if (a > 0) {
      if (m == 1)
        s.step = int(random01(s.rng) * steps);
      if (m == 2)
        s.step = (s.step + steps + (random01(s.rng) < .5f ? 1 : -1)) % steps;
      if (m == 3) {
        int active[16], k = 0;
        for (auto v : rt.voices)
          if (v.on && k < steps)
            active[k++] = v.key;
        if (!k)
          break;
        y = active[s.step % k];
      } else
        y = s.step % steps;
      z[1] = 1;
      if (m == 4) {
        if (s.step + 1 >= unsigned(steps))
          s.on = true;
        if (!s.step)
          s.on = false;
        if (steps > 1)
          s.step += s.on ? -1 : 1;
      } else if (m != 2)
        s.step = (s.step + 1) % steps;
    }
    break;
  }
  case op_schedule:
    schedule(i, a, b, c);
    break;
  case op_control:
    if (!m)
      y = a;
    else if (m == 1) {
      s.a += (a * a - s.a) / 256;
      y = sqrtf(fabsf(s.a));
    } else
      y = fmaxf(fabsf(a), y * .999f);
    break;
  case op_lfo:
    s.a = a > 0 ? 0 : frac(s.a + clamp(b, -24000, 24000) / 48000);
    y = !m          ? sine(s.a)
        : m == 1    ? 1 - 4 * fabsf(s.a - .5f)
        : m == 2    ? s.a * 2 - 1
        : s.a < .5f ? 1
                    : -1;
    break;
  case op_position: {
    int k = src(i, 0);
    auto buf = plan.nodes[k];
    if (buf.op == op_record)
      y = !m ? rt.st[k].filled : m == 1 ? 48000 : 1;
    else {
      auto t = rt.slots[int(buf.v)].source;
      y = !m       ? (t.pcm ? t.frames : 4096)
          : m == 1 ? (t.pcm ? t.rate : 48000)
                   : (t.pcm ? t.channels : 1);
    }
    break;
  }
  case op_state:
    if (a && m == 2) {
      int source = src(i, 0);
      auto node = plan.nodes[source];
      y = node.op == op_voice ? out(source)[1]
          : node.op == op_cv  ? clamp(out(source)[0] / 5000)
                              : fabsf(a);
    } else if (a)
      y = !m       ? float(a > 0)
          : m == 1 ? clamp(y + (a > 0 ? 1 : -1), 0, 1e6f)
          : a > 0  ? 1
                   : -1;
    break;
  }
}
} // namespace mado
