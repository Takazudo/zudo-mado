import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { createEngine, descriptor, errors } from "../../../sdk/index.mjs";
import { encode } from "../../../sdk/harness.mjs";
import { slice } from "./source.mjs";

export async function removal(dir, bytes, fallback) {
  const wav = Buffer.alloc(44 + 4096 * 4);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(48000, 24);
  wav.writeUInt32LE(192000, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  for (let p = 44; p < wav.length; p += 4) {
    wav.writeInt16LE(16384, p);
    wav.writeInt16LE(-8192, p + 2);
  }
  const engine = await createEngine(readFileSync(dir + "/core.wasm"), bytes, {
    factory: true,
  });
  engine.attach(0, wav);
  const wire = encode({
    samples: 6400,
    changes: slice(3200, 0),
    controls: [{ at: 0, route: "engine" }],
  });
  execFileSync(
    "g++",
    [
      "-std=c++17",
      "-Ipackages/core",
      "programs/p01/009/removal.cpp",
      dir + "/libzm1.a",
      "-o",
      dir + "/removal",
    ],
    { stdio: "inherit" },
  );
  const native = execFileSync(dir + "/removal", {
    input: Buffer.concat([descriptor(engine.meta), wav.subarray(44), bytes]),
  });
  assert.equal(native.length, 6400 * 8);
  const view = new DataView(engine.output.buffer, engine.output.byteOffset);
  for (let at = 0; at < 6400; at += 16) {
    if (at === 3952) assert.equal(errors[engine.attach(0, null)], "ASSET");
    const offset = (at / 16) * 1136;
    engine.input.set(wire.subarray(offset, offset + 1136));
    assert.equal(engine.step(), 0);
    assert.equal(errors[view.getUint32(612, true)], at < 3952 ? "OK" : "ASSET");
    for (let j = 0; j < 32; j++) {
      const i = at * 2 + j;
      const sample = view.getFloat32(j * 4, true);
      assert.ok(Math.abs(native.readFloatLE(i * 4) - sample) < 0.00002);
      if (at >= 3216) {
        const blend = Math.min(1, Math.max(0, ((i >> 1) - 3952 + 1) / 240));
        const expected =
          (j % 2 ? -0.15 : 0.3) * (1 - blend) + fallback[i] * blend;
        assert.ok(Math.abs(sample - expected) < 0.00002);
      }
    }
  }
}
