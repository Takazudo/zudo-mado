import test from "node:test";
import assert from "node:assert/strict";
import { step, crc, frame, readFrame } from "../../packages/contract/wire.mjs";
import vectors from "../../contracts/transport.json" with { type: "json" };
import frames from "../../contracts/frames.json" with { type: "json" };
test("CDC CRC and handoff", () => {
  assert.equal(crc(new TextEncoder().encode("123456789")), 0xcbf43926);
  for (const hex of frames) {
    const bytes = Uint8Array.fromHex(hex);
    assert.deepEqual(frame(readFrame(bytes)), bytes);
    bytes[4] ^= 1;
    assert.throws(() => readFrame(bytes), /CRC/);
  }
  for (const [events, end] of vectors.paths) {
    const apply = () => events.split(" ").reduce(step, "idle");
    if (end === "STATE") assert.throws(apply, /STATE/);
    else assert.equal(apply(), end);
  }
});
test("edge pairs retain both transitions", () => {
  let high = false;
  const edges = [];
  vectors.edge.millivolts.forEach((mv, t) => {
    if (high ? mv <= 1000 : mv >= 2000) {
      high = !high;
      edges.push([t, high ? 1 : 2]);
    }
  });
  assert.deepEqual(edges, vectors.edge.expected);
});
import spi from "../../contracts/spi.json" with { type: "json" };
test("RP and Seed exchange little endian sensor and frame blocks", () => {
  for (const [name, hex] of Object.entries(spi)) {
    const bytes = Uint8Array.fromHex(hex),
      v = new DataView(bytes.buffer);
    assert.equal(bytes.length, 1024);
    assert.equal(crc(bytes.subarray(0, 1020)), v.getUint32(1020, true));
    assert.equal(v.getBigUint64(8, true), 112n);
    assert.equal(v.getUint16(30, true), 255);
    if (name === "sensor") {
      assert.equal(v.getInt16(32, true), -510);
      assert.equal(v.getUint16(22, true), 2);
      assert.equal(v.getInt16(68, true), 2000);
      assert.equal(v.getBigUint64(544, true), 113n);
      assert.equal(v.getBigUint64(560, true), 114n);
    } else {
      assert.equal(v.getUint32(24, true), 4);
      assert.equal(v.getUint16(32, true), 0xf800);
    }
  }
});
