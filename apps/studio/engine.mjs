import { decodeWav, errors } from "../../sdk/index.mjs";
export function tone() {
  const b = new Uint8Array(44 + 9600),
    v = new DataView(b.buffer);
  for (const [p, s] of [
    [0, "RIFF"],
    [8, "WAVEfmt "],
    [36, "data"],
  ])
    b.set(new TextEncoder().encode(s), p);
  for (const [p, x] of [
    [4, b.length - 8],
    [16, 16],
    [24, 48000],
    [28, 96000],
    [40, 9600],
  ])
    v.setUint32(p, x, true);
  for (const [p, x] of [
    [20, 1],
    [22, 1],
    [32, 2],
    [34, 16],
  ])
    v.setUint16(p, x, true);
  for (let i = 0; i < 4800; i++)
    v.setInt16(
      44 + i * 2,
      12000 * Math.sin((i * Math.PI) / 60) * (1 - i / 4800),
      true,
    );
  return b;
}
export class Engine {
  constructor(k) {
    this.k = k;
    this.input = new DataView(
      k.input.buffer,
      k.input.byteOffset,
      k.input.length,
    );
    this.output = new DataView(
      k.output.buffer,
      k.output.byteOffset,
      k.output.length,
    );
    this.cv = new Int16Array(16);
    this.grid = new Uint8Array(128);
    this.events = [];
    this.changes = [];
    this.lastChange = new Float64Array(16).fill(-1);
    this.first = this.flags = 0;
    this.start = -1;
    this.source = "none";
    this.mix = 0.5;
    this.peak = [0, 0];
  }
  admit(data) {
    if (data.cv) this.cv.set(data.cv);
    if (data.grid) this.grid.set(data.grid);
    if (data.route !== undefined) {
      this.flags = (this.flags & ~224) | 32 | (data.route << 6);
      this.mix = data.mix;
    }
    if (data.midi !== undefined)
      this.flags = (this.flags & ~24) | (data.midi ? 8 : 16);
    if (data.play !== undefined) this.start = data.play ? this.first : -1;
    if (data.file) {
      const f = decodeWav(data.file);
      this.file = {
        ...f,
        view: new DataView(f.pcm.buffer, f.pcm.byteOffset, f.pcm.byteLength),
      };
    }
    // A fresh worker can receive a retained WAV while another source is active.
    if (data.source || data.file) {
      this.source = data.source ?? "file";
      if (this.source === "file") this.origin = this.first;
    }
    if ("asset" in data) {
      const code = this.k.attach(data.slot, data.asset);
      if (code) return errors[code];
    }
    if (data.event || data.change) {
      if (this.events.length + this.changes.length >= 256) throw Error("QUEUE");
      const at = data.at ?? this.first;
      if (at < this.first || !Number.isSafeInteger(at)) throw Error("TIME");
      if (data.change) {
        const [lane, mv] = data.change;
        // Preserve the two edges of a fast click even if both arrive in one packet.
        const sample = Math.max(at, this.lastChange[lane] + 1);
        this.lastChange[lane] = sample;
        this.changes.push({ sample, lane, mv });
        this.changes.sort((a, b) => a.sample - b.sample);
        return;
      }
      this.events.push({ at, event: data.event });
      this.events.sort((a, b) => a.at - b.at);
    }
  }
  stereo(n, c) {
    if (this.source === "probe")
      return 0.18 * Math.sin((2 * Math.PI * n * (c ? 330 : 220)) / 48000);
    if (this.source === "file" && this.file) {
      const f = this.file,
        x = ((n - this.origin) * f.rate) / 48000,
        i = Math.floor(x);
      if (i >= f.frames) return 0;
      const p = 2 * (i * f.channels + (f.channels === 1 ? 0 : c)),
        v = f.view.getInt16(p, true);
      return (
        (v +
          (x - i) *
            ((i + 1 < f.frames
              ? f.view.getInt16(p + 2 * f.channels, true)
              : 0) -
              v)) /
        32768
      );
    }
    return 0;
  }
  step(audio, offset, emit) {
    const k = this.k,
      v = this.input,
      o = this.output,
      s = this.first;
    k.input.fill(0);
    v.setBigUint64(0, BigInt(s), true);
    // K consumes STOP at its event sample, even when MIDI places it mid-slice.
    const stop = this.events.find((e) => e.at < s + 16 && e.event[0] === 14);
    for (let j = 0; j < 16; j++) {
      if (stop?.at === s + j) this.start = -1;
      const n = s + j,
        t = n - this.start,
        step = Math.floor(t / 6000) % 16;
      while (this.changes.length && this.changes[0].sample === n) {
        const { lane, mv } = this.changes.shift();
        this.cv[lane] = mv;
      }
      for (let c = 0; c < 16; c++) {
        const on =
          c < 8 &&
          this.start >= 0 &&
          t % 6000 < 2400 &&
          this.grid[16 * c + step];
        v.setInt16(8 + j * 32 + c * 2, on ? 5000 : this.cv[c], true);
      }
      for (let c = 0; c < 2; c++)
        v.setFloat32(520 + 8 * j + 4 * c, this.stereo(n, c), true);
    }
    let count = 0;
    while (this.events.length && this.events[0].at < s + 16) {
      if (count === 29) throw Error("QUEUE");
      const {
          at,
          event: [type, ch = 0, a = 0, b = 0],
        } = this.events.shift(),
        p = 648 + 16 * count;
      v.setBigUint64(p, BigInt(at), true);
      v.setUint8(p + 8, type);
      v.setUint8(p + 9, ch);
      v.setInt16(p + 10, a, true);
      v.setInt16(p + 12, b, true);
      v.setUint16(p + 14, count++, true);
    }
    v.setUint32(1112, count, true);
    v.setUint32(1116, this.flags | 512, true);
    v.setFloat32(1132, this.mix, true);
    this.flags = 0;
    const code = k.step();
    if (code) throw Error(errors[code]);
    this.first += 16;
    if (stop) emit({ stopped: stop.at });
    for (let i = 0; i < 32; i++) {
      const x = o.getFloat32(4 * i, true);
      if (!Number.isFinite(x) || Math.abs(x) > 1) throw Error("OUTPUT");
      audio[offset + i] = x;
      this.peak[i % 2] = Math.max(this.peak[i % 2], Math.abs(x));
    }
    for (let i = 0; i < o.getUint32(592, true); i++) {
      const p = 128 + i * 16;
      emit({
        sent: [
          o.getUint8(p + 8),
          o.getUint8(p + 9),
          o.getInt16(p + 10, true),
          o.getInt16(p + 12, true),
        ],
        at: Number(o.getBigUint64(p, true)),
      });
    }
    if (s % 1600 === 0 && k.render()) {
      emit({
        frame: k.front().slice(),
        snapshot: s,
        first: this.first,
        peak: [...this.peak],
        step: this.start < 0 ? -1 : Math.floor((s - this.start) / 6000) % 16,
        warning: errors[o.getUint32(612, true)],
      });
      this.peak.fill(0);
    }
  }
}
