import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  errors,
  builder,
  createEngine,
  compile,
  decodeWav,
  inspect,
} from "../../sdk/index.mjs";
import { parity, encode } from "../../sdk/harness.mjs";
import { fixture } from "./operators.mjs";
import { example } from "../../sdk/example.mjs";
const dir = process.env.MADO_BUILD_DIR;
test("empty directory to reviewed bytes and compilable parameter wrapper", async () => {
  const cwd = join(dir, "quickstart");
  mkdirSync(cwd);
  execFileSync("bash", [resolve("sdk/quickstart.sh")], {
    cwd,
    stdio: "inherit",
  });
  const read = (file) => readFileSync(join(cwd, file));
  const { graph } = await inspect(read("program.mado"));
  assert.equal(graph.meta.parameters[0].default, 0.6);
  const files = JSON.parse(read("sha256.json"));
  assert.equal(Object.keys(files).length, 7);
  for (const [name, digest] of Object.entries(files))
    assert.equal(createHash("sha256").update(read(name)).digest("hex"), digest);
  execFileSync("g++", [
    "-std=c++17",
    "-Ipackages/core",
    "-I" + cwd,
    "-fsyntax-only",
    "sdk/native/monitor.cpp",
  ]);
  const preview = read("preview.png");
  assert.equal(preview.readUInt32BE(16), 64);
  assert.equal(preview.readUInt32BE(20), 32);
  execFileSync(
    "g++",
    [
      "-std=c++17",
      "-Ipackages/core",
      "-I" + cwd,
      "-x",
      "c++",
      "-fsyntax-only",
      "-",
    ],
    {
      input:
        '#include "parameters.hpp"\nint main(){return patch::set(patch::Param::p_level,0.7f);}',
    },
  );
});

function synthetic(rate = 44100, channels = 2, frames = 1024) {
  const n = frames * channels * 2,
    wav = Buffer.alloc(44 + n);
  wav.write("RIFF");
  wav.writeUInt32LE(n + 36, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2 * channels, 28);
  wav.writeUInt16LE(2 * channels, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(n, 40);
  for (let i = 0; i < frames * channels; i++)
    wav.writeInt16LE(i % channels ? -8192 : 16384, 44 + 2 * i);
  return wav;
}
test("PCM16 resampling, separate stereo channels, fallback, removal and malformed WAV", async () => {
  for (const bad of [
    synthetic().slice(1),
    synthetic(8000),
    synthetic(48000, 3),
    synthetic().subarray(0, 44),
  ])
    assert.throws(() => decodeWav(bad), /ASSET/);
  for (const channels of [1, 2]) {
    const { graph, trace } = fixture("sample", 1);
    graph.nodes[trace.probe].value = 1;
    const engine = await createEngine(
      readFileSync(dir + "/core.wasm"),
      await compile(graph),
    );
    engine.attach(0, synthetic(44100, channels));
    const wire = encode({
      samples: 800,
      controls: [{ at: 0, route: "engine" }],
      probe: trace.probe,
    });
    const view = new DataView(engine.output.buffer, engine.output.byteOffset);
    for (let k = 0; k < 50; k++) {
      if (k === 20) assert.equal(errors[engine.attach(0, null)], "ASSET");
      engine.input.set(wire.subarray(k * 1136, k * 1136 + 1136));
      assert.equal(engine.step(), 0);
      if (k === 19) {
        assert.equal(view.getFloat32(120, true), channels === 1 ? 0.5 : -0.25);
        assert.ok(
          Math.abs(view.getFloat32(620, true) - (319 * 44100) / 48000 / 1024) <
            0.0001,
        );
      }
      if (k === 20)
        assert.ok(
          Math.abs(view.getFloat32(0, true) - (channels === 1 ? 0.5 : -0.25)) <
            0.01,
        );
      if (k === 49) {
        assert.equal(errors[view.getUint32(612, true)], "ASSET");
        assert.notEqual(view.getFloat32(0, true), view.getFloat32(8, true));
      }
    }
  }
});

function patch() {
  const { add, graph } = builder({
    ...example().meta,
    capabilities: 255,
    slots: [{ name: "synthetic.wav", fallback: "noise" }],
  });
  const constant = (x) => add("const", 0, [], x)[0];
  const blank = constant(0);
  const [ink] = add("color", 0, [blank, blank, blank]);
  const [picture] = add("raster", 0, [blank, blank, ink]);
  add("display", 0, [picture]);
  const cv = (lane) => add("cv", 0, [], lane);
  return { graph, add, constant, cv };
}
const controls = [{ at: 0, route: "engine" }];

test("explicit C/J attack voltages match CV velocities and preserve channel isolation", async () => {
  const { add, graph, constant, cv } = patch();
  const drum = (lane, hz) => {
    const [mv, hit] = cv(lane);
    const [velocity] = add("math", "mul", [mv, constant(0.0002)]);
    return add("drum", "membrane", [hit, constant(hz), velocity])[0];
  };
  add("out", 0, [drum(2, 65), drum(9, 110)]);
  const samples = 6400;
  for (const [C, J] of [
    [5000, 5000],
    [2500, 5000],
    [5000, 0],
    [0, 5000],
  ]) {
    const changes = [
      { at: 4805, cv: { C, J } },
      { at: 5765, cv: { C: 0, J: 0 } },
    ];
    const events = changes.flatMap(({ at, cv }, i) =>
      [2, 9]
        .filter((lane) => (lane === 2 ? C : J))
        .map((channel) => ({
          at,
          channel,
          type: 1 + i,
          a: channel === 2 ? cv.C : cv.J,
        })),
    );
    const expected = await parity(graph, { samples, controls, changes });
    const actual = await parity(graph, { samples, controls, events });
    assert.equal(actual.summary.maxError, 0);
    assert.equal(actual.summary.audio, expected.summary.audio);
    assert.deepEqual(actual.audio, expected.audio);
    assert.ok(actual.audio.subarray(0, 2 * 4805).every((x) => x === 0));
    for (const ch of [0, 1])
      assert.equal(
        actual.audio.some((x, i) => i % 2 === ch && x !== 0),
        Boolean(ch ? J : C),
      );
  }
});

test("signed event mV overrides one ADC sample and retains Schmitt recovery", async () => {
  const { add, graph, cv } = patch();
  const [c] = cv(2);
  add("out", 0, add("stereo"));
  const trace = {
    samples: 128,
    probe: c.node,
    changes: [
      { at: 0, cv: { C: 1500 } },
      { at: 79, cv: { C: 2000 } },
      { at: 95, cv: { C: 1000 } },
      { at: 96, cv: { C: 1500 } },
    ],
    events: [
      { at: 15, type: 1, channel: 2, a: 32767 },
      { at: 47, type: 2, channel: 2, a: -32768 },
      { at: 111, type: 1, channel: 2 },
      { at: 127, type: 2, channel: 2, a: 0 },
    ],
  };
  for (const arm of process.env.MADO_M7_TRACE === "1"
    ? [false, true]
    : [false]) {
    const { probes } = await parity(graph, trace, { arm });
    assert.deepEqual(
      probes.map((p) => p.slice(0, 2)),
      [
        [32767, 1],
        [1500, 0],
        [-32768, -1],
        [1500, 0],
        [2000, 1],
        [1000, -1],
        [1500, 1],
        [0, -1],
      ],
    );
  }
});

function slicePatch(rate = 0.08) {
  const { add, graph, cv, constant } = patch();
  const [asset] = add("asset");
  const [, gate] = cv(2);
  const [position] = add("math", "mul", [cv(3)[0], constant(0.0002)]);
  const inputs = [asset, gate, position, constant(rate)];
  const [left, cursor] = add("sample", "slice", inputs);
  const [right] = add("sample", "slice", inputs, 1);
  add("out", 0, [left, right]);
  return { graph, probe: cursor.node };
}

test("held stereo slice keeps phase through removal, reattachment and retrigger", async () => {
  const { graph, probe } = slicePatch();
  for (const frames of [4096, 16384, 8191, 2048]) {
    const wav = synthetic(48000, 2, frames);
    const changes = [
      { at: 3200, cv: { D: 2500 } },
      { at: 3203, cv: { C: 5000 } },
      { at: 4163, cv: { C: 0 } },
      { at: 4400, cv: { D: 5000 } },
      { at: 5300, cv: { C: 5000 } },
    ];
    const assets = [
      { at: 0, slot: 0, wav },
      { at: 3952, slot: 0, wav: null },
      { at: 4800, slot: 0, wav },
    ];
    const result = await parity(
      graph,
      { samples: 5600, controls, changes, probe },
      { assets },
    );
    assert.deepEqual(result.summary.warnings, ["ASSET"]);
    assert.equal(result.summary.maxError, 0);
    const cursor = (at) => result.probes[at >> 4][1];
    const { audio } = result;
    const stereo = (at) => audio[2 * at] - audio[2 * at + 1];
    // Identical generated channels cancel, leaving the exact PCM gain.
    for (let j = 0; j < 240; j++) {
      assert.ok(Math.abs(stereo(3952 + j) - (0.75 * (239 - j)) / 240) < 2e-6);
      assert.ok(Math.abs(stereo(4800 + j) - (0.75 * (j + 1)) / 240) < 2e-6);
    }
    // At 2048 frames the 128-frame region naturally finishes near 5120.
    // It must remain silent until the next attack rather than wrapping.
    if (frames === 2048) {
      assert.ok(audio.subarray(2 * 5152, 2 * 5300).every((x) => x === 0));
      assert.equal(cursor(5295), cursor(5151));
    }
    const last = frames === 2048 ? 5103 : 5295;
    for (let at = 3215; at <= last; at += 16) {
      assert.ok(
        cursor(at) >= 0.499 && cursor(at) < 0.5625,
        frames + " at " + at,
      );
      if (at > 3215)
        assert.ok(
          cursor(at) > cursor(at - 16) && cursor(at) - cursor(at - 16) < 0.001,
          frames + " phase " + at,
        );
    }
    assert.ok(audio.subarray(2 * 4192, 2 * 4800).some((x) => x !== 0));
    assert.equal(audio[2 * 5050], 0.5);
    assert.equal(audio[2 * 5050 + 1], -0.25);
    assert.ok(cursor(5311) > 0.937 && cursor(5311) < 0.94);
  }
});

test("the fallback interpolates the selected region throughout the fade", async () => {
  // Park the first sample in slice 9. PCM frame 9216 would alias to
  // fallback frame 1024 under a modulo wrap. It must map to frame 2304.
  const { graph, probe } = slicePatch(0);
  const trace = {
    samples: 960,
    probe,
    controls,
    changes: [
      { at: 320, cv: { C: 3000, D: 3000 } },
      { at: 321, cv: { C: 0, D: 0 } },
    ],
  };
  const fallback = await parity(graph, trace);
  const { audio, probes } = await parity(graph, trace, {
    assets: [
      { at: 0, slot: 0, wav: synthetic(48000, 2, 16384) },
      { at: 480, slot: 0, wav: null },
    ],
  });
  const expected = fallback.audio[2 * 320];
  assert.notEqual(expected, 0);
  for (let i = 0; i < 240; i++) {
    for (const ch of [0, 1]) {
      const gain = (239 - i) / 240;
      assert.ok(
        Math.abs(
          audio[2 * (480 + i) + ch] -
            ((ch ? -0.25 : 0.5) * gain + expected * (1 - gain)),
        ) < 2e-6,
      );
    }
  }
  assert.deepEqual(audio.subarray(2 * 720), fallback.audio.subarray(2 * 720));
  assert.ok(probes.slice(20).every((p) => p[1] === 9 / 16));
  const asset = { at: 0, slot: 0, wav: null };
  for (const [assets, error] of [
    [[{ ...asset, at: 1 }], /TIME/],
    [[asset, asset], /TIME/],
    [[{ ...asset, slot: 1 }], /PARAM/],
    [[{ ...asset, wav: new Uint8Array(1) }], /ASSET/],
  ])
    await assert.rejects(parity(graph, trace, { assets }), error);
});
