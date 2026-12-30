import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  builder,
  compile,
  descriptor,
  budget,
  createEngine,
  errors,
} from "../../sdk/index.mjs";
import { example } from "../../sdk/example.mjs";
import { parity, encode } from "../../sdk/harness.mjs";
import { fixture } from "./operators.mjs";
const emulate = process.env.MADO_M7_TRACE === "1";
const dir = process.env.MADO_BUILD_DIR;

function rack() {
  const { add, graph } = builder({ ...example().meta, capabilities: 255 });
  const [c, e] = add("cv");
  const [a, b] = add("stereo");
  add("out", 0, [a, b]);
  const [r] = add("color", 0, [c, c, c]);
  const [v] = add("raster", 0, [c, c, r]);
  add("display", 0, [v]);
  return { add, graph, c, e, a, b };
}

async function measure(graph, trace, peakIndex = -1) {
  const bytes = await compile(graph);
  const len = Buffer.alloc(4);
  len.writeUInt32LE(bytes.length);
  const wire = encode({
    ...trace,
    controls: Array.from({ length: trace.samples / 16 }, (_, i) => ({
      at: i * 16,
      skip: true,
    })),
  });
  const run = spawnSync(
    "python3",
    [
      "tests/parity/arm.py",
      dir + "/m7.elf",
      ...(peakIndex >= 0 ? ["--crosscheck", String(peakIndex)] : ["--profile"]),
    ],
    {
      input: Buffer.concat([len, descriptor(graph.meta), bytes, wire]),
    },
  );
  assert.equal(run.status, 0, run.stderr.toString());
  const counts = run.stderr.toString().trim().split(/\s+/).map(Number);
  assert.equal(
    counts.length,
    peakIndex >= 0 ? peakIndex + 1 : trace.samples / 16,
  );
  return counts;
}

for (const kind of [
  "cells",
  "voronoi",
  "life",
  "distinct",
  "independent",
  "timers",
]) {
  test("M7 slice pressure " + kind, async () => {
    const { add, graph: base, c, e, a, b } = rack();
    let graph = base;
    const t = { samples: 32, changes: [{ at: 0, stereo: [0.3, -0.1] }] };
    if (kind === "cells" || kind === "voronoi" || kind === "life") {
      if (kind === "cells") {
        for (let i = 0; i < 31; i++) add("field", i % 5, [e, c, c]);
        t.samples = 1632;
      } else {
        const monitor = example();
        const gate = monitor.nodes.findIndex((n) => n.op === "cv");
        for (let j = 0; j < 28; j++)
          monitor.nodes.push({
            op: "field",
            mode: kind === "life" ? 0 : 2,
            value: 0,
            inputs: [
              { node: gate, port: 1 },
              { node: gate, port: 0 },
              { node: gate, port: 0 },
            ],
          });
        graph = monitor;
        if (kind === "life") {
          t.samples = 3232;
          const { nodes, cost, drawCommands, memory } = budget(graph);
          assert.deepEqual(
            [nodes, cost, drawCommands, memory],
            [77, 500, 4, 0],
          );
          const over = structuredClone(graph);
          over.nodes.push(structuredClone(over.nodes.at(-1)));
          await assert.rejects(compile(over), /BUDGET/);
        }
      }
    } else if (kind === "distinct" || kind === "independent") {
      // 15 distinct source ports. Exercise both a gain chain and
      // independent seeded streams with a full-spectrum centroid each.
      let signal = a;
      for (let i = 0; i < 15; i++) {
        const level =
          kind === "distinct"
            ? i < 10
              ? add("const", 0, [], (i + 1) / 16)[0]
              : { node: 6, port: 0 }
            : null;
        const [source] =
          kind === "independent"
            ? add("noise", 1, [e])
            : add("gain", 0, [i < 10 ? (i % 2 ? a : b) : signal, level]);
        signal = source;
        const [probe] = add(
          "fft",
          kind === "independent" ? 2 : i % 3,
          [source],
          i % 8,
        );
        if (kind === "independent" && i < 10) add("math", "mul", [probe, c]);
        t.probe = probe.node;
      }
      assert.equal(graph.nodes.length, 46);
      assert.equal(budget(graph).cost, 511);
      t.samples = 1552;
    } else {
      const [delay] = add("const", 0, [], 512);
      for (let i = 0; i < 16; i++)
        t.probe = add("schedule", 0, [e, delay, c])[0].node;
      t.samples = 768;
      t.changes = Array.from({ length: 16 }, (_, i) => [
        { at: i * 16, cv: { A: 3000 } },
        { at: i * 16 + 1, cv: { A: 0 } },
      ]).flat();
    }
    const host = await parity(graph, t);
    if (kind === "life") assert.equal(host.summary.usage.dspBytes, 524288);
    if (kind === "timers") assert.equal(host.summary.usage.actions, 16);
    if (kind === "distinct" || kind === "independent") {
      assert.equal(host.probes[95][1], 1);
      assert.ok(host.probes[95][0] > 0);
    }
    if (!emulate) return;
    const arm = await parity(graph, t, { arm: true });
    assert.deepEqual(arm.summary.pixels, host.summary.pixels);
    const counts = await measure(graph, t);
    const peak = Math.max(...counts);
    console.log(
      kind,
      "peak",
      peak,
      "at",
      16 * counts.indexOf(peak),
      "first",
      counts[0],
      "sample240",
      counts[15],
      "sample592",
      counts[37],
    );
    if (kind === "life") {
      assert.equal(counts.length, 202);
      console.log(
        kind,
        "sample2096",
        counts[131],
        "over budget",
        counts.filter((n) => n > 160000).length,
      );
    }
    const executed = (await measure(graph, t, counts.indexOf(peak))).at(-1);
    console.log(kind, "per-instruction cross-check", executed);
    assert.ok(executed > 0 && executed <= peak && executed >= peak * 0.9);
    assert.ok(peak <= 160000);
  });
}

test("Life preserves strike timing, toroidal births and seeded generations", async () => {
  const { add, graph } = builder({ ...example().meta, capabilities: 255 });
  const [, edge] = add("cv");
  const [x] = add("cv", 0, [], 1);
  const [y] = add("cv", 0, [], 2);
  const [field] = add("field", 0, [edge, x, y]);
  const [zero] = add("const");
  const [one] = add("const", 0, [], 1);
  const [ink] = add("color", 0, [one, one, one]);
  const [view] = add("raster", 2, [field, zero, ink]);
  add("display", 0, [view]);
  add("out", 0, add("stereo"));

  // Two queued strikes and one after the cell was visited. The blinker
  // crosses both grid seams when it rotates. No strikes forces a reseed.
  const strikes = [
    [2, 31],
    [4, 0],
    [1100, 1],
  ].flatMap(([at, B]) => [
    { at, cv: { A: 2500, B, C: 15 } },
    { at: at + 1, cv: { A: 0 } },
  ]);
  for (const changes of [strikes, []]) {
    let seed = graph.meta.seed ^ Math.imul(field.node, 0x9e3779b9);
    const initial = Array.from({ length: 512 }, (_, k) => {
      if (changes.length) return Number([511, 480, 481].includes(k));
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return Number((seed >>> 8) / 16777216 < Math.fround(0.2));
    });
    for (const arm of emulate ? [false, true] : [false]) {
      const result = await parity(
        graph,
        { samples: 4816, changes, probe: field.node },
        { arm },
      );
      let grid = initial,
        born = false;
      for (let generation = 1; generation <= 3; generation++) {
        const pixels = result.frames[generation];
        assert.deepEqual(result.probes[100 * generation - 1].slice(0, 2), [
          grid.filter(Boolean).length / 512,
          Number(born),
        ]);
        assert.equal(result.probes[100 * generation][1], 0);
        for (let j = 0; j < 2048; j++) {
          const k = Math.floor(j / 128) * 32 + Math.floor((j % 64) / 2);
          assert.equal(
            pixels[j],
            grid[k] * 65535,
            "generation " + generation + " cell " + k,
          );
        }
        // Evaluate eight neighbors independently of the rolling column sums.
        born = false;
        grid = grid.map((alive, k) => {
          let count = 0;
          for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++)
              if (dx || dy)
                count +=
                  grid[
                    ((Math.floor(k / 32) + 16 + dy) % 16) * 32 +
                      ((k + 32 + dx) % 32)
                  ];
          if (!alive && count === 3) born = true;
          return Number(count === 3 || (alive && count === 2));
        });
      }
    }
  }
});

test("two ticks at one timestamp cross the beat and retain phase", async () => {
  const { graph, trace } = fixture("transport");
  const events = [
    { at: 0, type: 12 },
    ...Array.from({ length: 23 }, (_, i) => ({ at: i + 1, type: 11 })),
    { at: 31, type: 11 },
    { at: 31, type: 11 },
  ];
  for (const arm of emulate ? [false, true] : [false]) {
    const result = await parity(
      graph,
      { samples: 48, events, probe: trace.probe },
      { arm },
    );
    assert.deepEqual(
      result.probes.map((z) => [z[0], Math.round(z[1] * 24)]),
      [
        [0, 15],
        [1, 1],
        [0, 1],
      ],
    );
    const monitor = example();
    const probe = monitor.nodes.findIndex(
      (n) => n.op === "hold" && n.mode === 3,
    );
    assert.ok(probe >= 0);
    const marker = await parity(
      monitor,
      { samples: 48, events, probe },
      { arm },
    );
    assert.deepEqual(
      marker.probes.map((z) => z[0]),
      [0, 1, 1],
    );
  }
});

test("transport distinguishes stopped ticks and a complete same-offset beat", async () => {
  const { graph, trace } = fixture("transport");
  const ticks = (at, n) => Array.from({ length: n }, () => ({ at, type: 11 }));
  const events = [
    ...ticks(15, 1),
    { at: 15, type: 12 },
    ...ticks(31, 25),
    ...ticks(47, 22),
    ...ticks(63, 1),
  ];
  for (const arm of emulate ? [false, true] : [false]) {
    const result = await parity(
      graph,
      { samples: 64, events, probe: trace.probe },
      { arm },
    );
    assert.deepEqual(
      result.probes.map((z) => [z[0], Math.round(z[1] * 24)]),
      [
        [0, 0],
        [1, 1],
        [0, 23],
        [1, 0],
      ],
    );
  }
});

test("timer pool admits 256, drains repeats in deadline order and recovers on overflow", async () => {
  const { graph, add, c, e } = rack();
  const [delay] = add("const", 0, [], 527);
  let probe;
  for (let i = 0; i < 16; i++)
    probe = add("schedule", 0, [e, delay, c])[0].node;
  const changes = Array.from({ length: 17 }, (_, i) => [
    { at: i * 16, cv: { A: 3000 } },
    { at: i * 16 + 1, cv: { A: 0 } },
  ]).flat();
  const t = { samples: 784, changes: changes.slice(0, -2), probe };
  for (const arm of emulate ? [false, true] : [false]) {
    const result = await parity(graph, t, { arm });
    assert.deepEqual(
      result.probes.flatMap(([x], i) => (x ? [i] : [])),
      Array.from({ length: 16 }, (_, i) => 32 + i),
    );
  }
  await assert.rejects(parity(graph, { ...t, changes }), /QUEUE/);
  const engine = await createEngine(
    readFileSync(dir + "/core.wasm"),
    await compile(graph),
  );
  const input = encode({
    ...t,
    changes: [...changes, { at: 288, cv: { A: 2500 } }],
    samples: 816,
  });
  for (let i = 0; i < 51; i++) {
    engine.input.set(input.subarray(i * 1136, (i + 1) * 1136));
    assert.equal(engine.step(), i === 16 ? errors.indexOf("QUEUE") : 0);
    assert.equal(Buffer.from(engine.output).readFloatLE(616), i === 50 ? 1 : 0);
  }
  // A later input with an earlier deadline must become the root.
  const repeat = rack();
  const [n] = repeat.add("const", 0, [], 2);
  const [edge] = repeat.add("schedule", "repeat", [repeat.e, repeat.c, n]);
  const [count] = repeat.add("hold", "count", [
    repeat.add("const", 0, [], 100)[0],
    edge,
  ]);
  const seq = {
    samples: 160,
    probe: count.node,
    changes: [
      { at: 0, cv: { A: 64 } },
      { at: 2, cv: { A: 16 } },
    ],
    events: [
      { at: 0, type: 1 },
      { at: 2, type: 1 },
    ],
  };
  for (const arm of emulate ? [false, true] : [false]) {
    const result = await parity(repeat.graph, seq, { arm });
    assert.deepEqual(
      result.probes.map((z) => z[0]),
      [2, 3, 4, 4, 5, 5, 5, 5, 6, 6],
    );
  }
});

test("packed real FFT matches direct DFT for mixed even/odd input", async () => {
  const { graph, trace } = fixture("fft");
  const changes = Array.from({ length: 1024 }, (_, at) => ({
    at,
    stereo: [
      Math.fround(
        0.45 * Math.cos((2 * Math.PI * 11.3 * at) / 1024) +
          0.15 * Math.sin((2 * Math.PI * 293 * at) / 1024),
      ),
      0,
    ],
  }));
  let band = 0;
  for (let bin = 8; bin < 16; bin++) {
    let re = 0,
      im = 0;
    for (const { at, stereo } of changes) {
      const x = stereo[0] * (0.5 - 0.5 * Math.cos((2 * Math.PI * at) / 1023));
      re += x * Math.cos((2 * Math.PI * bin * at) / 1024);
      im -= x * Math.sin((2 * Math.PI * bin * at) / 1024);
    }
    band += Math.hypot(re, im) / 256;
  }
  for (const arm of emulate ? [false, true] : [false]) {
    const result = await parity(
      graph,
      { samples: 1536, changes, probe: trace.probe },
      { arm },
    );
    const [measured, ready] = result.probes.at(-1);
    assert.equal(ready, 1);
    assert.ok(Math.abs(measured - band) <= 0.00002 * (1 + band));
  }
});

test("QUEUE tracks gate hysteresis while suppressing work through the failed slice", async () => {
  const { graph, add, c, e } = rack();
  // Swap wet channels so the transition back to dry is observable.
  graph.nodes.find((n) => n.op === "out").inputs.reverse();
  const [delay] = add("const", 0, [], 527);
  let probe;
  for (let i = 0; i < 16; i++)
    probe = add("schedule", 0, [e, delay, c])[0].node;
  const changes = Array.from({ length: 16 }, (_, i) => [
    { at: i * 16, cv: { A: 3000 } },
    { at: i * 16 + 1, cv: { A: 0 } },
  ]).flat();
  changes[0].stereo = [0.25, -0.5];
  changes.push({ at: 256, cv: { A: 3000 } });
  const bytes = await compile(graph);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(bytes.length);
  const module = new WebAssembly.Module(readFileSync(dir + "/core.wasm"));
  const gate = (at, A) => ({ at, cv: { A } });
  for (const [label, levels, due] of [
    ["later slice", [gate(257, 0), gate(288, 2500)], 815],
    ["held high", [], null],
    ["next slice", [gate(257, 0), gate(272, 2500)], 799],
    ["inside hysteresis", [gate(257, 1001), gate(272, 2500)], null],
    [
      "rearmed in dead band",
      [gate(257, 1000), gate(258, 1500), gate(272, 2000)],
      799,
    ],
    ["below attack", [gate(271, 1000), gate(272, 1999)], null],
    ["last sample falls", [gate(271, 1000), gate(272, 2000)], 799],
    ["discarded rise stays high", [gate(257, 0), gate(271, 2500)], null],
  ]) {
    const slices = 51;
    const wire = encode({
      samples: slices * 16,
      probe,
      changes: [...changes, ...levels],
      controls: Array.from({ length: slices }, (_, i) => ({
        at: i * 16,
        skip: true,
        route: i === 0 ? "engine" : undefined,
      })),
    });
    const input = Buffer.concat([size, descriptor(graph.meta), bytes, wire]);
    const wasm = await createEngine(module, bytes);
    const outputs = [];
    for (let i = 0; i < slices; i++) {
      wasm.input.set(wire.subarray(i * 1136, (i + 1) * 1136));
      assert.equal(wasm.step(), i === 16 ? errors.indexOf("QUEUE") : 0, label);
      outputs.push(Buffer.from(wasm.output));
    }
    for (const arm of emulate ? [false, true] : [false]) {
      const runner = spawnSync(
        arm ? "python3" : dir + "/native",
        [
          ...(arm ? ["tests/parity/arm.py", dir + "/m7.elf"] : []),
          "--trace-queue",
        ],
        { input },
      );
      assert.equal(runner.status, 0, runner.stderr.toString());
      assert.equal(runner.stdout.length, 416 + slices * 632);
      for (let i = 0; i < slices; i++) {
        const block = runner.stdout.subarray(
          416 + i * 632,
          416 + (i + 1) * 632,
        );
        assert.ok(
          block.equals(outputs[i]),
          label + " " + (arm ? "M7" : "native") + " slice " + i,
        );
      }
    }
    const fired = outputs.flatMap((block, i) =>
      block.readFloatLE(616) ? [i * 16 + 15] : [],
    );
    console.log("recovery", label, fired);
    assert.deepEqual(fired, due === null ? [] : [due], label);
    assert.equal(outputs[15].readFloatLE(0), -0.5, label);
    // At most the rejected scheduling attempt is charged during the fault.
    assert.ok(outputs[16].readUInt32LE(604) <= 1, label);
    for (let i = 16; i < slices; i++) {
      const block = outputs[i];
      assert.equal(
        block.readUInt32LE(612),
        i === 16 ? errors.indexOf("QUEUE") : 0,
        label,
      );
      for (let k = 0; k < 16; k++) {
        assert.equal(block.readFloatLE(k * 8), 0.25, label);
        assert.equal(block.readFloatLE(k * 8 + 4), -0.5, label);
      }
      assert.equal(block.readFloatLE(616), i * 16 + 15 === due ? 1 : 0, label);
      if (i > 16)
        assert.equal(
          block.readUInt32LE(604),
          due !== null && (i * 16 === due - 527 || i * 16 + 15 === due)
            ? 16
            : 0,
          label,
        );
    }
  }
});
