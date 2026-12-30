import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  errors,
  createEngine,
  compile,
  decodeWav,
  inspect,
} from "../../sdk/index.mjs";
import { encode } from "../../sdk/harness.mjs";
import { fixture } from "./operators.mjs";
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

function synthetic(rate = 44100, channels = 2) {
  const frames = 1024,
    n = frames * channels * 2,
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
