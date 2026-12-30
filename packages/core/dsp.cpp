#include "internal.hpp"
namespace mado {
void fft(int i, float x) {
  auto &n = plan.nodes[i];
  // All features of the same signal share one transform and prior frame.
  int owner = plan.transform[i];
  auto &s = rt.st[owner];
  auto z = out(i);
  unsigned feature = n.mode == 2 ? 16 : 8 * n.mode + int(n.v);
  if (owner != i) {
    z[1] = out(owner)[1];
    if (z[1])
      z[0] = safe(s.history[feature]);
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
    // A real 1024-point DFT needs only one 512-point complex FFT.
    // Use the real component for even samples and imaginary for odd.
    if (phase < 64) {
      unsigned start = pos - phase;
      for (unsigned k = phase * 16; k < phase * 16 + 16; k += 2) {
        int j = reverse10[k];
        if (!s.started && k < 512) {
          r[j] = im[j] = 0;
        } else {
          unsigned p = (start + k) & 1023;
          r[j] = data[p] * hann[k];
          im[j] = data[p + 1] * hann[k + 1];
        }
      }
      if (!phase) {
        memset(s.history, 0, 17 * sizeof(float));
        s.a = s.b = 0;
      }
    } else if (phase < 352) {
      auto work = butterflies + (phase - 64) * 8;
      for (int j = 0; j < 8; ++j) {
        auto [a, b, t] = work[j];
        float cs = wave[t + 512], sn = -wave[t];
        float u = r[b] * cs - im[b] * sn, v = r[b] * sn + im[b] * cs;
        r[b] = r[a] - u;
        r[a] += u;
        im[b] = im[a] - v;
        im[a] += v;
      }
    } else {
      // Split the conjugate pair and apply the final real-FFT twiddle.
      // 512 bins over 160 samples, at most four per sample.
      int first = (phase - 352) * 16 / 5;
      int end = (phase - 351) * 16 / 5;
      unsigned mask = plan.features[i];
      for (int k = first ? first : 1; k < end; ++k) {
        int band = k < 4 ? 0 : 30 - __builtin_clz(unsigned(k));
        unsigned selected = mask >> band;
        if (!(mask & 65536) && !(selected & 257))
          continue;
        float cs = wave[2 * k + 512], sn = wave[2 * k];
        float a = r[k], b = r[512 - k], c = im[k], d = im[512 - k];
        float re = a + b + cs * (c + d) - sn * (a - b);
        float imag = c - d - sn * (c + d) - cs * (a - b);
        float mag = sqrtf(re * re + imag * imag) / 512;
        if (mask & 65536) {
          s.a += mag;
          s.b += mag * k;
        }
        if (selected & 1)
          s.history[band] += mag;
        if (selected & 256) {
          float rise = mag - (s.started ? prior[k] : 0);
          if (rise > 0)
            s.history[band + 8] += rise;
          prior[k] = mag;
        }
      }
      if (phase == 511) {
        s.history[16] = s.a ? s.b * 46.875f / s.a : 0;
        z[0] = safe(s.history[feature]);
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
// Map the next read position between half-open regions. Rounding a
// position just below the end must not spill into the following slice.
static float remap(float p, float lo, float hi, float begin, float end) {
  float mapped = begin + ((p - lo) / (hi - lo)) * (end - begin);
  return mapped < end ? mapped : nextafterf(end, begin);
}
template <class Reader>
static float interpolate(float cursor, float end, Reader read) {
  int p = int(cursor);
  float a = read(p);
  return p + 1 < end ? a + (read(p + 1) - a) * (cursor - p) : a;
}
static float assetSample(int slot, int channel, const State &s, bool slice) {
  const auto &t = rt.slots[slot];
  if (!t.source.pcm || t.removing)
    rt.assetWarning = true;
  float pcm = 0;
  if (t.source.pcm) {
    const auto &a = t.source;
    pcm = interpolate(s.a, s.c, [&](int p) {
      return a.pcm[p * a.channels + channel % a.channels] / 32768.f;
    });
    if (t.blend == 240)
      return pcm;
  }
  // During the crossfade, play the fallback at the same fractional
  // position in the latched region as when it becomes the sole source.
  float begin = slice ? s.key * 256 : 0;
  float end = slice ? begin + 256 : 4096;
  float cursor = s.filled == 4096 ? s.a : remap(s.a, s.b, s.c, begin, end);
  float f = interpolate(cursor, end, [&](int p) { return fallback(slot, p); });
  return f + (pcm - f) * (t.blend / 240.f);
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
  bool trigger = gate > 0 || (!s.started && (loop || scrub));
  if (trigger) {
    s.started = s.on = true;
    s.pos = 0;
    s.key = pos < 1 ? int(pos * 16) : 15;
  }
  if (trigger || (s.on && buf.op == op_asset && frames != s.filled)) {
    float begin = slice ? s.key * frames / 16 : 0;
    float end = slice ? (s.key + 1) * frames / 16 : frames;
    // Even the shortest legal PCM needs a valid frame for its region.
    if (buf.op == op_asset && end <= begin)
      end = begin + 1;
    if (trigger)
      s.a = slice ? begin : pos * (frames - 1);
    else
      s.a = remap(s.a, s.b, s.c, begin, end);
    s.b = begin;
    s.c = end;
    s.filled = frames;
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
  if (buf.op == op_asset)
    z[0] = assetSample(int(buf.v), int(n.v), s, slice);
  else {
    auto &record = rt.st[k];
    unsigned start = frames == unsigned(buf.v) ? record.pos : 0;
    z[0] = interpolate(s.a, s.c, [&](int p) {
      unsigned offset = (start + unsigned(p) % frames) % unsigned(buf.v);
      return rt.rings[buf.offset + offset];
    });
  }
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
