// Ten K slices per packet. Fractional phase is exact again at every packet boundary.
export class Converter {
  constructor(rate) {
    if (rate !== 44100 && rate !== 48000) throw Error("CAPABILITY");
    this.length = rate / 300;
    this.history = new Float32Array(384);
    this.bank = Array.from({ length: 147 }, (_, p) => {
      const taps = new Float64Array(33);
      let total = 0;
      for (let i = 0; i < 33; i++) {
        const x = (i + p / 147 - 16) * 0.88;
        total += taps[i] =
          (x ? Math.sin(Math.PI * x) / (Math.PI * x) : 1) *
          (0.5 - 0.5 * Math.cos((i * Math.PI) / 16));
      }
      return taps.map((v) => v / total);
    });
  }
  convert(src, dst) {
    if (this.length === 160) {
      dst.set(src);
      return;
    }
    const h = this.history;
    h.set(src, 64);
    for (let i = 0; i < 147; i++) {
      const pos = 32 + Math.floor((i * 160) / 147),
        taps = this.bank[(i * 160) % 147];
      for (let c = 0; c < 2; c++) {
        let sum = 0;
        for (let k = 0; k < 33; k++) sum += h[2 * (pos - k) + c] * taps[k];
        dst[2 * i + c] = Math.max(-1, Math.min(1, sum));
      }
    }
    h.copyWithin(0, 320);
  }
}
export class Ring {
  constructor(port) {
    this.port = port;
    this.q = new Array(8);
    this.read = this.count = this.offset = 0;
    this.running = false;
    this.closed = false;
  }
  push(packet) {
    if (this.closed) return;
    if (this.count === 8) {
      this.stop();
      return;
    }
    this.q[(this.read + this.count++) % 8] = packet;
    if (this.count === 8) this.running = true;
  }
  stop() {
    this.closed = true;
    this.running = false;
    this.q.fill(null);
    this.count = this.offset = 0;
  }
  play(left, right) {
    left.fill(0);
    right.fill(0);
    if (!this.running) return;
    for (let i = 0; i < left.length; i++) {
      if (!this.count) {
        this.stop();
        this.port.postMessage("underrun");
        return;
      }
      const p = this.q[this.read];
      left[i] = p.audio[this.offset++];
      right[i] = p.audio[this.offset++];
      if (this.offset === p.audio.length) {
        this.q[this.read] = null;
        this.read = (this.read + 1) % 8;
        this.count--;
        this.offset = 0;
        this.port.postMessage(p, p.transfer);
      }
    }
  }
}
