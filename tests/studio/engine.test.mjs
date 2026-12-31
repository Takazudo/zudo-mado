import { readFileSync } from "node:fs";
import { compile } from "../../sdk/index.mjs";
import { example } from "../../sdk/example.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { Converter, Ring } from "../../apps/studio/adapter.mjs";
import { Engine, tone } from "../../apps/studio/engine.mjs";
import { parseMidi, Output } from "../../apps/studio/midi.mjs";
import { createEngine, decodeWav } from "../../sdk/index.mjs";
import { trace } from "../../sdk/example.mjs";
import { encode, parity } from "../../sdk/harness.mjs";
import ref from "../parity/reference.json" with { type: "json" };
import { serve } from "../../apps/studio/local.mjs";
const hash = (x) => createHash("sha256").update(x).digest("hex");
mkdirSync(".build", { recursive: true });
export const dir = resolve(mkdtempSync(".build/studio-"));
test("loopback serves only the exact SDK graph and the trusted K build", async (t) => {
  const server = await serve(dir);
  t.after(() => server.close());
  const url = "http://127.0.0.1:" + server.address().port;
  assert.equal((await fetch(url + "/package.json")).status, 404);
  const bytes = new Uint8Array(
    await (await fetch(url + "/lantern.mado")).arrayBuffer(),
  );
  assert.equal(hash(bytes), ref.digest);
  const module = await WebAssembly.compile(
    await (await fetch(url + "/core.wasm")).arrayBuffer(),
  );
  const k = await createEngine(module, bytes);
  const wire = encode(trace),
    pixels = [],
    samples = [];
  for (let p = 0; p < wire.length; p += 1136) {
    k.input.set(wire.subarray(p, p + 1136));
    assert.equal(k.step(), 0);
    if (
      new DataView(k.output.buffer, k.output.byteOffset).getUint32(608, true)
    ) {
      pixels.push(hash(k.front()));
      samples.push((p / 1136) * 16);
    }
  }
  assert.deepEqual(pixels, ref.pixels);
  assert.deepEqual(
    samples,
    Array.from({ length: 12 }, (_, i) => 1600 * i),
  );
  const e = new Engine(await createEngine(module, bytes));
  const audio = new Float32Array(320),
    frames = [],
    sent = [];
  const receive = (d) => {
    if (d.sent) sent.push(d.sent);
    if (d.frame) frames.push(d.snapshot);
  };
  e.admit({
    route: 2,
    mix: 1,
    midi: true,
    grid: Uint8Array.from({ length: 128 }, (_, i) => +(i === 32)),
    play: true,
  });
  let peak = 0;
  for (let i = 0; i < 300; i++) {
    e.step(audio, 0, receive);
    for (const v of audio.subarray(0, 32)) peak = Math.max(peak, Math.abs(v));
  }
  assert.ok(peak > 0 && peak <= 1);
  assert.deepEqual(frames, [0, 1600, 3200]);
  assert.deepEqual(
    sent.map((m) => m[0]),
    [6, 7],
  );
  assert.equal(e.output.getUint32(596, true), 0);
  e.admit({ route: 0, mix: 0, source: "probe" });
  for (let i = 0; i < 16; i++) e.step(audio, 0, receive);
  assert.notEqual(audio[2], audio[3]);
  e.admit({ file: tone() });
  e.step(audio, 0, receive);
  assert.equal(audio[2], audio[3]);
  assert.throws(() => e.admit({ at: 2, event: [11] }), /TIME/);
  for (let i = 0; i < 30; i++) e.admit({ event: [11] });
  assert.throws(() => e.step(audio, 0, receive), /QUEUE/);
  console.log(
    "K studio",
    k.digest,
    "peak",
    peak,
    "frames",
    frames,
    "MIDI",
    sent,
  );
});
test("actual output processor with irregular host lengths, silence on underrun and queued panic", async () => {
  const { readFile } = await import("node:fs/promises");
  const vm = await import("node:vm");
  const source = (await readFile("apps/studio/output.mjs", "utf8"))
    .split("\n")
    .filter((s) => !s.startsWith("import"))
    .join("\n");
  let Processor;
  vm.runInNewContext(source, {
    Ring,
    AudioWorkletProcessor: class {
      port = {};
    },
    registerProcessor: (_, ctor) => (Processor = ctor),
  });
  for (const rate of [44100, 48000]) {
    const c = new Converter(rate),
      p = new Processor(),
      samples = new Float32Array(320).fill(0.25);
    let returned = 0,
      underrun = 0;
    const port = {
      postMessage(msg) {
        if (msg === "underrun") underrun++;
        else {
          if (++returned <= 292) this.onmessage({ data: msg });
        }
      },
    };
    p.port.onmessage({ data: port });
    const prime = () => {
      for (let j = 0; j < 8; j++) {
        const audio = new Float32Array(c.length * 2);
        c.convert(samples, audio);
        port.onmessage({ data: { audio } });
      }
    };
    prime();
    for (let n = 0, i = 0; n < rate; i++) {
      const len = Math.min(rate - n, [1, 15, 17, 63, 128, 257, 511][i % 7]);
      const pair = [new Float32Array(len), new Float32Array(len)];
      assert.equal(p.process([], [pair]), true);
      assert.deepEqual(pair[0], pair[1]);
      if (n >= 160) assert.ok(pair[0].some((x) => x !== 0));
      n += len;
    }
    assert.equal(returned, 300);
    const pair = [new Float32Array(64), new Float32Array(64)];
    p.process([], [pair]);
    assert.equal(underrun, 1);
    const q = new Processor();
    q.port.onmessage({ data: port });
    prime();
    assert.equal(q.ring.count, 8);
    q.port.onmessage({ data: "stop" });
    pair[0].fill(1);
    assert.equal(q.process([], [pair]), false);
    assert.ok(pair[0].every((x) => x === 0));
  }
});
test("typed input and reachable vs unresolved MIDI cleanup", async () => {
  assert.equal(parseMidi([240, 1, 247], -1), undefined);
  assert.deepEqual(parseMidi([145, 60, 0], 1), [7, 1, 60, 0]);
  assert.deepEqual(parseMidi([176, 64, 127], 0), [8, 0, 64, 127]);
  assert.deepEqual(parseMidi([224, 0, 0], -1), [9, 0, -8192, 0]);
  assert.deepEqual(parseMidi([248], -1), [11, 0, 0, 0]);
  const sent = [],
    port = {
      send: (m) => sent.push(m),
      clear: () => (sent.length = 0),
      close: async () => {},
    };
  const o = new Output(port);
  o.send([6, 2, 60, 90]);
  o.send([8, 2, 64, 90]);
  o.send([9, 2, -40]);
  await o.close();
  assert.deepEqual(sent, [
    [130, 60, 0],
    [178, 64, 0],
    [226, 0, 64],
  ]);
  port.state = "disconnected";
  await assert.rejects(o.close(), /解放未確認/);
  assert.throws(() => decodeWav(tone().slice(1)), /ASSET/);
});

test("sample indexed CV preserves short pulses across slices and MIDI ordinals", async () => {
  const bytes = await compile(example());
  const k = await createEngine(readFileSync(dir + "/core.wasm"), bytes);
  const engine = new Engine(k);
  const samples = new Float32Array(32);
  engine.admit({ at: 15, change: [2, 2000] });
  engine.admit({ at: 15, change: [2, 1000] });
  engine.admit({ at: 14, event: [3, 0, -1] });
  engine.admit({ at: 2, event: [12] });
  engine.admit({ at: 14, event: [5, 1] });
  engine.step(samples, 0, () => {});
  assert.equal(engine.input.getInt16(8 + 15 * 32 + 4, true), 2000);
  assert.deepEqual(
    [648, 664, 680].map((i) => Number(engine.input.getBigUint64(i, true))),
    [2, 14, 14],
  );
  assert.deepEqual(
    [648, 664, 680].map((i) => engine.input.getUint16(i + 14, true)),
    [0, 1, 2],
  );
  engine.step(samples, 0, () => {});
  assert.equal(engine.input.getInt16(12, true), 1000);
});

// Reproduce the three #48 review cases with the same K binary as the loopback page.
async function fixture(graph = example()) {
  const bytes = await compile(graph);
  const engine = new Engine(
    await createEngine(readFileSync(dir + "/core.wasm"), bytes),
  );
  const messages = [];
  function advance(frames) {
    let peak = 0;
    const samples = new Float32Array(32);
    for (let i = 0; i < frames; i += 16) {
      engine.step(samples, 0, (d) => {
        if (!d.frame) messages.push(d);
      });
      for (const value of samples) peak = Math.max(peak, Math.abs(value));
    }
    return peak;
  }
  return { engine, messages, advance, bytes };
}

for (const midi of [false, true])
  test(
    (midi ? "MIDI" : "sequencer") +
      " STOP requires explicit route and MIDI re-enable",
    async () => {
      const { engine, advance, messages } = await fixture();
      const grid = new Uint8Array(128);
      grid[32] = grid[33] = 1;
      engine.admit({
        route: 2,
        mix: 1,
        midi: true,
        play: true,
        grid,
        event: [12],
      });
      const first = advance(12000);
      const stopAt = engine.first + (midi ? 7 : 0);
      engine.admit(
        midi
          ? { event: parseMidi([252], -1), at: stopAt }
          : { play: false, event: [14] },
      );
      advance(160);
      const stopped = messages.filter((m) => m.stopped !== undefined);
      const playhead = engine.start;
      messages.length = 0;
      engine.admit({ play: true, event: [12] });
      const dry = advance(12000);
      assert.equal(messages.filter((m) => m.sent).length, 0);
      engine.admit({ route: 2, mix: 1, play: true, event: [12] });
      const wet = advance(12000);
      assert.equal(messages.filter((m) => m.sent).length, 0);
      engine.admit({ midi: true, play: true, event: [12] });
      advance(12000);
      console.log("STOP", midi ? "MIDI" : "sequencer", {
        first,
        dry,
        wet,
        stopped,
        playhead,
      });
      assert.ok(first > 0.1 && wet > 0.1);
      assert.equal(dry, 0);
      assert.deepEqual(
        messages.filter((m) => m.sent).map((m) => m.sent[0]),
        [6, 7, 6, 7],
      );
      assert.deepEqual(stopped, [{ stopped: stopAt }]);
      assert.equal(playhead, -1);
    },
  );
test("WAV survives probe selection at startup and restarts from the first frame", async () => {
  const { engine, advance } = await fixture();
  const file = tone();
  engine.admit({ source: "probe", file });
  const probe = advance(6400);
  engine.admit({ source: "file" });
  const selected = advance(4800);
  assert.equal(advance(160), 0);
  engine.admit({ source: "none" });
  advance(160);
  engine.admit({ source: "file" });
  const replay = advance(4800);
  engine.admit({ file });
  const reload = advance(4800);
  console.log("WAV", { probe, selected, replay, reload });
  assert.ok(Math.abs(probe - 0.18) < 1e-6);
  assert.ok(reload > 0.35);
  assert.equal(selected, reload);
  assert.equal(replay, reload);
});
export function sendGraph() {
  const graph = example();
  graph.nodes.push({
    op: "send",
    mode: 0,
    value: 0,
    inputs: [{ node: graph.nodes.findIndex((n) => n.op === "midi"), port: 0 }],
  });
  return graph;
}
export const midiTrace = [
  [0xa3, 62, 91],
  [0xc5, 48],
  [0xfa],
  [0xfb],
  [0xb2, 1, 80],
  [0xf8],
  [0xd9, 120],
];
test("explicit midi to send transmits every K output byte in order", async () => {
  const { engine, advance, messages, bytes } = await fixture(sendGraph());
  const input = midiTrace;
  const events = input.map((data, i) => {
    const [type, channel, a, b] = parseMidi(data, -1);
    return { type, channel, a, b, at: i * 64 };
  });
  const { events: native } = await parity(
    bytes,
    { samples: 512, controls: [{ at: 0, midi: true }], events },
    { dir },
  );
  engine.admit({ midi: true });
  for (const { type, channel, a, b, at } of events)
    engine.admit({ event: [type, channel, a, b], at });
  advance(512);
  const sent = messages.filter((m) => m.sent);
  const transmitted = [];
  const out = new Output({ send: (msg) => transmitted.push(msg) });
  for (const d of sent) out.send(d.sent);
  console.log("MIDI send", {
    native: native.length,
    wasm: sent.length,
    transmitted: transmitted.length,
  });
  assert.equal(native.length, 7);
  assert.deepEqual(
    sent.map((m) => [m.at, ...m.sent]),
    native.map((e) => [e.at, e.type, e.channel, e.a, e.b]),
  );
  assert.deepEqual(transmitted, input);
});
