#include "internal.hpp"
namespace mado {
static void fft(int i, float x) {
  auto &n = plan.nodes[i];
  // All features of the same signal share one transform and prior frame.
  int owner = plan.transform[i];
  auto &s = rt.st[owner];
  auto z = out(i);
  unsigned feature = n.mode == 2 ? 16 : 8 * n.mode + int(n.v);
  if (owner != i) {
    z[1] = out(owner)[1];
    if (z[1])
      z[0] = s.history[feature];
    return;
  }
  float *f = rt.arena + arenaWords - (n.offset + 1) * 2 * fieldWords;
  // Pipeline one completed window over the next hop. Copy the oldest
  // 16 samples before overwriting one ring entry. The first window has
  // 512 zeros of pre-roll, so no stale pool data survives panic or reset.
  unsigned pos = s.pos, phase = pos & 511;
  float *data = f, *r = f + 1024, *im = f + 2048, *prior = f + 3072;
  z[1] = 0;
  if (s.filled >= 512) {
    if (phase < 64) {
      unsigned start = pos - phase;
      for (unsigned k = phase * 16; k < phase * 16 + 16; ++k) {
        int j = reverse10[k];
        r[j] = !s.started && k < 512 ? 0 : data[(start + k) & 1023] * hann[k];
        im[j] = 0;
      }
      if (!phase) {
        memset(s.history, 0, 17 * sizeof(float));
        s.a = s.b = 0;
      }
    } else if (phase < 384) {
      unsigned stage = (phase - 64) >> 5, half = 1u << stage;
      unsigned first = (phase & 31) * 16;
      for (unsigned k = first; k < first + 16; ++k) {
        unsigned j = k & (half - 1), a = 2 * k - j, b = a + half;
        unsigned t = j << (10 - stage);
        float cs = wave[t + 512], sn = -wave[t];
        float u = r[b] * cs - im[b] * sn, v = r[b] * sn + im[b] * cs;
        r[b] = r[a] - u;
        r[a] += u;
        im[b] = im[a] - v;
        im[a] += v;
      }
    } else {
      int first = (phase - 384) * 4;
      for (int k = first ? first : 1; k < first + 4; ++k) {
        float mag = sqrtf(r[k] * r[k] + im[k] * im[k]) / 256;
        s.a += mag;
        s.b += mag * k;
        int band = k < 4 ? 0 : 30 - __builtin_clz(unsigned(k));
        s.history[band] += mag;
        s.history[band + 8] += fmaxf(0, mag - (s.started ? prior[k] : 0));
        prior[k] = mag;
      }
      if (phase == 511) {
        s.history[16] = s.a ? s.b * 46.875f / s.a : 0;
        z[0] = s.history[feature];
        z[1] = 1;
        s.started = true;
      }
    }
  } else {
    ++s.filled;
  }
  data[pos] = x;
  s.pos = (pos + 1) & 1023;
}
static void analyse(int i, float a, float b) {
  auto &s = rt.st[i];
  int m = plan.nodes[i].mode;
  auto z = out(i);
  z[1] = 1;
  if (m == 0) {
    s.a += (a * a - s.a) / 512;
    z[0] = sqrtf(fabsf(s.a));
  }
  if (m == 1)
    z[0] = fmaxf(fabsf(a), z[0] * .9995f);
  if (m == 2) {
    s.a += (a * b - s.a) / 512;
    s.b += (a * a - s.b) / 512;
    s.c += (b * b - s.c) / 512;
    float d = sqrtf(fabsf(s.b * s.c));
    z[1] = d > 1e-9f;
    z[0] = z[1] ? sample(s.a / d) : 0;
  }
  if (m >= 3) {
    bool crossing = s.last <= 0 && a > 0;
    if (m == 3) {
      if (crossing) {
        if (s.started)
          z[0] = float(rt.now - s.time);
        s.time = rt.now;
        s.started = true;
      }
      if (rt.now - s.time > 4800)
        z[0] = 0;
      z[1] = z[0] > 0;
    }
    if (m == 4) {
      if (crossing || (s.last >= 0 && a < 0))
        s.a++;
      if (++s.pos >= 4800) {
        z[0] = s.a;
        s.a = 0;
        s.pos = 0;
      }
      z[1] = s.pos == 0;
    }
    if (m == 5) {
      if (b > 0 && s.b <= 0)
        s.pos = 0;
      if (s.pos < 64)
        z[0] = s.history[s.pos++] = a;
      z[1] = s.pos == 64;
      s.b = b;
    }
    s.last = a;
  }
}
static float fallback(int slot, int p) {
  switch (plan.meta.fallback[slot]) {
  case 0:
    return p < 64 ? (1.f - p / 64.f) : 0;
  case 1: {
    uint32_t r = plan.meta.seed + uint32_t(p) * 2654435761u;
    return (random01(r) * 2 - 1) * (1 - p / 4096.f);
  }
  default:
    return sine(p / 128.f) * .6f;
  }
}
static float read(int k, int p, int channel) {
  auto n = plan.nodes[k];
  auto &s = rt.st[k];
  if (n.op == op_record) {
    if (!s.filled)
      return 0;
    unsigned start = s.filled == unsigned(n.v) ? s.pos : 0;
    return rt
        .rings[n.offset + (start + unsigned(p) % s.filled) % unsigned(n.v)];
  }
  int slot = int(n.v);
  auto t = rt.slots[slot];
  auto a = t.source;
  float f = fallback(slot, p % 4096);
  if (!a.pcm || t.removing)
    rt.assetWarning = true;
  if (!a.pcm)
    return f;
  float raw =
      a.pcm[(p % a.frames) * a.channels + (channel % a.channels)] / 32768.f;
  return f + (raw - f) * (t.blend / 240.f);
}
static void player(int i) {
  auto &n = plan.nodes[i];
  auto &s = rt.st[i];
  int k = src(i, 0);
  auto buf = plan.nodes[k];
  bool grain = n.op == op_grain;
  float pos = clamp(in(i, grain ? 1 : 2)), gate = in(i, grain ? 2 : 1),
        speed = clamp(in(i, 3), -16, 16);
  unsigned frames = rt.st[k].filled;
  if (buf.op == op_asset) {
    auto a = rt.slots[int(buf.v)].source;
    frames = a.pcm ? a.frames : 4096;
    if (a.pcm)
      speed *= a.rate / 48000.f;
  }
  auto z = out(i);
  z[0] = 0;
  if (!frames) {
    z[1] = 0;
    return;
  }
  bool slice = !grain && n.mode == 3, loop = !grain && n.mode == 1,
       scrub = !grain && n.mode == 2;
  if (grain && n.mode == 1)
    speed = -fabsf(speed);
  if (gate > 0 || (!s.started && (loop || scrub))) {
    s.started = s.on = true;
    s.pos = 0;
    int cell = int(pos * 16);
    if (cell > 15)
      cell = 15;
    s.b = slice ? float(cell * frames / 16) : 0;
    s.c = slice ? float((cell + 1) * frames / 16) : float(frames);
    s.a = slice ? s.b : pos * (frames - 1);
  }
  if (gate <= -2 && grain)
    s.on = false;
  if (!s.on)
    return;
  if (scrub && pos != s.last)
    s.a = pos * (frames - 1);
  s.last = pos;
  if (s.a < 0 || s.a >= frames)
    s.a = 0;
  int p = int(s.a);
  float a = read(k, p, int(n.v)),
        b = read(k, p + 1 < int(frames) && p + 1 < s.c ? p + 1 : p, int(n.v));
  z[0] = a + (b - a) * (s.a - p);
  z[1] = s.a / frames;
  if (grain && n.mode == 2)
    z[0] *= hann[s.pos % 1024];
  s.a += speed;
  if (++s.pos == 1024 && grain)
    s.on = false;
  if (s.a < s.b || s.a >= s.c) {
    if (loop || scrub)
      s.a = frac(s.a / frames) * frames;
    else
      s.on = false;
  }
}
void dsp(int i) {
  auto &n = plan.nodes[i];
  auto &s = rt.st[i];
  auto z = out(i);
  int m = n.mode;
  float a = in(i, 0), b = in(i, 1), c = in(i, 2);
  float &y = *z;
  switch (n.op) {
  case op_osc: {
    float p = frac(s.a + c);
    s.a = frac(s.a + clamp(a + in(i, 3), -24000, 24000) / 48000);
    y = !m       ? sine(p)
        : m == 1 ? 2 * p - 1
        : m == 2 ? (p < clamp(b) ? 1 : -1)
        : m == 3 ? 1 - 4 * fabsf(p - .5f)
                 : .7f * sine(p) + .3f * sine(p * 3);
    break;
  }
  case op_drum: {
    if (a > 0) {
      s.a = s.b = s.d = 0;
      s.c = clamp(c);
      s.pos = 0;
    }
    if (a <= -2)
      s.c = 0;
    float hz = clamp(b, 1, 20000) / 48000;
    s.a = frac(s.a + hz * (1 + (!m ? s.c * 2 : 0)));
    s.b = frac(s.b + hz * 2.731f);
    float noise = 2 * random01(s.rng) - 1;
    float tone = sine(s.a);
    if (m == 1)
      tone = .5f * (tone + sine(s.b));
    if (m == 2)
      tone = noise * (s.pos < 1600 && s.pos % 480 > 240 ? .15f : 1);
    if (m == 3)
      tone = tone * sine(s.b);
    if (m == 4)
      tone = s.pos < 20 ? 1 : noise;
    if (m == 5)
      tone = .75f * tone + .25f * sine(3 * s.a);
    constexpr float decay[] = {.9996f, .998f, .9992f, .9997f, .98f, .9998f};
    y = tone * s.c;
    s.c *= decay[m];
    if (s.c < 1e-6f)
      s.c = 0;
    ++s.pos;
    break;
  }
  case op_env: {
    float rise = 1 / clamp(b * 48000, 1, 1e6f),
          fall = 1 / clamp(c * 48000, 1, 1e6f);
    if (m == 2) {
      float target = clamp(fabsf(a));
      y += (target - y) * (target > y ? rise : fall);
    } else {
      if (a > 0) {
        s.on = true;
        if (!m)
          y = 0;
      }
      if (a < 0 && (m || a <= -2))
        s.on = false;
      if (m == 3)
        y = clamp(y + (s.on ? (1 - y) * rise : -y * fall));
      else
        y = clamp(y + (s.on ? rise : -fall));
      if (!m && y >= 1)
        s.on = false;
    }
    break;
  }
  case op_signal:
    y = m ? y + (a - y) / 16 : a;
    break;
  case op_gain:
    y = a * (m ? sqrtf(clamp(b)) : b);
    break;
  case op_combine:
    y = !m ? a + b : m == 1 ? a * b : a - b;
    break;
  case op_shape: {
    float x = a * b + c;
    if (!m)
      y = x / (1 + fabsf(x));
    if (m == 1)
      y = fold(x);
    if (m == 2)
      y = sample(x);
    if (m == 3) {
      s.a += .02f * (a - s.a);
      x += s.a * .5f;
      y = x / (1 + fabsf(x));
    }
    if (m == 4) {
      int q = 1 << int(clamp(b, 1, 16));
      if (!s.pos)
        y = roundf(sample(a) * q) / q;
      s.pos = (s.pos + 1) % int(clamp(c, 1, 48000));
    }
    break;
  }
  case op_filter: {
    float p = clamp(b, 1, 22000) / 96000;
    float g = sine(p) / sine(.25f + p), d = 1 / clamp(c, .25f, 100);
    float band = (s.a + g * (a - s.b)) / (1 + g * (g + d)),
          low = s.b + g * band, high = a - low - d * band;
    s.a = safe(2 * band - s.a);
    s.b = safe(2 * low - s.b);
    y = !m       ? low
        : m == 1 ? high
        : m == 2 ? band
        : m == 3 ? low + high
        : m == 4 ? a - 2 * d * band
        : m == 5 ? a + low
                 : band * d;
    break;
  }
  case op_delay: {
    float offset = clamp(b, 16, n.v);
    unsigned k = unsigned(offset), len = unsigned(n.v);
    int p = (s.pos + len - k) % len;
    y = s.filled >= k ? rt.rings[n.offset + p] : 0;
    if (m && offset > k) {
      float other = s.filled > k ? rt.rings[n.offset + (p + len - 1) % len] : 0;
      y += (other - y) * (offset - k);
    }
    break;
  }
  case op_record:
    if (!s.started) {
      s.on = m;
      s.started = true;
    }
    if (b > 0)
      s.on = !m;
    if (c > 0)
      s.on = m;
    if (s.on) {
      rt.rings[n.offset + s.pos] = sample(a);
      s.pos = (s.pos + 1) % unsigned(n.v);
      if (s.filled < unsigned(n.v))
        s.filled++;
    }
    y = i;
    break;
  case op_asset:
    y = i;
    break;
  case op_grain:
  case op_sample:
    player(i);
    break;
  case op_analyse:
    analyse(i, a, b);
    break;
  case op_fft:
    fft(i, a);
    break;
  case op_dynamics: {
    float t = clamp(b), level = fabsf(a),
          release = 1 / clamp(c * 48000, 1, 1e6f);
    if (!m) {
      s.a = fmaxf(level, s.a * (1 - release));
      y = s.a > t ? a * t / s.a : a;
    } else {
      if (level >= t)
        s.on = true;
      else if (level < t * .7f)
        s.on = false;
      s.a = s.on ? 1 : s.a * (1 - release);
      y = a * s.a;
    }
    break;
  }
  }
}
} // namespace mado
