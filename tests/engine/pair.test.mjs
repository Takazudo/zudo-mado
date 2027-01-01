import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, verify, createHash } from "node:crypto";
import { canonical } from "../../packages/contract/index.mjs";
import {
  crc,
  step,
  resumeOffset,
  spiControl,
  readSpiControl,
} from "../../packages/contract/wire.mjs";

const encode = (x) => Buffer.from(canonical(x));
const digest = (x) => createHash("sha256").update(x).digest("hex");
const integrity = (x) => crc(encode(x));
const boardId = "testboard";
const rp = Buffer.from(Array.from({ length: 1200 }, (_, i) => i * 5));
const seed = Buffer.from(Array.from({ length: 1500 }, (_, i) => i * 7));
const manifest = {
  model: "MADO",
  protocol: 1,
  generation: 10,
  rpVersion: "1.0.1",
  seedVersion: "1.0.1",
  rpSize: rp.length,
  seedSize: seed.length,
  rpDigest: digest(rp),
  seedDigest: digest(seed),
  engineMin: "1.0.0",
  engineBefore: "2.0.0",
  keyId: "ephemeral",
};
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const signed = (m) => sign(null, encode(m), privateKey);

// Software-only peer. The signing key, journal and inactive bytes die with this test.
// The MCU rejects PAIR until a release trust root and boot/storage contract exist.
class Peer {
  phase = "idle";
  generation = 9;
  journal = [];
  thru = true;
  record(event, offset = this.offset) {
    const state = step(this.phase, event);
    const body = { ...this.identity, nextOffset: offset, state, bank: "B" };
    this.journal.push({ body, crc: integrity(body) });
    this.phase = state;
    this.offset = offset;
  }
  begin(m, sig, other) {
    if (!verify(null, encode(m), publicKey, sig)) throw Error("SIGNATURE");
    if (m.generation <= this.generation) throw Error("VERSION");
    if (
      canonical(m) !== canonical(manifest) ||
      other.length !== m.rpSize ||
      digest(other) !== m.rpDigest
    )
      throw Error("PAIR");
    if (this.phase !== "idle") throw Error("STATE");
    this.identity = {
      generation: this.generation,
      target: "pair",
      slot: null,
      boardId,
      transferId: "a12",
      size: m.rpSize + m.seedSize,
      digest: digest(encode(m)),
    };
    this.bank = Buffer.alloc(m.seedSize);
    this.record("PAIR", 0);
  }
  write(wire) {
    const { type, packet } = readSpiControl(wire);
    if (type !== 7 || packet.type !== 4 || this.phase !== "staging")
      throw Error("STATE");
    const { offset, payload } = packet;
    if (
      !payload.length ||
      offset !== this.offset ||
      offset + payload.length > this.bank.length
    )
      throw Error("RANGE");
    this.bank.set(payload, offset);
    this.record("DATA", offset + payload.length);
  }
  resume(claim) {
    // Host progress includes the RP bytes. Seed's offsets are always relative.
    const nextOffset = resumeOffset(
      {
        ...this.identity,
        state: this.phase,
        nextOffset: manifest.rpSize + this.offset,
      },
      claim,
    );
    this.record("MATCH");
    return nextOffset - manifest.rpSize;
  }
  check() {
    if (
      this.offset !== this.bank.length ||
      digest(this.bank) !== manifest.seedDigest
    ) {
      this.record("DIGEST");
      return false;
    }
    this.record("VERIFY");
    return true;
  }
  activate(now) {
    this.record("ACTIVATE");
    this.deadline = now + 5000;
  }
  health(now, report) {
    if (this.phase !== "trial") throw Error("STATE");
    if (now >= this.deadline) return this.record("TIMEOUT");
    if (
      report.generation !== manifest.generation ||
      report.rpVersion !== manifest.rpVersion ||
      report.seedVersion !== manifest.seedVersion ||
      !report.rpHealthy ||
      !report.seedHealthy
    )
      return this.record("FAULT");
    this.provisional = true;
  }
  hello(marker) {
    if (
      !this.provisional ||
      this.phase !== "trial" ||
      marker?.crc !== integrity(marker.body) ||
      marker.body.generation !== manifest.generation ||
      marker.body.digest !== this.identity.digest
    )
      return this.record("FAULT");
    this.record("HEALTH");
    this.generation = marker.body.generation;
  }
  power() {
    const saved = this.journal.findLast((r) => r.crc === integrity(r.body));
    if (!saved) {
      this.phase = "recovery";
      return;
    }
    this.phase = saved.body.state;
    this.offset = saved.body.nextOffset;
    this.record("POWER");
  }
}
const data = (offset, payload) =>
  spiControl({
    type: 7,
    epoch: 7,
    seq: offset ? 3 : 2,
    packet: { type: 4, seq: offset ? 2 : 1, offset, payload },
  });
function stage() {
  const p = new Peer();
  p.begin(manifest, signed(manifest), rp);
  p.write(data(0, seed.subarray(0, 968)));
  p.journal.push({ body: { nextOffset: 1450 }, crc: 0 });
  p.power();
  assert.equal(p.phase, "paused");
  assert.equal(p.offset, 968);
  assert.throws(() => p.resume({ ...p.identity, slot: 103 }), /STALE/);
  assert.equal(p.resume(p.identity), 968);
  p.write(data(968, seed.subarray(968)));
  return p;
}
const report = {
  rpVersion: "1.0.1",
  seedVersion: "1.0.1",
  generation: 10,
  rpHealthy: true,
  seedHealthy: true,
};
test("isolated pair peer checks signed identity, Seed-relative extents and the final RP marker", () => {
  const p = new Peer();
  assert.throws(() => p.begin(manifest, Buffer.alloc(64), rp), /SIGNATURE/);
  const downgrade = { ...manifest, generation: 9 };
  assert.throws(() => p.begin(downgrade, signed(downgrade), rp), /VERSION/);
  assert.throws(() => p.begin(manifest, signed(manifest), seed), /PAIR/);
  const a = stage();
  assert.ok(a.check());
  a.activate(1);
  a.health(5000, report);
  assert.equal(a.phase, "trial");
  assert.equal(a.generation, 9);
  const body = { generation: 10, digest: a.identity.digest };
  a.hello({ body, crc: integrity(body) });
  a.power();
  assert.equal(a.phase, "active");
  assert.equal(a.generation, 10);
});
test("corrupt, torn, late, mismatched and interrupted trials never commit", () => {
  const a = stage();
  a.bank[8] ^= 1;
  assert.equal(a.check(), false);
  assert.equal(a.phase, "rollback");
  for (const fail of [
    (p) => p.power(),
    (p) => p.health(5000, report),
    (p) => p.health(20, { ...report, rpHealthy: false }),
    (p) => {
      p.health(100, report);
      p.hello({ body: { generation: 10 }, crc: 1 });
    },
  ]) {
    const p = stage();
    assert.ok(p.check());
    p.activate(0);
    p.record("DISCONNECT");
    fail(p);
    assert.equal(p.phase, "rollback");
    assert.equal(p.generation, 9);
    assert.ok(p.thru);
  }
  const empty = new Peer();
  empty.power();
  assert.equal(empty.phase, "recovery");
});
