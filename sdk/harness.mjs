import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  compile,
  createEngine,
  decodeWav,
  errors,
  descriptor,
  inspect,
} from "./index.mjs";
const hash = (x) => createHash("sha256").update(x).digest("hex");
const modules = new Map();
export const tolerance = { absolute: 2e-5, relative: 2e-5, peak: 1 };
function integer(x, min, max) {
  if (!Number.isSafeInteger(x) || x < min || x > max) throw Error("PARAM");
  return x;
}
export function encode(trace) {
  const length = integer(trace.samples, 16, 480000);
  if (length % 16) throw Error("TIME");
  const wire = Buffer.alloc((length / 16) * 1136);
  const cv = new Int16Array(16),
    stereo = [0, 0];
  let change = 0,
    event = 0,
    control = 0,
    first = 0;
  const { changes = [], events = [], controls = [], probe = 0 } = trace;
  for (let k = 0; k < length; k += 16) {
    const p = (k / 16) * 1136;
    let flags = 0;
    while (controls[control]?.at === k) {
      const {
        route,
        mix = 1,
        midi,
        reset,
        disconnect,
        panic,
        skip,
        param,
        value,
      } = controls[control++];
      if (reset) {
        flags |= 1;
        first = 0;
      }
      if (disconnect) flags |= 2;
      if (panic) flags |= 4;
      if (midi !== undefined) flags |= midi ? 8 : 16;
      if (route !== undefined) {
        flags |=
          32 | (integer(["thru", "mix", "engine"].indexOf(route), 0, 2) << 6);
        wire.writeFloatLE(mix, p + 1132);
      }
      if (param !== undefined) {
        flags |= 256;
        wire.writeUInt32LE(integer(param, 0, 31), p + 1124);
        wire.writeFloatLE(value, p + 1128);
      }
      if (skip) flags |= 512;
    }
    wire.writeBigUInt64LE(BigInt(first), p);
    wire.writeUInt32LE(flags, p + 1116);
    wire.writeUInt32LE(integer(probe, 0, 127), p + 1120);
    let count = 0;
    for (let j = 0; j < 16; j++) {
      const at = k + j;
      while (changes[change]?.at === at) {
        const entry = changes[change++];
        for (const [lane, v] of Object.entries(entry.cv ?? {})) {
          if (!/^[A-P]$/.test(lane)) throw Error("PARAM");
          cv[lane.charCodeAt(0) - 65] = integer(v, -32768, 32767);
        }
        if (entry.stereo)
          for (let t = 0; t < 2; t++) {
            const v = entry.stereo[t];
            if (!Number.isFinite(v) || Math.abs(v) > 1) throw Error("PARAM");
            stereo[t] = v;
          }
      }
      while (events[event]?.at === at) {
        if (count === 29) throw Error("QUEUE");
        const {
          type,
          channel = 0,
          a = type === 1 || type === 2 ? cv[channel] : 0,
          b = 0,
          ordinal = count,
        } = events[event++];
        const q = p + 648 + 16 * count++;
        wire.writeBigUInt64LE(BigInt(first + j), q);
        wire[q + 8] = integer(type, 1, 17);
        wire[q + 9] = integer(channel, 0, 15);
        wire.writeInt16LE(integer(a, -32768, 32767), q + 10);
        wire.writeInt16LE(integer(b, -32768, 32767), q + 12);
        wire.writeUInt16LE(integer(ordinal, 0, 65535), q + 14);
      }
      for (let t = 0; t < 16; t++)
        wire.writeInt16LE(cv[t], p + 8 + j * 32 + t * 2);
      for (let t = 0; t < 2; t++)
        wire.writeFloatLE(stereo[t], p + 520 + j * 8 + t * 4);
    }
    wire.writeUInt32LE(count, p + 1112);
    first += 16;
  }
  if (
    change !== changes.length ||
    event !== events.length ||
    control !== controls.length
  )
    throw Error("TIME");
  return wire;
}
export async function parity(
  source,
  trace,
  {
    dir = process.env.MADO_BUILD_DIR ?? ".build/zm1",
    factory = false,
    arm = false,
    assets = [],
  } = {},
) {
  const bytes =
    source instanceof Uint8Array ? source : await compile(source, { factory });
  const { graph, usage, digest } = await inspect(bytes, { factory });
  const wire = encode(trace),
    len = Buffer.alloc(4);
  len.writeUInt32LE(bytes.length);
  // Optional PCM fixture for the host test runner only. Preserve the public
  // 1136-byte mailbox and pass identical material to WASM before each step.
  const attachments = new Map();
  const chunks = [len, descriptor(graph.meta), bytes];
  if (assets.length) {
    if (arm) throw Error("ASSET");
    for (const { at, slot, wav } of assets) {
      integer(at, 0, trace.samples - 1);
      integer(slot, 0, graph.meta.slots.length - 1);
      if (at % 16 || attachments.has(at)) throw Error("TIME");
      attachments.set(at, { slot, wav });
    }
    let total = 0;
    for (let at = 0; at < trace.samples; at += 16) {
      const header = Buffer.alloc(16);
      const start = (at / 16) * 1136;
      chunks.push(wire.subarray(start, start + 1136), header);
      const item = attachments.get(at);
      if (!item) continue;
      header.writeUInt32LE(item.slot + 1);
      if (item.wav === null) continue;
      const { pcm, frames, rate, channels } = decodeWav(item.wav);
      if ((total += pcm.length) > 8 * 192000 * 4) throw Error("SIZE");
      header.writeUInt32LE(frames, 4);
      header.writeUInt32LE(rate, 8);
      header.writeUInt32LE(channels, 12);
      chunks.push(pcm);
    }
  } else chunks.push(wire);
  const native = spawnSync(
    arm ? "python3" : dir + "/native",
    arm
      ? ["tests/parity/arm.py", dir + "/m7.elf"]
      : assets.length
        ? ["--trace-assets"]
        : [],
    {
      input: Buffer.concat(chunks),
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (native.error) {
    console.error(native.stderr?.toString());
    throw native.error;
  }
  if (native.status !== 0)
    throw Error(
      native.stderr?.toString() || errors[native.status] || "Runner failed",
    );
  if (!modules.has(dir))
    modules.set(dir, new WebAssembly.Module(readFileSync(dir + "/core.wasm")));
  const engine = await createEngine(modules.get(dir), bytes, { factory });
  const data = native.stdout;
  assert.ok(
    data.subarray(0, 416).equals(engine.header),
    "metadata/budget mismatch",
  );
  assert.ok(data.subarray(0, 400).equals(descriptor(graph.meta)));
  assert.deepEqual(
    [400, 404, 408].map((p) => data.readUInt32LE(p)),
    [usage.cost, usage.memory, usage.drawCommands],
  );
  const frames = [],
    pixels = [],
    events = [],
    warnings = new Set(),
    probes = [];
  const audio = new Float32Array(trace.samples * 2);
  let peak = 0,
    maxError = 0,
    held = 0,
    drops = 0,
    actions = 0,
    p = 416;
  const view = new DataView(
    engine.output.buffer,
    engine.output.byteOffset,
    632,
  );
  function compare(offset) {
    const a = data.readFloatLE(p + offset),
      b = view.getFloat32(offset, true);
    const delta = Math.abs(a - b);
    if (!(
      Number.isFinite(a) &&
      Number.isFinite(b) &&
      delta <= tolerance.absolute + tolerance.relative * Math.abs(a)
    ))
      throw Error("float mismatch " + a + " / " + b + " at " + (p + offset));
    maxError = Math.max(maxError, delta);
    return a;
  }
  for (let step = 0; step < wire.length; step += 1136) {
    const item = attachments.get((step / 1136) * 16);
    if (item) engine.attach(item.slot, item.wav);
    engine.input.set(wire.subarray(step, step + 1136));
    assert.equal(engine.step(), 0);
    assert.ok(
      data.subarray(p + 128, p + 616).equals(engine.output.subarray(128, 616)),
      "event or frame mismatch",
    );
    for (let j = 0; j < 32; j++) {
      const a = compare(4 * j);
      audio[(step / 1136) * 32 + j] = a;
      peak = Math.max(
        peak,
        Math.abs(a),
        Math.abs(view.getFloat32(4 * j, true)),
      );
    }
    probes.push([616, 620, 624].map(compare));
    held = data.readUInt32LE(p + 596);
    drops = data.readUInt32LE(p + 600);
    actions = Math.max(actions, data.readUInt32LE(p + 604));
    const status = data.readUInt32LE(p + 612);
    if (status) warnings.add(errors[status]);
    for (let j = 0; j < data.readUInt32LE(p + 592); j++) {
      const q = p + 128 + 16 * j;
      events.push({
        at: Number(data.readBigUInt64LE(q)),
        type: data[q + 8],
        channel: data[q + 9],
        a: data.readInt16LE(q + 10),
        b: data.readInt16LE(q + 12),
      });
    }
    const frame = data.readUInt32LE(p + 608);
    p += 632;
    if (frame) {
      const bytes = data.subarray(p, p + 4096),
        other = engine.front();
      assert.ok(
        bytes.equals(new Uint8Array(other.buffer, other.byteOffset, 4096)),
        "pixel mismatch",
      );
      frames.push(
        new Uint16Array(bytes.buffer, bytes.byteOffset, 2048).slice(),
      );
      pixels.push(hash(bytes));
      p += 4096;
    }
  }
  assert.equal(p, data.length);
  assert.ok(peak <= tolerance.peak && actions <= 64);
  return {
    audio,
    frames,
    events,
    probes,
    summary: {
      digest,
      usage: { ...usage, dspBytes: data.readUInt32LE(412), actions },
      peak,
      maxError,
      held,
      drops,
      warnings: [...warnings],
      audio: hash(audio),
      events: hash(JSON.stringify(events)),
      pixels,
    },
  };
}
