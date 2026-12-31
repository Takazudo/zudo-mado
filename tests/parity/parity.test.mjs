import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  operators,
  compile,
  inspect,
  validateUpload,
  parseSource,
  migrate,
} from "../../sdk/index.mjs";
import { parity, encode } from "../../sdk/harness.mjs";
import { example, trace } from "../../sdk/example.mjs";
import { fixture } from "./operators.mjs";
import baseline from "./reference.json" with { type: "json" };

test("A/B, signed mV, pulse, turn, push, clock, overlapping MIDI and THRU stop", async () => {
  const result = await parity(example(), trace);
  const { audio, summary, events, frames } = result;
  assert.equal(summary.held, 0);
  assert.equal(summary.drops, 0);
  assert.equal(frames.length, 12);
  assert.deepEqual(
    events.map((e) => [e.at, e.type, e.a]),
    [
      [12, 6, 56],
      [59, 7, 56],
      [7000, 6, 72],
      [7200, 7, 72],
    ],
  );
  assert.ok(audio[0] > 0 && audio[1] < 0);
  assert.equal(audio[36000], 0);
  assert.ok(Math.abs(summary.peak - baseline.peak) <= 0.00002);
  assert.equal(summary.audio, baseline.audio);
  assert.deepEqual(summary.pixels, baseline.pixels);
  assert.deepEqual(summary.usage, baseline.usage);
  assert.equal(summary.events, baseline.events);
  assert.equal(summary.digest, baseline.digest);
  if (process.env.MADO_M7_TRACE === "1") {
    const emulator = await parity(example(), trace, { arm: true });
    assert.deepEqual(emulator.events, events);
    assert.deepEqual(emulator.summary.pixels, summary.pixels);
    console.log("Cortex-M7 emulation", emulator.summary);
  }
  console.log("Reference", summary);
});

test("rejected schemas, packages, mismatched sources, owner, queue, budgets and migration", async () => {
  const g = example(),
    bytes = await compile(g);
  await validateUpload(bytes, g, "example");
  await assert.rejects(validateUpload(bytes, g, "other"), /OWNER/);
  await assert.rejects(compile({ ...g, script: "data" }), /FORMAT/);
  assert.throws(() => parseSource('{"a":1,"a":2}'), /CANONICAL/);
  assert.throws(
    () => encode({ samples: 16, events: Array(30).fill({ at: 0, type: 11 }) }),
    /QUEUE/,
  );
  await assert.rejects(inspect(bytes.slice(0, -1)), /TRUNCATED/);
  const old = await inspect(bytes);
  g.meta.version = "1.1.0";
  await assert.rejects(validateUpload(bytes, g, "example"), /DIGEST/);
  const next = await inspect(await compile(g));
  const preset = {
    id: g.meta.id,
    version: "1.0.0",
    digest: old.digest,
    values: [0.65],
  };
  assert.equal(migrate(preset, old, next).values[0], 0.65);
  assert.throws(() => migrate({ ...preset, values: [2] }, old, next), /PARAM/);
  g.meta.id = "001";
  await assert.rejects(compile(g), /OWNER/);
  await compile(g, { factory: true });
  for (const [name, count] of [
    ["grain", 17],
    ["delay", 6],
    ["fft", 16],
  ]) {
    const { graph, trace } = fixture(name);
    const item = graph.nodes[trace.probe];
    if (name === "delay") item.value = 192000;
    graph.nodes.push(...Array(count - 1).fill(item));
    await assert.rejects(compile(graph), /BUDGET/);
  }
});

test("001–100 matrix links to executed mode vectors", async () => {
  const tested = new Map();
  for (const op of operators) {
    for (const [mode, label] of op.modes.entries()) {
      const { graph, trace } = fixture(op.name, mode);
      const result = await parity(graph, trace);
      const key = op.name + "." + label;
      assert.equal(result.frames.length, 2, key);
      assert.ok(
        result.probes.every((x) => x.every(Number.isFinite)),
        key,
      );
      assert.equal(result.summary.held, 0, key);
      if (op.outputs === "v") assert.ok(result.frames[0].some(Boolean), key);
      if (op.name === "midiOut") assert.ok(result.events.length, key);
      if (op.name === "voice") assert.equal(result.probes[0][0], 54);
      if (op.name === "cv") assert.deepEqual(result.probes[0], [2500, 1, 0]);
      if (op.name === "fft") assert.equal(result.probes[63][1], 1);
      if (
        op.name === "osc" ||
        op.name === "drum" ||
        op.name === "filter" ||
        op.name === "noise"
      )
        assert.ok(
          result.probes.some((z) => z[0] !== 0),
          key,
        );
      tested.set(key, op.name);
    }
  }
  assert.equal(tested.size, 180);
  const rows = readFileSync("contracts/catalog.tsv", "utf8").trim().split("\n");
  assert.equal(rows.length, 100);
  const map = readFileSync("sdk/operators.md", "utf8");
  for (const [i, row] of rows.entries()) {
    const [name, ops] = row.split("\t");
    assert.equal(name.slice(0, 3), String(i + 1).padStart(3, "0"));
    const required = ops.split(" ");
    for (const op of required)
      assert.ok([...tested.values()].includes(op), name + " " + op);
    assert.ok(map.includes("| " + name + " | " + ops + " |"), name);
  }
  console.log("100 catalog requirements, " + tested.size + " operator vectors");
});

test("reset, disconnect, dropped frames and two remapped note releases", async () => {
  const g = example();
  for (const control of [
    { panic: true },
    { disconnect: true },
    { reset: true },
  ]) {
    const t = {
      samples: 800,
      changes: [
        { at: 0, cv: { C: 3000 } },
        { at: 32, cv: { C: 0 } },
      ],
      controls: [
        { at: 0, route: "engine", midi: true },
        { at: 32, ...control },
      ],
    };
    const result = await parity(g, t);
    assert.deepEqual(
      result.events.map((e) => e.type),
      [6, 7],
    );
    assert.equal(result.summary.held, 0);
  }
  const dry = await parity(g, {
    samples: 3200,
    changes: [{ at: 0, stereo: [-0.6, 0.4] }],
    events: [{ at: 1, type: 6, a: 40, b: 72 }],
    controls: [{ at: 0, midi: true }],
  });
  assert.equal(dry.events.length, 0);
  assert.equal(dry.audio.at(-1), Math.fround(0.4));
  const dropped = await parity(g, {
    samples: 1632,
    controls: Array.from({ length: 101 }, (_, i) => ({
      at: i * 16,
      skip: true,
    })),
  });
  assert.equal(dropped.summary.drops, 1);
});

test("clock counts rises across falls, feedback reads prior ring, scheduling is sample-accurate", async () => {
  const { graph, trace: t } = fixture("clock", 0);
  const probe = t.probe;
  graph.nodes[probe].inputs[2] = { node: 6, port: 0 };
  const changes = [15, 47, 79, 111].flatMap((at) => [
    { at, cv: { C: 2100 } },
    { at: at + 1, cv: { C: 900 } },
  ]);
  const clock = await parity(graph, { samples: 128, probe, changes });
  assert.deepEqual(
    clock.probes.map((z) => z[0]),
    [1, 0, 0, 0, 0, 0, 1, 0],
  );
  const timer = fixture("schedule", 0);
  const scheduled = await parity(timer.graph, {
    samples: 128,
    probe: timer.trace.probe,
    changes,
  });
  assert.deepEqual(
    scheduled.probes.map((z) => z[0]),
    [0, 1, 0, 1, 0, 1, 0, 1],
  );
  const delay = fixture("delay", 0);
  const impulse = await parity(delay.graph, {
    samples: 352,
    controls: [{ at: 0, route: "engine" }],
    changes: [
      { at: 256, stereo: [0.875, 0] },
      { at: 257, stereo: [0, 0] },
    ],
  });
  assert.equal(impulse.audio[544], 0.875);
  assert.equal(impulse.audio[542], 0);
  assert.equal(impulse.audio[546], 0);
});

test("ten-second pack harness produces 300 complete frames and repeatable input response", async () => {
  const a = await parity(example(), { ...trace, samples: 480000 });
  assert.equal(a.frames.length, 300);
  assert.deepEqual(a.summary.pixels.slice(0, 12), baseline.pixels);
  assert.equal(a.summary.drops, 0);
  assert.equal(a.summary.held, 0);
  assert.ok(a.summary.maxError <= 0.00004);
  const muted = await parity(example(), {
    samples: 19200,
    controls: trace.controls,
  });
  assert.equal(muted.summary.peak, 0);
  assert.notEqual(a.summary.pixels[1], muted.summary.pixels[1]);
});
test("two simultaneous MIDI notes, sustain and oldest-slot stealing", async () => {
  const { graph, trace: t } = fixture("voice");
  // Make both slots explicit audio dependencies.
  const [sink] = graph.nodes.splice(
    graph.nodes.findIndex((n) => n.op === "out"),
    1,
  );
  const second = graph.nodes.length;
  graph.nodes.push({ ...graph.nodes[t.probe], value: 1 });
  graph.nodes.push({
    op: "signal",
    mode: 0,
    value: 0,
    inputs: [{ node: second, port: 1 }],
  });
  sink.inputs[1] = { node: second + 1, port: 0 };
  graph.nodes.push(sink);
  const events = [
    { at: 15, type: 6, a: 54, b: 80 },
    { at: 15, type: 6, a: 64, b: 100 },
    { at: 31, type: 6, a: 67, b: 50 },
    { at: 32, type: 8, a: 64, b: 127 },
    { at: 47, type: 7, a: 64 },
    { at: 63, type: 8, a: 64, b: 0 },
    { at: 79, type: 8, a: 123, b: 0 },
  ];
  const a = await parity(graph, { samples: 96, events, probe: t.probe });
  const b = await parity(graph, {
    samples: 96,
    events,
    probe: second,
  });
  assert.deepEqual(
    a.probes.map((z) => [z[0], z[2]]),
    [
      [54, 1],
      [67, 1],
      [67, 0],
      [67, 0],
      [67, -1],
      [67, 0],
    ],
  );
  assert.deepEqual(
    b.probes.map((z) => z[2]),
    [1, 0, 0, -1, 0, 0],
  );
  assert.equal(a.events.length, 0);
});

test("CC coalescing, duplicate key ordering, MIDI byte budget and panic releases", async () => {
  const { graph } = fixture("send");
  const events = [
    { at: 0, type: 6, a: 63, b: 100 },
    { at: 1, type: 8, a: 1, b: 1 },
    { at: 2, type: 8, a: 1, b: 80 },
    { at: 3, type: 6, a: 63, b: 60 },
    { at: 4, type: 9, a: 440 },
    { at: 330, type: 14 },
  ];
  const run = await parity(graph, {
    samples: 800,
    controls: [{ at: 0, midi: true }],
    events,
  });
  assert.deepEqual(
    run.events.map((e) => [e.type, e.a, e.b]),
    [
      [6, 63, 100],
      [8, 1, 80],
      [7, 63, 0],
      [6, 63, 60],
      [9, 440, 0],
      [7, 63, 0],
      [9, 0, 0],
    ],
  );
  assert.ok(run.events.every((e, i, all) => !i || e.at - all[i - 1].at >= 47));
  assert.equal(run.summary.held, 0);
});
test("explicit feedback, shared layers at the 4096 command bound and queue failure", async () => {
  const { graph, trace: t } = fixture("delay");
  const i = t.probe;
  const mix = graph.nodes.length;
  graph.nodes.push({
    op: "combine",
    mode: 0,
    value: 0,
    inputs: [
      { node: i, port: 0 },
      { node: 0, port: 0 },
    ],
  });
  graph.nodes[i].inputs[0] = { node: mix, port: 0 };
  const feedback = await parity(graph, {
    samples: 320,
    controls: [{ at: 0, route: "engine" }],
    changes: [
      { at: 256, stereo: [0.75, 0] },
      { at: 257, stereo: [0, 0] },
    ],
  });
  assert.deepEqual(
    [272, 288, 304].map((k) => feedback.audio[2 * k]),
    [0.75, 0.75, 0.75],
  );
  const { graph: layers } = fixture("raster");
  const display = layers.nodes.pop();
  let ref = display.inputs[0];
  for (let i = 0; i < 11; i++) {
    layers.nodes.push({ op: "layer", mode: 1, value: 0, inputs: [ref, ref] });
    ref = { node: layers.nodes.length - 1, port: 0 };
  }
  layers.nodes.push({ ...display, inputs: [ref] });
  const rendered = await parity(layers, { samples: 16 });
  assert.equal(rendered.summary.usage.drawCommands, 4096);
  assert.equal(rendered.frames[0][65], 65504);
  const { graph: flood } = fixture("send");
  for (let i = 0; i < 3; i++)
    flood.nodes.push(flood.nodes.find((n) => n.op === "send"));
  await assert.rejects(
    parity(flood, {
      samples: 16,
      controls: [{ at: 0, midi: true }],
      events: Array.from({ length: 20 }, () => ({ at: 0, type: 11 })),
    }),
    /QUEUE/,
  );
});

test("MIDI Continue resumes 24 PPQN phase and Start resets it", async () => {
  const { graph, trace: t } = fixture("transport");
  const result = await parity(graph, {
    samples: 96,
    probe: t.probe,
    events: [
      { at: 0, type: 12 },
      { at: 5, type: 11 },
      { at: 16, type: 14 },
      { at: 32, type: 13 },
      { at: 47, type: 11 },
      { at: 63, type: 12 },
    ],
  });
  assert.deepEqual(
    result.probes.slice(0, 4).map((z) => Math.round(z[1] * 24)),
    [1, 1, 2, 0],
  );
});
