#include "internal.hpp"
namespace mado {
Runtime rt;
Plan plan;
static_assert(sizeof(Runtime) - sizeof(rt.rings) < 750 * 1024);
Budget budget() { return plan.usage; }
Metadata metadata() { return plan.meta; }
uint64_t epoch() { return rt.now; }
float monitor(unsigned i, unsigned j) {
  return i < unsigned(plan.n) && j < 3 ? out(i)[j] : 0;
}
static bool index(float v, int n) { return v >= 0 && v < n && int(v) == v; }
Error loadVerified(const uint8_t *file, size_t len, const Metadata &meta,
                   uint8_t available) {
  if (!file || len < 44)
    return TRUNCATED;
  if (len > 65536)
    return SIZE;
  if (memcmp(file, "MADO", 4))
    return FORMAT;
  if (file[4] != 1 || file[5])
    return VERSION;
  Plan p{};
  p.meta = meta;
  p.n = file[6] + 256 * file[7];
  if (p.n < 1 || p.n > 128)
    return BUDGET;
  uint32_t length;
  memcpy(&length, file + 8, 4);
  if (length > len || length + 44 + p.n * 16 != len)
    return TRUNCATED;
  if (meta.capabilities & ~available)
    return CAPABILITY;
  if (!meta.seed || meta.parameters > 32 || meta.slots > 8 || meta.reserved)
    return PARAM;
  for (int i = 0; i < meta.parameters; i++) {
    auto r = meta.ranges[i];
    if (!(r.min >= -1e6f && r.min <= r.value && r.value <= r.max &&
          r.max <= 1e6f))
      return PARAM;
  }
  for (int i = 0; i < meta.slots; i++)
    if (meta.fallback[i] > 2)
      return PARAM;
  auto data = file + 12 + length;
  for (int i = 0; i < p.n; i++)
    if (!data[i * 16] || data[i * 16] > op_state)
      return OPCODE;
  int draws[128]{}, audioSinks = 0, frames = 0, spectra = 0, fields = 0,
                    grains = 0;
  for (int i = 0; i < p.n; i++) {
    const auto r = data + i * 16;
    Node &n = p.nodes[i];
    n.op = r[0];
    n.mode = r[1];
    memcpy(&n.v, r + 2, 4);
    auto &t = spec[n.op];
    if (n.mode >= t.modes)
      return PORT;
    if ((t.cap & ~meta.capabilities) ||
        ((n.op == op_transport || (n.op == op_sequence && n.mode == 3)) &&
         !(meta.capabilities & 4)))
      return CAPABILITY;
    if (!isfinite(n.v) || fabsf(n.v) > 1e6f)
      return PARAM;
    if (n.v == 0 && signbit(n.v))
      return CANONICAL;
    int limit = t.limit[n.mode];
    if (limit == -1)
      limit = meta.parameters;
    else if (limit == -2)
      limit = meta.slots;
    if (limit >= 0 && !index(n.v, limit ? limit : 1))
      return PARAM;
    if (!limit && (n.op == op_param || n.op == op_asset))
      return PARAM;
    if (limit == -3) {
      if (n.v < 16 || !index(n.v, 192001))
        return PARAM;
      n.offset = p.usage.ringBytes / 4;
      p.usage.ringBytes += 4 * unsigned(n.v);
    }
    p.usage.cost += t.cost;
    if (p.usage.cost > 512 || p.usage.ringBytes > sizeof(rt.rings))
      return BUDGET;

    if (n.op == op_field)
      n.offset = fields++;
    if (n.op == op_grain && ++grains > 16)
      return BUDGET;
    int d = 1;
    for (int j = 0; j < 5; j++) {
      int k = r[j * 2 + 6], port = r[j * 2 + 7];
      if (j >= int(strlen(t.in))) {
        if (k != 255 || port != 255)
          return CANONICAL;
        continue;
      }
      if (k >= p.n)
        return PORT;
      const auto outputs = spec[data[k * 16]].out;
      if (port >= int(strlen(outputs)) || outputs[port] != t.in[j])
        return PORT;
      if (k >= i && (j != 0 || (n.op != op_previous && n.op != op_delay)))
        return CYCLE;
      n.ref[j] = k * 3 + port;
      if (t.in[j] == 'v')
        d += draws[k];
    }
    if (d > 4096)
      return BUDGET;
    draws[i] = d;
    if (n.op == op_raster && n.mode >= 2)
      p.gridSnapshot[n.ref[0] / 3] = true;
    if (n.op == op_fft) {
      p.transform[i] = i;
      for (int k = 0; k < i; ++k)
        if (p.nodes[k].op == op_fft && p.nodes[k].ref[0] == n.ref[0]) {
          p.transform[i] = k;
          break;
        }
      if (p.transform[i] == i)
        n.offset = spectra++;
      unsigned feature = n.mode == 2 ? 16 : 8 * n.mode + int(n.v);
      p.features[p.transform[i]] |= 1u << feature;
    }
    if (n.op == op_previous || n.op == op_delay)
      p.commit[p.commits++] = i;
    if (n.op != op_const && n.op != op_idle && n.op != op_silence &&
        n.op != op_geometry && n.op != op_layer && n.op != op_display)
      p.tick[p.ticks++] = i;
    if (n.op == op_out)
      audioSinks++;
    if (n.op == op_display) {
      frames++;
      p.root = i;
      p.usage.commands = d;
    }
  }
  if (frames != 1 || audioSinks != 1)
    return OUTPUT;
  // Only paths to a sink may size the MIDI allocator. Walk backwards
  // including delayed feedback, visiting each node once at load time.
  bool live[128]{};
  int work[128], top = 0;
  auto mark = [&](int i) {
    if (!live[i]) {
      live[i] = true;
      work[top++] = i;
    }
  };
  for (int i = 0; i < p.n; ++i) {
    auto op = p.nodes[i].op;
    if (op == op_out || op == op_display || op == op_send)
      mark(i);
  }
  while (top) {
    auto &node = p.nodes[work[--top]];
    if (node.op == op_voice && p.nodes[node.ref[0] / 3].op == op_midi &&
        node.v >= p.voices)
      p.voices = int(node.v) + 1;
    if (node.op == op_sequence && node.mode == 3) {
      auto &length = p.nodes[node.ref[1] / 3];
      int slots = length.op == op_const ? int(clamp(length.v, 1, 16)) : 16;
      if (slots > p.voices)
        p.voices = slots;
    }
    for (int j = 0; spec[node.op].in[j]; ++j)
      mark(node.ref[j] / 3);
  }
  p.usage.stateBytes = 512 * 1024;
  plan = p;
  prepareVisual();
  reset();
  return OK;
}
static void clearState() {
  flush();
  memset(rt.st, 0, plan.n * sizeof(State));
  memset(rt.ports, 0, sizeof(rt.ports));
  memset(rt.voices, 0, sizeof(rt.voices));
  memset(rt.sustain, 0, sizeof(rt.sustain));
  memset(rt.strikes, 0, sizeof(rt.strikes));
  // Arena readers use their fill counters to invalidate old history.
  rt.pending = rt.queued = rt.ticks = rt.received = rt.ramp = 0;
  rt.age = 0;
  rt.nextTimer = 0;
  for (int i = 0; i < 256; ++i)
    rt.freeTimers[i] = i;
  rt.beat = rt.running = false;
  rt.mix = rt.target = 0;
  rt.fault = OK;
  for (int i = 0; i < plan.n; i++) {
    rt.st[i].rng = seedFor(plan.meta.seed, i);
    if (plan.nodes[i].op == op_const)
      *out(i) = plan.nodes[i].v;
  }
}
void panic() {
  clearState();
  midiEnable(false);
}
void disconnect() {
  panic();
  memset(rt.slots, 0, sizeof(rt.slots));
}
void reset() {
  disconnect();
  memset(rt.high, 0, sizeof(rt.high));
  rt.now = 0;
  restartMidi();
  for (int i = 0; i < plan.meta.parameters; i++)
    rt.params[i] = plan.meta.ranges[i].value;
  visualReset();
}
Error parameter(unsigned i, float value) {
  if (i >= plan.meta.parameters)
    return PARAM;
  auto r = plan.meta.ranges[i];
  if (!(r.min <= value && value <= r.max))
    return PARAM;
  rt.params[i] = value;
  return OK;
}
Error route(Route selected, float amount) {
  if (!(amount >= 0 && amount <= 1) || selected < Thru || selected > Engine)
    return PARAM;
  rt.target = selected == Thru ? 0 : selected == Engine ? 1 : amount;
  rt.delta = (rt.target - rt.mix) / 240;
  rt.ramp = 240;
  return OK;
}
Error attach(unsigned i, Source s) {
  if (i >= plan.meta.slots)
    return PARAM;
  Slot &slot = rt.slots[i];
  if (!s.pcm) {
    slot.removing = true;
    return ASSET;
  }
  if (!s.frames || s.frames > 192000 || (s.channels != 1 && s.channels != 2) ||
      (s.rate != 48000 && s.rate != 44100))
    return ASSET;
  slot = {s, 0, false};
  return OK;
}
Error enqueue(zm1_event e) {
  if (e.sample < rt.now)
    return TIME;
  if (e.channel >= 16 || e.type < 1 || e.type > 17)
    return FORMAT;
  if (e.type <= 2) {
    if (e.b)
      return PARAM;
  } else if (e.type <= 5) {
    if (e.channel > 1 || e.b || (e.type != ZM_TURN && e.a))
      return PARAM;
  } else if (e.type >= 11 && e.type <= 15) {
    if (e.channel || e.a || e.b)
      return PARAM;
  } else if (e.type == ZM_BEND) {
    if (e.a < -8192 || e.a > 8191 || e.b)
      return PARAM;
  } else if (e.a < 0 || e.a > 127 || e.b < 0 || e.b > 127 ||
             ((e.type == ZM_PRESSURE || e.type == ZM_PROGRAM) && e.b))
    return PARAM;
  if (e.type == ZM_ON && !e.b)
    e.type = ZM_OFF;
  int count = 0;
  for (int i = rt.queued - 1; i >= 0; i--) {
    auto prev = rt.events[i];
    if (prev.sample > e.sample ||
        (prev.sample == e.sample && prev.ordinal >= e.ordinal))
      return TIME;
    if (prev.sample / 16 != e.sample / 16)
      break;
    count++;
  }
  if (count >= 29 || rt.queued + rt.pending >= 256) {
    panic();
    return QUEUE;
  }
  rt.events[rt.queued++] = e;
  return OK;
}
static void trackGates(const zm1_slice &s, int k) {
  for (int j = 0; j < 16; j++) {
    bool h = rt.high[j];
    int mv = s.mv[k][j];
    rt.high[j] = h ? mv > 1000 : mv >= 2000;
    rt.edges[j] = int(rt.high[j]) - int(h);
  }
}
static bool inputs(int16_t *mv) {
  memset(rt.turn, 0, sizeof(rt.turn));
  memset(rt.push, 0, sizeof(rt.push));
  rt.received = 0;
  rt.beat = false;
  for (auto &voice : rt.voices)
    voice.edge = 0;
  int n = 0;
  while (n < rt.queued && rt.events[n].sample == rt.now)
    n++;
  // Panic aborts the queue. Stop is a transport event and preserves
  // accepted external work, including later ordinals at this timestamp.
  for (int i = 0; i < n; ++i)
    if (rt.events[i].type == ZM_PANIC) {
      panic();
      return false;
    }
  // A deferred attack moves at most once, so at most 2*n visits.
  for (int i = 0, visits = 0; i < n && visits < 2 * n; ++i, ++visits) {
    auto e = rt.events[i];
    if (e.type == ZM_STOP) {
      int phase = rt.ticks, queued = rt.queued;
      panic();
      rt.ticks = phase;
      rt.queued = queued;
      continue;
    }
    // Defer only conflicting attacks. Never move an Off across a pedal.
    if (e.type == ZM_ON) {
      int last = i;
      for (int j = i + 1; j < n; ++j) {
        auto q = rt.events[j];
        if (q.type == ZM_STOP)
          break;
        if (q.type == ZM_OFF && q.a == e.a && q.channel == e.channel)
          last = j;
      }
      if (last != i) {
        memmove(rt.events + i, rt.events + i + 1, (last - i) * sizeof(e));
        rt.events[last] = e;
        --i;
        continue;
      }
    }
    if (e.type <= 2) {
      // The event carries a calibrated observation at this sample only.
      // The next ADC row resumes normal hysteresis from the explicit edge.
      mv[e.channel] = e.a;
      rt.high[e.channel] = e.type == ZM_RISE;
      rt.edges[e.channel] = e.type == ZM_RISE ? 1 : -1;
    } else if (e.type == ZM_TURN)
      rt.turn[e.channel] += e.a;
    else if (e.type <= 5)
      rt.push[e.channel] = e.type == ZM_DOWN ? 1 : -1;
    else
      receive(e);
  }
  if (n) {
    rt.queued -= n;
    memmove(rt.events, rt.events + n, rt.queued * sizeof(zm1_event));
  }
  return true;
}
Error audio(const zm1_slice &s, Block &b) {
  b = {};
  if (!plan.n || s.first != rt.now || rt.now > UINT64_MAX - 48016) {
    panic();
    return TIME;
  }
  rt.actions = 0;
  rt.assetWarning = false;
  Error result = OK;
  for (int k = 0; k < 16; k++, rt.now++) {
    float dry[2] = {sample(s.stereo[k][0]), sample(s.stereo[k][1])}, wet[2]{};
    // A failed slice suppresses generation, but gate hysteresis must
    // observe every intervening sample before the next slice starts.
    trackGates(s, k);
    int16_t mv[16];
    memcpy(mv, s.mv[k], sizeof(mv));
    if (result == OK && inputs(mv)) {
      for (auto &slot : rt.slots)
        if (slot.source.pcm) {
          if (slot.removing) {
            if (--slot.blend <= 0)
              slot = {};
          } else if (slot.blend < 240)
            slot.blend++;
        }
      for (int t = 0; t < plan.ticks; t++) {
        int i = plan.tick[t];
        auto &n = plan.nodes[i];
        auto z = out(i);
        switch (n.op) {
        case op_cv:
          z[0] = mv[int(n.v)];
          z[1] = rt.edges[int(n.v)];
          break;
        case op_stereo:
          z[0] = dry[0];
          z[1] = dry[1];
          break;
        case op_encoder:
          z[0] = rt.turn[n.mode];
          z[1] = rt.push[n.mode];
          break;
        case op_param:
          *z = rt.params[int(n.v)];
          break;
        case op_out:
          wet[0] = sample(in(i, 0));
          wet[1] = sample(in(i, 1));
          break;
        case op_transport:
        case op_midi:
        case op_midiOut:
        case op_send:
        case op_voice:
        case op_midiValue:
          messages(i);
          break;
        case op_previous:
          *z = rt.st[i].a;
          break;
        case op_noise: {
          auto &state = rt.st[i];
          if (in(i, 0) > 0) {
            state.rng = seedFor(plan.meta.seed, i);
            state.a = 0;
          }
          z[1] = random01(state.rng);
          z[0] = n.mode == 2 ? z[1] : z[1] * 2 - 1;
          // With |white| <= 1 this recurrence stays inside +/-4.
          if (n.mode == 1)
            z[0] = state.a = .94f * state.a + .24f * z[0];
          continue;
        }
        case op_fft:
          // Only publication changes the held feature. Its producer
          // bounds it once, and availability is always zero or one.
          fft(i, in(i, 0));
          continue;
        case op_gain:
          *z = safe(in(i, 0) * (n.mode ? sqrtf(clamp(in(i, 1))) : in(i, 1)));
          continue;
        case op_field:
          // Field outputs are normalized cell energy and a boolean edge.
          visualTick(i);
          if (!z[1] || action())
            continue;
          break;
        case op_particle:
        case op_color:
        case op_raster:
          visualTick(i);
          break;
        default:
          if ((n.op >= op_math && n.op <= op_noise) || n.op >= op_schedule)
            controls(i);
          else
            dsp(i);
        }
        // Only numeric ports need bounding. Values not produced by this
        // opcode stay zero from reset.
        z[0] = safe(z[0]);
        if (spec[n.op].out[0] && spec[n.op].out[1]) {
          z[1] = safe(z[1]);
          if (spec[n.op].out[2])
            z[2] = safe(z[2]);
        }
        switch (n.op) {
        case op_logic:
        case op_sequence:
        case op_particle:
          if (z[1])
            action();
          break;
        case op_clock:
        case op_events:
          if (z[0])
            action();
          break;
        default:
          break;
        }
        if (rt.fault != OK) {
          result = rt.fault;
          panic();
          break;
        }
      }
      if (result == OK) {
        for (int t = 0; t < plan.commits; t++) {
          int i = plan.commit[t];
          auto &n = plan.nodes[i];
          auto &st = rt.st[i];
          if (n.op == op_previous)
            st.a = in(i, 0);
          if (n.op == op_delay) {
            rt.rings[n.offset + st.pos] = in(i, 0);
            if (++st.pos == unsigned(n.v))
              st.pos = 0;
            if (st.filled < unsigned(n.v))
              st.filled++;
          }
        }
        if (!(rt.now % 1600))
          snapshot();
      }
    }
    if (rt.ramp) {
      rt.mix += rt.delta;
      if (!--rt.ramp)
        rt.mix = rt.target;
    }
    for (int j = 0; j < 2; j++)
      b.stereo[k][j] = sample(dry[j] * (1 - rt.mix) + wet[j] * rt.mix);
  }
  drain(b);
  b.actions = rt.actions;
  b.drops = dropped();
  return result == OK && rt.assetWarning ? ASSET : result;
}
} // namespace mado
