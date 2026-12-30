#include "internal.hpp"
namespace mado {
namespace {
struct Latch {
  int channel, key;
  bool on;
  uint64_t since;
};
struct Output {
  zm1_event queue[128];
  int count;
  bool enabled;
  Latch active[16];
  bool sustain[16], bend[16];
  uint64_t next;
} bus;
bool same(Latch l, zm1_event e) {
  return l.on && l.channel == e.channel && l.key == e.a;
}
void queue(zm1_event e) {
  if (!bus.enabled || !e.type || !action())
    return;
  if (e.type == ZM_CC)
    for (int j = 0; j < bus.count; j++) {
      auto &q = bus.queue[j];
      if (q.channel == e.channel && q.type == ZM_CC && q.a == e.a) {
        // Supersede the unsent event at the new event's FIFO position.
        memmove(&q, &q + 1, (--bus.count - j) * sizeof(q));
        break;
      }
    }
  if (bus.count >= (e.type == ZM_OFF ? 128 : 96)) {
    rt.fault = QUEUE;
    return;
  }
  bus.queue[bus.count++] = e;
}
void release(int channel, int key) {
  bus.queue[bus.count++] = {rt.now,       ZM_OFF, uint8_t(channel),
                            int16_t(key), 0,      0};
}
} // namespace
void flush() {
  bus.count = 0;
  for (auto l : bus.active)
    if (l.on)
      release(l.channel, l.key);
  for (uint8_t c = 0; c < 16; c++) {
    if (bus.sustain[c])
      bus.queue[bus.count++] = {rt.now, ZM_CC, c, 64, 0, 0};
    if (bus.bend[c])
      bus.queue[bus.count++] = {rt.now, ZM_BEND, c, 0, 0, 0};
  }
}
void restartMidi() {
  bus.next = 0;
  flush();
}
void midiEnable(bool enabled) {
  if (!enabled && bus.enabled)
    flush();
  bus.enabled = enabled;
}
void drain(Block &b) {
  if (bus.next < rt.now - 16)
    bus.next = rt.now - 16;
  while (bus.count && bus.next < rt.now && b.messages < 29) {
    auto e = bus.queue[0];
    if (bus.next < e.sample)
      bus.next = e.sample;
    if (bus.next >= rt.now)
      break;
    if (e.type == ZM_ON) {
      int j = -1;
      for (int i = 15; i >= 0; i--)
        if (!bus.active[i].on)
          j = i;
      for (int i = 0; i < 16; i++)
        if (same(bus.active[i], e)) {
          j = i;
          break;
        }
      if (j < 0) {
        j = 0;
        for (int k = 1; k < 16; k++)
          if (bus.active[k].since < bus.active[j].since)
            j = k;
      }
      if (bus.active[j].on) {
        auto l = bus.active[j];
        e = {bus.next, ZM_OFF, uint8_t(l.channel), int16_t(l.key), 0, 0};
      } else
        bus.active[j] = {e.channel, e.a, true, bus.next};
    }
    if (e.type == ZM_OFF)
      for (auto &l : bus.active)
        if (same(l, e))
          l.on = false;
    if (e.type == ZM_CC && e.a == 64)
      bus.sustain[e.channel] = e.b >= 64;
    if (e.type == ZM_BEND)
      bus.bend[e.channel] = e.a != 0;
    if (e.type == bus.queue[0].type) {
      --bus.count;
      memmove(bus.queue, bus.queue + 1, bus.count * sizeof(zm1_event));
    }
    e.sample = bus.next;
    e.ordinal = b.messages;
    b.sent[b.messages++] = e;
    int bytes = e.type == ZM_TICK                                 ? 1
                : (e.type == ZM_PRESSURE || e.type == ZM_PROGRAM) ? 2
                                                                  : 3;
    bus.next += (bytes * 48000 + 3124) / 3125;
  }
  for (auto l : bus.active)
    b.held += l.on;
}
void receive(zm1_event e) {
  rt.incoming[rt.received++] = e;
  if (e.type == ZM_START) {
    rt.ticks = 0;
    rt.running = true;
  }
  if (e.type == ZM_CONTINUE)
    rt.running = true;
  if (e.type == ZM_TICK && rt.running) {
    rt.ticks = (rt.ticks + 1) % 24;
    // Later ordinals may advance phase again before transport is read.
    rt.beat |= rt.ticks == 0;
  }
  auto c = e.channel;
  if (e.type == ZM_CC && e.a == 64)
    rt.sustain[c] = e.b >= 64;
  int selected = -1;
  for (int j = 0; j < plan.voices; j++) {
    auto &v = rt.voices[j];
    if (!v.on || v.channel != c)
      continue;
    if (e.type == ZM_ON && v.key == e.a)
      selected = j;
    if (e.type == ZM_OFF && v.key == e.a) {
      if (rt.sustain[c]) {
        v.sustained = true;
        continue;
      }
      v.on = false;
      v.edge = -1;
    }
    if (e.type == ZM_CC && (e.a == 123 || e.a == 120 ||
                            (e.a == 64 && !rt.sustain[c] && v.sustained))) {
      v.on = false;
      v.edge = -1;
    }
  }
  if (e.type == ZM_ON && plan.voices) {
    if (selected < 0)
      for (int j = 0; j < plan.voices; j++)
        if (!rt.voices[j].on) {
          selected = j;
          break;
        }
    if (selected < 0) {
      selected = 0;
      for (int j = 1; j < plan.voices; j++)
        if (rt.voices[j].age < rt.voices[selected].age)
          selected = j;
    }
    rt.voices[selected] = {++rt.age, e.a, c, e.b, 1, true, false};
  }
}
void messages(int i) {
  auto n = plan.nodes[i];
  auto &st = rt.st[i];
  float *z = out(i);
  int m = n.mode;
  switch (n.op) {
  case op_transport:
    *z = m ? 0 : float(rt.beat);
    if (m)
      for (int j = 0; j < rt.received; j++) {
        int t = rt.incoming[j].type;
        if (t == ZM_START || t == ZM_CONTINUE)
          *z = 1;
      }
    z[1] = m ? float(rt.running) : rt.ticks / 24.f;
    break;
  case op_midi:
    st.message = rt.received ? rt.incoming[rt.received - 1] : zm1_event{};
    break;
  case op_voice: {
    Voice v = rt.voices[int(n.v)];
    if (plan.nodes[src(i, 0)].op != op_midi) {
      auto e = rt.st[src(i, 0)].message;
      z[2] = 0;
      if (e.type == ZM_ON) {
        z[0] = e.a;
        z[1] = e.b / 127.f;
        z[2] = 1;
      }
      if (e.type == ZM_OFF && e.a == z[0])
        z[2] = -1;
      break;
    }
    if (!n.v && m) {
      for (int j = 0; j < plan.voices; j++) {
        auto w = rt.voices[j];
        if (w.on && (!v.on || (m == 1 ? w.age < v.age : w.key < v.key)))
          v = w;
      }
    }
    z[0] = v.key;
    z[1] = v.velocity / 127.f;
    z[2] = v.edge;
    break;
  }
  case op_midiValue: {
    const int types[] = {ZM_CC,    ZM_BEND,          ZM_PRESSURE, ZM_TICK,
                         ZM_START, ZM_POLY_PRESSURE, ZM_PROGRAM};
    bool raw = plan.nodes[src(i, 0)].op == op_midi;
    z[2] = 0;
    for (int j = 0; j < (raw ? rt.received : 1); j++) {
      auto e = raw ? rt.incoming[j] : rt.st[src(i, 0)].message;
      if ((e.type == types[m] || (m == 4 && e.type == ZM_CONTINUE)) &&
          (m || e.a == n.v)) {
        z[0] = m == 4 ? e.type : e.a;
        z[1] = e.b;
        z[2] = 1;
      }
    }
    break;
  }
  case op_midiOut: {
    st.message = {};
    float gate = in(i, 0);
    if (!gate)
      break;
    int a = int(in(i, 1)), b = int(clamp(in(i, 2), 0, 127));
    const uint8_t type[] = {ZM_ON, ZM_CC, ZM_BEND, ZM_PRESSURE, ZM_TICK};
    zm1_event e{rt.now,     type[m], uint8_t(n.v), int16_t(clamp(a, 0, 127)),
                int16_t(b), 0};
    if (!m) {
      if (gate < 0 && !st.on)
        break;
      if (st.on) {
        e.type = ZM_OFF;
        e.a = st.key;
        e.b = 0;
        st.on = false;
      }
      if (gate > 0) {
        if (e.type == ZM_OFF)
          st.last = 1;
        st.on = true;
        st.key = int(clamp(a, 0, 127));
        e.type = ZM_ON;
        e.a = st.key;
        e.b = b ? b : 1;
      }
    } else if (gate < 0)
      break;
    if (m == 2)
      e.a = int16_t(clamp(a, -8192, 8191));
    if (m >= 2)
      e.b = 0;
    if (m == 4)
      e.a = 0;
    st.message = e;
    break;
  }
  case op_send: {
    int source = src(i, 0);
    auto &s = rt.st[source];
    if (plan.nodes[source].op == op_midi) {
      for (int j = 0; j < rt.received; j++)
        queue(rt.incoming[j]);
    } else {
      if (s.last) {
        queue({rt.now, ZM_OFF, s.message.channel, int16_t(s.x), 0, 0});
        s.last = 0;
      }
      if (s.message.type == ZM_ON)
        s.x = s.message.a;
      queue(s.message);
    }
    break;
  }
  }
}
} // namespace mado
