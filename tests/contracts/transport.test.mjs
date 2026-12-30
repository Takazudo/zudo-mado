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

import {
  streamDecoder,
  readExport,
  spiControl,
  readSpiControl,
  resumeOffset,
} from "../../packages/contract/wire.mjs";
import { digest, pack, unpack } from "../../packages/contract/index.mjs";
import example from "../../contracts/example.json" with { type: "json" };

test("CDC arbitrary segmentation, coalescing and disconnect discard", () => {
  const first = frame({
    type: 4,
    seq: 3,
    payload: new Uint8Array(1024).fill(90),
  });
  const second = Uint8Array.fromHex(frames[0]);
  const stream = new Uint8Array([...first, ...second]);
  for (let i = 0; i <= stream.length; i++) {
    const packets = [];
    const decoder = streamDecoder((p) => packets.push(frame(p)));
    decoder.push(stream.subarray(0, i));
    decoder.push(stream.subarray(i));
    decoder.finish();
    assert.deepEqual(packets, [first, second]);
  }
  const partial = streamDecoder(() => assert.fail());
  partial.push(first.subarray(0, -1));
  assert.throws(() => partial.finish(), /TRUNCATED/);
  assert.throws(() => partial.push(second), /STATE/);
  const resumed = [];
  streamDecoder((p) => resumed.push(p.type)).push(second);
  assert.deepEqual(resumed, [1]);
  first[30] ^= 1;
  assert.throws(() => streamDecoder(() => assert.fail()).push(first), /CRC/);
  first[12] = 1;
  assert.throws(
    () => streamDecoder(() => assert.fail()).push(first.subarray(0, 16)),
    /SIZE/,
  );
});
test("export pages are bound to sequence, byte offset, LIST size and digest", async () => {
  const original = await pack(example);
  for (const bytes of [
    original,
    new Uint8Array(1500),
    new Uint8Array(2048),
    new Uint8Array(65536),
  ]) {
    const list = { size: bytes.length, digest: (await digest(bytes)).toHex() };
    let pages = 0;
    const reply = (req) => ({
      ...req,
      type: 4,
      payload: bytes.slice(req.offset, req.offset + 1024),
    });
    const copy = await readExport(list, 0xffffffff, (req) => {
      assert.deepEqual(req, {
        type: 11,
        seq: (0xffffffff + pages) >>> 0,
        offset: 1024 * pages++,
      });
      return frame(reply(req));
    });
    assert.deepEqual(copy, bytes);
    if (bytes === original) assert.deepEqual(await unpack(copy), example);
    for (const change of [
      { type: 15 },
      { seq: 44 },
      { offset: 1 },
      { payload: new Uint8Array() },
    ]) {
      await assert.rejects(
        readExport(list, 0, (req) => frame({ ...reply(req), ...change })),
        /SIZE|STALE/,
      );
    }
    await assert.rejects(
      readExport({ ...list, digest: "wrong" }, 0, (req) => frame(reply(req))),
      /DIGEST/,
    );
  }
  await assert.rejects(
    readExport({ size: 65537 }, 0, () => assert.fail()),
    /SIZE/,
  );
});
test("SPI NACK, control, response and poll agree with independent CRC vectors", () => {
  const header = { seq: 42, epoch: 7 };
  const commands = [
    { type: 6, code: "SEQUENCE", expected: 41 },
    { type: 7, packet: readFrame(Uint8Array.fromHex(frames[2])) },
    {
      type: 8,
      packet: { type: 15, seq: 2, offset: 4, payload: new Uint8Array() },
    },
    { type: 9 },
  ];
  vectors.control.forEach(([prefix, check], i) => {
    const bytes = new Uint8Array(1024);
    bytes.set(Uint8Array.fromHex(prefix));
    bytes.set(Uint8Array.fromHex(check), 1020);
    const expected = { ...header, ...commands[i] };
    assert.deepEqual(spiControl(expected), bytes);
    assert.deepEqual(readSpiControl(bytes), expected);
    bytes[1019] ^= 1;
    assert.throws(() => readSpiControl(bytes), /CRC/);
    new DataView(bytes.buffer).setUint32(
      1020,
      crc(bytes.subarray(0, 1020)),
      true,
    );
    assert.throws(() => readSpiControl(bytes), /FORMAT/);
  });
  const data = (n) =>
    spiControl({
      ...header,
      type: 7,
      packet: { seq: 3, type: 4, payload: new Uint8Array(n) },
    });
  assert.equal(readSpiControl(data(968)).packet.payload.length, 968);
  assert.throws(() => data(969), /SIZE/);
  assert.throws(
    () => spiControl({ ...header, type: 6, code: "unknown", expected: 0 }),
    /FORMAT/,
  );
});
test("resume binds staged and verified transactions to one device and target", () => {
  for (const record of [
    vectors.pending,
    { ...vectors.pending, target: "pair", slot: null },
  ]) {
    const { state, nextOffset, ...claim } = record;
    assert.equal(resumeOffset(record, claim), 1024);
    for (const key of Object.keys(claim))
      assert.throws(
        () => resumeOffset(record, { ...claim, [key]: "changed" }),
        /BOARD|STALE/,
      );
    for (const invalid of [
      "trial",
      "active",
      "staging",
      "verified",
      "idle",
      "rollback",
      "recovery",
      "other",
      null,
      undefined,
    ]) {
      assert.throws(
        () => resumeOffset({ ...record, state: invalid }, claim),
        /STATE/,
      );
    }
    assert.throws(
      () => resumeOffset({ ...record, nextOffset: 1501 }, claim),
      /RANGE/,
    );
    const verified = { ...record, state: "verifiedPaused" };
    assert.throws(() => resumeOffset(verified, claim), /RANGE/);
    assert.equal(resumeOffset({ ...verified, nextOffset: 1500 }, claim), 1500);
  }
});

for (const [target, slot] of [
  ["pair", 101],
  ["program", null],
  ["program", -1],
  ["program", 101.5],
]) {
  test(
    "matching invalid resume destination " +
      target +
      "/" +
      slot +
      " is rejected",
    () => {
      const {
        state: initial,
        nextOffset,
        ...claim
      } = { ...vectors.pending, target, slot };
      for (const state of [initial, "verifiedPaused"]) {
        const pending = {
          ...claim,
          state,
          nextOffset: state === "paused" ? nextOffset : claim.size,
        };
        assert.throws(() => resumeOffset(pending, claim), /RANGE/);
      }
    },
  );
}
test("program slots respect confirmed capacity and preserve transfer limits", () => {
  const { state, nextOffset, ...claim } = vectors.pending;
  for (const slot of [0, 99, 100, 127]) {
    const identity = { ...claim, slot, size: 65536 };
    for (const offset of [0, 65536])
      assert.equal(
        resumeOffset({ ...identity, state, nextOffset: offset }, identity),
        offset,
      );
  }
  for (const slot of [128, "101", true, NaN, Infinity, 2 ** 32]) {
    const identity = { ...claim, slot };
    assert.throws(
      () => resumeOffset({ ...identity, state, nextOffset }, identity),
      /RANGE|STALE/,
    );
  }
  const extra = { ...claim, slot: 128 };
  const pending = { ...extra, state, nextOffset };
  assert.equal(resumeOffset(pending, extra, 129), 1024);
  for (const count of [null, 127, 128, 129.5, Infinity, 2 ** 32 + 1]) {
    assert.throws(() => resumeOffset(pending, extra, count), /RANGE/);
  }
  const pair = { ...claim, target: "pair", slot: null, size: 0xffffffff };
  assert.equal(
    resumeOffset({ ...pair, state, nextOffset: pair.size }, pair),
    pair.size,
  );
  for (const record of [
    { ...claim, size: 65537 },
    { ...pair, size: 2 ** 32 },
  ]) {
    assert.throws(
      () => resumeOffset({ ...record, state, nextOffset }, record),
      /RANGE/,
    );
  }
});
