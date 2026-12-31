// ZM1 types 11–14 are clock, Start, Continue and Stop.
const realtime = [0xf8, 0xfa, 0xfb, 0xfc];
export function parseMidi(data, channel) {
  const [status, a, b] = data;
  const index = realtime.indexOf(status);
  if (index >= 0 && data.length === 1) return [11 + index, 0, 0, 0];
  const ch = status & 15,
    kind = status >> 4;
  if (
    kind < 8 ||
    kind > 14 ||
    (channel !== -1 && channel !== ch) ||
    data.length !== ([12, 13].includes(kind) ? 2 : 3) ||
    a > 127 ||
    b > 127
  )
    return;
  if (kind === 14) return [9, ch, a + (b << 7) - 8192, 0];
  return [
    kind === 9 && !b ? 7 : [7, 6, 16, 8, 17, 10][kind - 8],
    ch,
    a,
    b ?? 0,
  ];
}
export class Output {
  constructor(port) {
    this.port = port;
    this.notes = new Map();
    this.pedals = new Set();
    this.bends = new Set();
  }
  send([t, c, a, b]) {
    let data;
    if (t >= 11 && t <= 14) data = [realtime[t - 11]];
    else if (t === 16) data = [0xa0 + c, a, b];
    else if (t === 17) data = [0xc0 + c, a];
    else if (t === 9) data = [224 + c, (a + 8192) & 127, (a + 8192) >> 7];
    else if (t === 10) data = [208 + c, a];
    else if (t === 6 || t === 7 || t === 8)
      data = [{ 6: 144, 7: 128, 8: 176 }[t] + c, a, b];
    else return;
    this.port.send(data);
    const key = c * 128 + a;
    if (t === 6) this.notes.set(key, [128 + c, a, 0]);
    if (t === 7) this.notes.delete(key);
    if (t === 8 && a === 64) this.pedals[b >= 64 ? "add" : "delete"](c);
    if (t === 9) this.bends[a ? "add" : "delete"](c);
  }
  async close() {
    const releases = [
      ...this.notes.values(),
      ...[...this.pedals].map((c) => [176 + c, 64, 0]),
      ...[...this.bends].map((c) => [224 + c, 0, 64]),
    ];
    let error;
    try {
      if (this.port.state === "disconnected" && releases.length)
        throw Error("MIDI 解放未確認 " + releases.length);
      this.port.clear();
      for (const msg of releases) this.port.send(msg);
    } catch (e) {
      error = e;
    }
    await this.port.close();
    if (error) throw error;
  }
}
