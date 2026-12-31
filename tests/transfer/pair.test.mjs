// No external inputs. Tiny patterned arrays exercise the published pair vector.
// Admission is an exact local fixture pin, never an official signature verifier.
import test from "node:test";
import assert from "node:assert/strict";
import { digest } from "../../packages/contract/index.mjs";
import {
  frame,
  readFrame,
  step,
  resumeOffset,
  crc,
} from "../../packages/contract/wire.mjs";
import { encode, decode } from "../../packages/transfer/cdc.mjs";
import { mkdirSync, writeFileSync, mkdtempSync } from "node:fs";

const sha = async (b) => (await digest(b)).toHex();
const rp = new Uint8Array(1200).fill(17),
  seed = new Uint8Array(900).fill(34);
const fixture = {
  model: "MADO",
  protocol: 1,
  generation: 10,
  rpVersion: "1.1.0",
  seedVersion: "1.1.0",
  rpSize: rp.length,
  seedSize: seed.length,
  rpDigest: await sha(rp),
  seedDigest: await sha(seed),
  engineMin: "1.0.0",
  engineBefore: "2.0.0",
  keyId: "simulation-only",
};
const pin = await sha(encode(fixture));
const previous = {
  generation: 9,
  rp: new Uint8Array([1]),
  seed: new Uint8Array([2]),
};
const source = new Uint8Array([...rp, ...seed]);
mkdirSync("test-results", { recursive: true });
const out = mkdtempSync("test-results/pair-");

async function trial(fault, manifest = fixture) {
  const trace = [];
  let active = previous,
    state = "idle",
    offset = 0;
  function event(name) {
    state = step(state, name);
    trace.push({ name, state, offset, generation: active.generation });
  }
  const candidate = decode(
    readFrame(frame({ type: 13, seq: 0, payload: encode(manifest) })).payload,
  );
  if (candidate.generation <= active.generation) throw Error("VERSION");
  if (candidate.seedVersion !== fixture.seedVersion) throw Error("PAIR");
  if ((await sha(encode(candidate))) !== pin) throw Error("SIGNATURE");
  event("PAIR");
  const bytes = new Uint8Array(candidate.rpSize + candidate.seedSize);
  const inner = new Uint8Array(candidate.seedSize);
  let seq = 1,
    confirmed = 0;
  for (; offset < bytes.length;) {
    const sent = frame({
      type: 4,
      seq,
      offset,
      payload: source.slice(offset, offset + 1024),
    });
    const q = readFrame(sent);
    bytes.set(q.payload, q.offset);
    const start = Math.max(q.offset, candidate.rpSize);
    offset += q.payload.length;
    if (start < offset) {
      const relative = start - candidate.rpSize;
      assert.equal(relative, confirmed);
      inner.set(bytes.slice(start, offset), relative);
      confirmed = offset - candidate.rpSize;
    }
    const reply = frame({ type: 15, seq: seq++, offset });
    trace.push({ request: sent.toHex(), reply: reply.toHex(), confirmed });
    event("DATA");
    if (offset === 2048) {
      assert.equal(confirmed, 848);
      event("DISCONNECT");
      const claim = {
        boardId: "testboard",
        transferId: "pair1",
        generation: 9,
        digest: pin,
        target: "pair",
        slot: null,
        size: bytes.length,
      };
      assert.equal(
        resumeOffset({ ...claim, state, nextOffset: offset }, claim),
        2048,
      );
      event("MATCH");
      // Seed retained only the first 400 bytes. Recover independently of outer ACK.
      confirmed = 400;
      inner.fill(0, confirmed);
      inner.set(bytes.slice(candidate.rpSize + confirmed, offset), confirmed);
      confirmed = offset - candidate.rpSize;
    }
  }
  assert.deepEqual(inner, seed);
  if (fault === "digest") inner[0] ^= 1;
  if (
    (await sha(inner)) !== candidate.seedDigest ||
    (await sha(bytes.slice(0, candidate.rpSize))) !== candidate.rpDigest
  )
    event("DIGEST");
  else {
    event("VERIFY");
    if (fault === "power") event("POWER");
    else {
      event("ACTIVATE");
      const marker = encode({ generation: candidate.generation, digest: pin });
      const sum = crc(marker);
      if (fault === "torn") marker[0] ^= 1;
      if (fault === "timeout") event("TIMEOUT");
      else if (fault === "one-sided") event("FAULT");
      else if (sum !== crc(marker)) event("POWER");
      else {
        event("HEALTH");
        active = {
          generation: candidate.generation,
          rp: bytes.slice(0, candidate.rpSize),
          seed: inner,
        };
      }
    }
  }
  writeFileSync(
    out + "/" + fault + ".json",
    JSON.stringify({ trace, generation: active.generation, state }),
  );
  return { state, active };
}
test("synthetic pair pin, crossing write, independent Seed replay and joint rollback", async () => {
  for (const fault of ["digest", "power", "timeout", "one-sided", "torn"]) {
    const { state, active } = await trial(fault);
    assert.equal(state, "rollback");
    assert.equal(active, previous);
  }
  assert.deepEqual(await trial("healthy"), {
    state: "active",
    active: { generation: 10, rp, seed },
  });
  await assert.rejects(
    trial("downgrade", { ...fixture, generation: 9 }),
    /VERSION/,
  );
  await assert.rejects(
    trial("mixed", { ...fixture, seedVersion: "1.2.0" }),
    /PAIR/,
  );
  await assert.rejects(
    trial("untrusted", { ...fixture, keyId: "other" }),
    /SIGNATURE/,
  );
});
