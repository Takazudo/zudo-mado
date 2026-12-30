import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  builder,
  compile,
  descriptor,
  inspect,
  errors,
  createEngine,
} from "../../sdk/index.mjs";
import { pack } from "../../packages/contract/index.mjs";
import { encode, parity } from "../../sdk/harness.mjs";
import { fixture } from "./operators.mjs";
import { example } from "../../sdk/example.mjs";

const dir = process.env.MADO_BUILD_DIR;
const emulate = process.env.MADO_M7_TRACE === "1";
async function replay(graph, trace) {
  const host = await parity(graph, trace);
  if (emulate) {
    const arm = await parity(graph, trace, { arm: true });
    assert.deepEqual(arm.events, host.events);
    assert.deepEqual(arm.summary.pixels, host.summary.pixels);
  }
  return host;
}

function packet(bytes, meta, trace) {
  const len = Buffer.alloc(4);
  len.writeUInt32LE(bytes.length);
  return Buffer.concat([len, descriptor(meta), bytes, encode(trace)]);
}

for (const [op, mode, samples] of [
  ["field", 2, 32],
  ["fft", 0, 1552],
  ["example", 0, 32],
  ["bands", 0, 1552],
  ["cells", 0, 1632],
]) {
  test("audio workload " + op, async () => {
    let graph =
      op === "example"
        ? example()
        : fixture(op === "bands" ? "fft" : op === "cells" ? "field" : op, mode)
            .graph;
    if (op === "cells") {
      const g = builder(graph.meta);
      const [c, e] = g.add("cv");
      const [a, b] = g.add("stereo");
      g.add("out", 0, [a, b]);
      const [r] = g.add("color", 0, [c, c, c]);
      const [v] = g.add("raster", 0, [c, c, r]);
      g.add("display", 0, [v]);
      for (let j = 0; j < 31; j++) g.add("field", j % 5, [e, c, c]);
      graph = g.graph;
    }
    if (op === "bands") {
      const fft = graph.nodes.find((n) => n.op === "fft");
      for (let j = 1; j < 15; j++)
        graph.nodes.push({ ...fft, value: j % 8, mode: j >> 3 });
    }
    const bytes = await compile(graph);
    const host = await parity(bytes, { samples });
    assert.equal(host.summary.drops, 0);
    if (!emulate) return;
    const run = spawnSync(
      "python3",
      ["tests/parity/arm.py", dir + "/m7.elf", "--profile"],
      {
        input: packet(bytes, graph.meta, {
          samples,
          changes: [{ at: 0, stereo: [0.3, -0.1] }],
          controls: Array.from({ length: samples / 16 }, (_, i) => ({
            at: i * 16,
            skip: true,
          })),
        }),
      },
    );
    assert.equal(run.status, 0, run.stderr.toString());
    const counts = run.stderr.toString().trim().split(/\s+/).map(Number);
    assert.equal(counts.length, samples / 16);
    console.log(
      op,
      "instructions",
      counts[0],
      Math.max(...counts),
      counts.at(-1),
    );
    assert.ok(Math.max(...counts) <= 160000);
  });
}

for (const [op, mode] of [
  ["transport", 0],
  ["sequence", 3],
]) {
  test(op + " requires MIDI input without a midi declaration", async () => {
    const { graph } = fixture(op, mode);
    graph.nodes[2] = { op: "idle", mode: 0, value: 0, inputs: [] };
    graph.meta.capabilities &= ~4;
    const bytes = await pack(graph);
    const run = spawnSync(dir + "/native", [], {
      input: packet(bytes, graph.meta, { samples: 16 }),
    });
    assert.equal(run.status, 3);
    await assert.rejects(compile(graph), /CAPABILITY/);
    await assert.rejects(inspect(bytes), /CAPABILITY/);
    graph.meta.capabilities |= 4;
    await replay(graph, { samples: 16 });
  });
}
const note = { at: 0, type: 6, a: 60, b: 100 };
test("unused voice declaration does not change stealing", async () => {
  const { graph, trace } = fixture("voice");
  const t = {
    samples: 16,
    probe: trace.probe,
    events: [note, { ...note, at: 15, a: 62 }],
  };
  assert.equal((await replay(graph, t)).probes[0][0], 62);
  graph.nodes.push({ ...graph.nodes[t.probe], value: 15 });
  assert.equal((await replay(graph, t)).probes[0][0], 62);
});
test("Stop cancels timers and keeps later external events in its slice", async () => {
  const { graph, trace } = fixture("transport");
  const events = [12, 11, 14, 13, 11].map((type, at) => ({ type, at }));
  const t = { samples: 32, events, probe: trace.probe };
  const result = await replay(graph, t);
  assert.equal(Math.round(result.probes[0][1] * 24), 2);
  const timer = fixture("schedule");
  const changes = [{ at: 15, cv: { C: 3000 } }];
  const input = { samples: 32, changes, probe: timer.trace.probe };
  assert.equal((await replay(timer.graph, input)).probes[1][0], 1);
  assert.equal(
    (await replay(timer.graph, { ...input, events: [{ at: 16, type: 14 }] }))
      .probes[1][0],
    0,
  );
});
test("CC64 and Off follow ordinal except paired retrigger", async () => {
  const { graph, trace } = fixture("voice");
  const pedal = { at: 15, type: 8, a: 64, b: 127 },
    off = { at: 15, type: 7, a: 60 };
  const run = async (...tie) =>
    (
      await replay(graph, {
        samples: 32,
        probe: trace.probe,
        events: [note, ...tie, { ...pedal, at: 31, b: 0 }],
      })
    ).probes.map((z) => z[2]);
  assert.deepEqual(await run(off, pedal), [-1, 0]);
  assert.deepEqual(await run(pedal, off), [0, -1]);
  assert.deepEqual(await run({ ...note, at: 15 }, off), [1, 0]);
});
test("coalesced CC stays behind preceding events at its new timestamp", async () => {
  const { graph } = fixture("send");
  const cc = { at: 0, type: 8, a: 2, b: 3 };
  const run = async (events) =>
    (
      await replay(graph, {
        samples: 128,
        controls: [{ at: 0, midi: true }],
        events,
      })
    ).events.map((e) => [e.at, e.a, e.b]);
  const last = { ...cc, at: 15, b: 111 };
  assert.deepEqual(await run([cc, last]), [[15, 2, 111]]);
  assert.deepEqual(await run([cc, { ...note, at: 5 }, last]), [
    [5, 60, 100],
    [52, 2, 111],
  ]);
});
test("probability emits at most 64 actions, overflow releases and selects THRU", async () => {
  const { graph, trace } = fixture("schedule", 2);
  const item = graph.nodes[trace.probe];
  graph.nodes.find((n) => n.op === "out").inputs[0] = { node: 0, port: 1 };
  graph.nodes.push({
    op: "send",
    mode: 0,
    inputs: [{ node: 2, port: 0 }],
    value: 0,
  });
  graph.nodes.push(...Array(63).fill(item));
  const t = {
    samples: 320,
    controls: [{ at: 0, midi: true, route: "engine" }],
    events: [note],
    changes: [
      { at: 0, stereo: [0.25, -0.5] },
      { at: 256, cv: { C: 3000 } },
    ],
  };
  const exact = await replay(graph, t);
  assert.equal(exact.summary.usage.actions, 64);
  graph.nodes.push(item);
  await assert.rejects(parity(graph, t), /QUEUE/);
  if (emulate) {
    const run = spawnSync("python3", ["tests/parity/arm.py", dir + "/m7.elf"], {
      input: packet(await compile(graph), graph.meta, t),
    });
    assert.equal(run.status, errors.indexOf("QUEUE"));
  }
  const engine = await createEngine(
    readFileSync(dir + "/core.wasm"),
    await compile(graph),
  );
  const wire = encode(t);
  for (let j = 0; j < t.samples / 16; j++) {
    engine.input.set(wire.subarray(j * 1136, (j + 1) * 1136));
    assert.equal(engine.step(), j === 16 ? errors.indexOf("QUEUE") : 0);
    const result = Buffer.from(engine.output);
    if (j === 15) {
      assert.equal(result.readUInt32LE(596), 1);
      assert.equal(result.readFloatLE(0), -0.5);
    }
    if (j === 16) {
      assert.equal(result.readUInt32LE(604), 64);
      assert.equal(result.readUInt32LE(592), 1);
      assert.equal(result[136], 7);
      assert.equal(result.readInt16LE(138), 60);
    }
    if (j >= 16) {
      assert.equal(result.readUInt32LE(596), 0);
      assert.equal(result.readFloatLE(0), 0.25);
    }
  }
});

test("shared Hann analysis publishes the entire captured window after one hop", async () => {
  const { graph, trace } = fixture("fft");
  const owner = graph.nodes[trace.probe];
  const second = graph.nodes.length;
  graph.nodes.push({ ...owner, value: 3 }, { ...owner, mode: 2 });
  const t = {
    samples: 2048,
    changes: [
      { at: 512, stereo: [1, 0] },
      { at: 513, stereo: [0, 0] },
    ],
  };
  // An impulse at window index 512 has a constant magnitude at all bins.
  const magnitude = (0.5 - 0.5 * Math.cos((2 * Math.PI * 512) / 1023)) / 256;
  for (const [probe, expected] of [
    [trace.probe, 8 * magnitude],
    [second, 16 * magnitude],
    [second + 1, 12000],
  ]) {
    const { probes } = await replay(graph, { ...t, probe });
    assert.deepEqual(
      probes.flatMap((z, i) => (z[1] ? [i] : [])),
      [63, 95, 127],
    );
    assert.equal(probes[63][0], 0);
    assert.ok(Math.abs(probes[95][0] - expected) <= 0.00002 * (1 + expected));
    assert.equal(probes[127][0], 0);
  }
});

test("arpeggio reads its requested chord without unrelated voice slots", async () => {
  const { graph, trace } = fixture("sequence", 3);
  const t = {
    samples: 48,
    probe: trace.probe,
    events: [note, { ...note, at: 1, a: 66 }],
    changes: [
      { at: 15, cv: { C: 3000 } },
      { at: 16, cv: { C: 0 } },
      { at: 31, cv: { C: 3000 } },
    ],
  };
  for (const withUnused of [false, true]) {
    if (withUnused)
      graph.nodes.push({
        op: "voice",
        mode: 0,
        value: 15,
        inputs: [{ node: 2, port: 0 }],
      });
    const { probes } = await replay(graph, t);
    assert.deepEqual(
      probes.slice(0, 2).map((z) => z[0]),
      [60, 66],
    );
  }
});

test("late grid strikes survive the frame boundary and reset clears old arena data", async () => {
  const { graph, trace } = fixture("field", 1);
  const { probes } = await replay(graph, {
    samples: 3216,
    probe: trace.probe,
    controls: [{ at: 1600, reset: true }],
    changes: [
      { at: 1598, cv: { C: 3000 } },
      { at: 1599, cv: { C: 0 } },
    ],
  });
  assert.equal(probes[99][0], 1 / 512);
  assert.equal(probes[199][0], 0);
});
