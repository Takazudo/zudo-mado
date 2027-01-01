import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { compile } from "../../sdk/index.mjs";
import graph from "../../contracts/example.json" with { type: "json" };
import frames from "../../contracts/frames.json" with { type: "json" };
import {
  crc,
  frame,
  readFrame,
  spiControl,
  readSpiControl,
  readExport,
} from "../../packages/contract/wire.mjs";
import { Supervisor } from "../../firmware/loader/supervisor.mjs";
import { Flash, sha, address } from "../../firmware/loader/storage.mjs";
import { Relay, json, decode } from "../../firmware/loader/relay.mjs";

const boardId = "testboard",
  generation = 9,
  transferId = "a12",
  slot = 101;
const device = {
  boardId,
  model: "MADO",
  protocol: 1,
  generation,
  rpVersion: "1.0.0",
  seedVersion: "1.0.0",
};
const seedHello = (epoch, changes = {}) => ({
  ...device,
  engine: "1.0.0",
  capabilities: 255,
  freeBytes: 2097152,
  epoch,
  ...changes,
});
const token = { boardId, transferId };
const image = await compile(graph);
const request = {
  ...token,
  generation,
  slot,
  id: graph.meta.id,
  version: "1.0.0",
  digest: sha(image),
  size: image.length,
  replace: false,
};
const good = {
  generation: 10,
  rpVersion: "1.0.0",
  seedVersion: "1.0.0",
  rpHealthy: true,
  seedHealthy: true,
  loadedDigest: request.digest,
  validSlice: true,
};
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const rp = Buffer.alloc(1200, 86),
  seed = Buffer.alloc(900, 93),
  pair = Buffer.concat([rp, seed]);
function release(changes = {}) {
  const manifest = {
    model: "MADO",
    protocol: 1,
    generation: 12,
    rpVersion: "1.1.0",
    seedVersion: "1.1.0",
    rpDigest: sha(rp),
    seedDigest: sha(seed),
    rpSize: rp.length,
    seedSize: seed.length,
    engineMin: "1.0.0",
    engineBefore: "2.0.0",
    keyId: "ephemeral",
    ...changes,
  };
  return {
    ...token,
    generation,
    manifest,
    signature: sign(null, json(manifest), privateKey).toString("hex"),
  };
}
const factory = await Promise.all(
  Array.from({ length: 100 }, async (_, i) => {
    const meta = { ...graph.meta, id: String(i + 1).padStart(3, "0") };
    const bytes = await compile({ ...graph, meta }, { factory: true });
    return {
      bytes,
      id: meta.id,
      version: meta.version,
      name: meta.title,
      digest: sha(bytes),
      size: bytes.length,
      bank: 0,
    };
  }),
);

function syntheticRelay(exchange) {
  let greeting;
  return new Relay((bytes) => {
    if (bytes[3] === 1) {
      greeting = Buffer.from(bytes);
      return spiControl({ type: 9, epoch: 0, seq: 0 });
    }
    if (greeting) {
      const reply = greeting;
      greeting = null;
      const { seq } = readSpiControl(bytes);
      reply.writeUInt32LE(seq, 4);
      reply.writeUInt32LE(crc(reply.subarray(0, 1020)), 1020);
      return reply;
    }
    return exchange(bytes);
  });
}
async function fixture(peer = {}) {
  const flash = new Flash();
  const entries = factory.map(({ bytes, ...item }, i) => {
    flash.provision(i, bytes);
    return item;
  });
  let now = 0,
    next,
    offset = 0;
  const received = [],
    commands = [];
  let pending = null;
  let os;
  const relay = syntheticRelay((bytes) => {
    const { seq, epoch, type, packet } = readSpiControl(bytes);
    const header = { seq, epoch };
    if (type === 9) return spiControl({ ...header, type: 8, packet: next });
    commands.push(packet.type);
    if (packet.type === 3 || packet.type === 13) {
      assert.equal(pending, null);
      offset = received.length = 0;
      const r = decode(packet.payload);
      pending = {
        ...r,
        target: r.manifest ? "pair" : "program",
        slot: r.slot ?? null,
        size: r.size ?? pair.length,
        digest: r.digest ?? sha(json(r.manifest)),
        state: "paused",
      };
      for (const k of ["manifest", "signature", "id", "version", "replace"])
        delete pending[k];
    }
    if (packet.type === 5) pending.state = "verifiedPaused";
    if (packet.type === 6 || packet.type === 7) {
      assert.equal(decode(packet.payload).transferId, pending.transferId);
      pending = null;
      offset = 0;
    }
    if (packet.type === 4) {
      assert.equal(packet.offset, offset);
      received.push(Buffer.from(packet.payload));
      offset += packet.payload.length;
    }
    next = { seq: packet.seq, type: 15, offset };
    if (packet.type === 1)
      next.payload = json(
        seedHello(epoch, {
          generation: os.state.generation,
          pending: pending ? { ...pending, nextOffset: offset } : null,
          ...peer,
        }),
      );
    return spiControl({ ...header, type: 9 });
  });
  const options = {
    device,
    flash,
    factory: entries,
    relay,
    trust: new Map([["ephemeral", publicKey]]),
    clock: () => now,
  };
  os = new Supervisor(options);
  await os.boot();
  assert.equal(os.phase, "recovery");
  await os.factoryReset();
  await os.boot();
  assert.equal(os.phase, "idle");
  assert.equal(os.thru, true);
  os.reconcile({ ...device, digest: entries[0].digest });
  assert.ok(os.running && os.thru);
  let seq = 0;
  const send = async (type, data, offset = 0, error) => {
    const bytes = frame({
      type,
      seq: seq++,
      offset,
      payload:
        data instanceof Uint8Array ? data : data ? json(data) : undefined,
    });
    const result = await os.request(bytes);
    assert.deepEqual(await os.request(bytes), result);
    const reply = readFrame(result);
    if (error) {
      assert.equal(reply.type, 16);
      assert.equal(decode(reply.payload).code, error);
    } else
      assert.equal(
        reply.type,
        type === 11 ? 4 : 15,
        reply.payload.length < 500 ? Buffer.from(reply.payload).toString() : "",
      );
    return reply;
  };
  const hello = async () => {
    seq = 0;
    return decode((await send(1)).payload);
  };
  assert.equal(
    decode((await os.request(Uint8Array.fromHex(frames[0]))).slice(16, -4))
      .generation,
    9,
  );
  await hello();
  const stage = async (bytes = image, start = 0) => {
    for (let i = start; i < bytes.length; i += 1024)
      assert.equal(
        (await send(4, bytes.slice(i, i + 1024), i)).offset,
        Math.min(i + 1024, bytes.length),
      );
  };
  return {
    os,
    flash,
    send,
    stage,
    hello,
    received,
    commands,
    relay,
    advance: (n) => {
      now += n;
      os.tick();
    },
  };
}
test("U framing, duplicate ACK, durable staging, identity, K preflight and immutable export", async () => {
  const { os, flash, send, hello, stage, received } = await fixture();
  assert.equal(decode((await send(2)).payload).slots[0].id, "001");
  await send(3, { ...request, slot: 99 }, 0, "RANGE");
  await send(3, { ...request, boardId: "other" }, 0, "BOARD");
  await send(3, request);
  assert.ok(os.muted && !os.running);
  await send(4, image.slice(0, 77));
  const changed = frame({
    type: 4,
    seq: os.seq - 1,
    payload: image.slice(0, 76),
  });
  assert.equal(
    decode(readFrame(await os.request(changed)).payload).code,
    "STALE",
  );
  await send(4, image, 0, "STALE");
  await os.boot();
  const { nextOffset, state, ...claim } = (await hello()).pending;
  assert.equal(nextOffset, 77);
  assert.equal(state, "paused");
  await send(8, { ...claim, digest: "0".repeat(64) }, 0, "STALE");
  await send(8, claim);
  await stage(image, 77);
  await send(5);
  assert.deepEqual(Buffer.concat(received), Buffer.from(image));
  os.disconnect();
  await hello();
  await send(8, claim);
  await send(4, image, 0, "STATE");
  await send(6, token);
  await send(7, token, 0, "STATE");
  await os.health(good);
  assert.ok(os.thru && !os.running);
  assert.throws(
    () => os.reconcile({ ...device, digest: request.digest }),
    /PAIR/,
  );
  os.reconcile({ ...good, digest: request.digest });
  assert.ok(os.running && os.thru);
  const ref = { boardId, slot, digest: request.digest };
  await send(17, { boardId, slot, name: "改名" });
  const t = decode((await send(2, null, slot)).payload).slots[0];
  assert.equal(t.name, "改名");
  assert.deepEqual(
    await readExport(t, os.seq, async (r) =>
      frame(await send(11, ref, r.offset)),
    ),
    image,
  );
  await send(10, ref, 0, "BUSY");
  await send(9, { boardId, slot: 0, digest: factory[0].digest });
  await send(10, ref);
  assert.equal(decode((await send(2, null, slot)).payload).slots[0].size, 0);
  assert.throws(() => flash.erase(0, 4096), /STORAGE/);
  await send(10, { boardId, slot: 0, digest: factory[0].digest }, 0, "RANGE");
});
test("signed pair splits at RP boundary, rejects downgrade, mixed versions and tamper", async () => {
  const { os, send, stage, received } = await fixture();
  await send(13, { ...release(), signature: "00".repeat(64) }, 0, "SIGNATURE");
  await send(13, release({ generation: 9 }), 0, "VERSION");
  await send(13, release({ seedVersion: "1.0.0" }), 0, "VERSION");
  await send(13, release({ rpSize: 2 ** 21 + 1 }), 0, "SIZE");
  await send(13, release());
  await stage(pair);
  await send(5);
  assert.deepEqual(Buffer.concat(received), seed);
  await send(6, token);
  await assert.rejects(os.health(good), /PAIR/);
  assert.equal(os.phase, "rollback");
  await send(12, { boardId, slot: 0, digest: factory[0].digest });
  await send(13, { ...release(), generation: 10 });
  const bad = Buffer.from(pair);
  bad[1500] ^= 1;
  await stage(bad);
  await send(5, null, 0, "DIGEST");
  assert.equal(os.phase, "rollback");
});
test("joint marker survives reset and requires peer agreement", async () => {
  const { os, send, stage, hello } = await fixture();
  await send(13, release());
  await stage(pair);
  await send(5);
  await send(6, token);
  os.disconnect();
  const report = {
    ...good,
    generation: 12,
    seedVersion: "1.1.0",
    rpVersion: "1.1.0",
  };
  await os.health(report);
  await os.boot();
  assert.equal((await hello()).generation, 12);
  assert.equal(os.phase, "active");
  assert.ok(os.thru && !os.running);
  os.reconcile({ ...report, digest: factory[0].digest });
  assert.ok(os.running);
});
test("watchdog survives disconnect and never auto-activates", async () => {
  const { os, send, stage, advance } = await fixture();
  await send(3, request);
  await stage();
  await send(5);
  await send(6, token);
  advance(4999);
  os.disconnect();
  advance(1);
  assert.equal(os.phase, "rollback");
  assert.equal(os.state.generation, 9);
  assert.ok(os.thru);
});
test("torn progress and torn joint marker select previous durable writes", async () => {
  const { os, flash, send, stage, hello } = await fixture();
  await send(3, request);
  await send(4, image.slice(0, 32));
  const original = flash.program.bind(flash);
  const cut = () => {
    flash.program = (at, b) => {
      if (b.length === 4) {
        original(at, b.slice(0, 2));
        flash.program = original;
        throw Error("power cut");
      }
      original(at, b);
    };
  };
  cut();
  await assert.rejects(send(4, image.slice(32, 64), 32), /power cut/);
  await os.boot();
  const { nextOffset, state, ...claim } = (await hello()).pending;
  assert.equal(nextOffset, 32);
  assert.equal(state, "paused");
  await send(8, claim);
  await stage(image, 32);
  await send(5);
  await send(6, token);
  cut();
  await assert.rejects(os.health(good), /power cut/);
  await os.boot();
  assert.equal(os.phase, "rollback");
  assert.equal(os.state.generation, 9);
  assert.equal(os.state.selected, 0);
  assert.ok(flash.wear.some((n) => n > 0));
  flash.erase(0x1200000, 0x200000);
  await os.boot();
  assert.equal(os.phase, "recovery");
  await hello();
  await send(12, { boardId, slot: 0, digest: factory[0].digest });
  assert.equal(os.phase, "idle");
});
test("corrupt active program cannot prevent independent factory recovery", async () => {
  const { os, flash, send, stage } = await fixture();
  await send(3, request);
  await stage();
  await send(5);
  await send(6, token);
  await os.health(good);
  flash.program(address(slot, 0), [0]);
  await os.boot();
  assert.equal(os.phase, "recovery");
  await os.factoryReset();
  assert.equal(os.state.selected, 0);
  assert.equal(os.thru, true);
  await os.boot(true);
  assert.equal(os.phase, "recovery");
});
test("rejected K content and lost peer fail closed", async () => {
  const { os, send, stage, relay } = await fixture();
  const bad = image.slice();
  bad[42] ^= 1;
  await send(3, { ...request, digest: sha(bad) });
  await stage(bad);
  await send(5, null, 0, "DIGEST");
  await send(12, { boardId, slot: 0, digest: factory[0].digest });
  let attempts = 0;
  relay.exchange = () => {
    attempts++;
    return null;
  };
  await send(3, { ...request, generation: 10 });
  await stage();
  await send(5, null, 0, "TIMEOUT");
  assert.equal(attempts, 4);
  assert.equal(os.phase, "rollback");
});

test("failed replacement cannot overwrite the last good bank or activate twice", async () => {
  const { os, send, stage, flash, hello, relay } = await fixture();
  await send(3, request);
  await stage();
  await send(5);
  await send(6, token);
  await os.health(good);
  const b = await compile({
    ...graph,
    meta: { ...graph.meta, version: "1.1.0" },
  });
  const update = {
    ...request,
    generation: 10,
    size: b.length,
    digest: sha(b),
    version: "1.1.0",
  };
  await send(3, update, 0, "STALE");
  await send(3, { ...update, replace: true });
  await stage(b);
  await send(5);
  assert.deepEqual(
    flash.read(address(slot, 0), image.length),
    Buffer.from(image),
  );
  assert.deepEqual(flash.read(address(slot, 1), b.length), Buffer.from(b));
  let sent = 0;
  relay.exchange = () => {
    sent++;
    return null;
  };
  await send(6, token, 0, "TIMEOUT");
  assert.equal(sent, 1);
  await os.boot();
  await hello();
  assert.equal(os.phase, "rollback");
  assert.equal(os.item(slot).version, request.version);
  assert.equal(os.state.selected, slot);
  assert.equal(os.state.generation, 10);
});

test("Seed resume after lost ACK restarts at the inner durable offset", () => {
  const data = Buffer.alloc(2200, 42);
  const claim = {
    target: "program",
    slot,
    transferId,
    boardId,
    generation,
    size: data.length,
    digest: sha(data),
  };
  const offsets = [];
  let ack,
    drop = true;
  const relay = syntheticRelay((bytes) => {
    const { type, epoch, seq, packet } = readSpiControl(bytes);
    if (type === 9) {
      if (drop && ack.offset === 968) {
        drop = false;
        return null;
      }
      return spiControl({ type: 8, epoch, seq, packet: ack });
    }
    ack = { type: 15, seq: packet.seq, offset: 0 };
    switch (packet.type) {
      case 4:
        offsets.push(packet.offset);
        ack.offset = packet.offset + packet.payload.length;
        break;
      case 1:
        ack.payload = json({
          ...seedHello(epoch),
          pending: drop ? null : { ...claim, state: "paused", nextOffset: 968 },
        });
        break;
      case 8:
        assert.deepEqual(decode(packet.payload), claim);
        ack.offset = 968;
        break;
      case 5:
        ack.offset = data.length;
        break;
    }
    return spiControl({ type: 9, epoch, seq });
  });
  relay.stage({ ...claim, request }, data, device);
  assert.deepEqual(offsets, [0, 968, 1936]);
});

test("a changed spare fails the final integrity check before trial", async () => {
  const { os, send, stage, relay, flash } = await fixture();
  await send(3, request);
  await stage();
  await send(5);
  flash.program(address(slot, 0), [0]);
  relay.exchange = () => assert.fail("must not activate");
  await send(6, token, 0, "DIGEST");
  assert.equal(os.phase, "rollback");
  assert.equal(os.state.generation, 9);
});

test("a command rejection is terminal even if the inner code resembles link loss", () => {
  let exchanges = 0;
  const relay = syntheticRelay((bytes) => {
    const { type, epoch, seq } = readSpiControl(bytes);
    exchanges++;
    return spiControl(
      type === 7
        ? { type: 9, epoch, seq }
        : {
            type: 8,
            epoch,
            seq,
            packet: { type: 16, seq: 0, payload: json({ code: "TIMEOUT" }) },
          },
    );
  });
  assert.throws(
    () => relay.stage({ target: "program", request }, image),
    /TIMEOUT/,
  );
  assert.equal(exchanges, 2);
});

test("pair validates Seed before RP erase and again before Seed writes", async () => {
  const peer = {};
  const { os, send, stage, flash, commands } = await fixture(peer);
  const initial = flash.wear.slice();
  for (const [k, v, error] of [
    ["boardId", "foreign", "BOARD"],
    ["model", "other", "PAIR"],
    ["protocol", 2, "PAIR"],
    ["generation", 8, "STALE"],
    ["generation", 10, "STALE"],
    ["engine", "2.0.0", "VERSION"],
    ["rpVersion", "1.0.1", "VERSION"],
    ["seedVersion", "0.9.0", "VERSION"],
    ["capabilities", 0, "PAIR"],
    ["freeBytes", seed.length - 1, "SIZE"],
    ["epoch", 0, "STALE"],
  ]) {
    peer[k] = v;
    await send(13, release(), 0, error);
    delete peer[k];
    assert.equal(os.phase, "idle");
    assert.deepEqual(flash.wear, initial);
  }
  await send(13, release());
  await stage(pair);
  peer.protocol = 2;
  await send(5, null, 0, "PAIR");
  assert.equal(os.phase, "rollback");
  assert.ok(commands.length && commands.every((n) => n === 1));
});
test("truncated VERIFY rolls back persistently before any Seed writes", async () => {
  const { os, send, commands } = await fixture();
  await send(3, request);
  await send(4, image.slice(0, 31));
  await send(5, null, 0, "TRUNCATED");
  assert.equal(os.phase, "rollback");
  await os.boot();
  assert.equal(os.phase, "rollback");
  assert.equal(os.state.pending, null);
  assert.ok(os.thru && os.muted && !commands.length);
});
test("verified CANCEL releases both spares and preserves a fresh transfer", async () => {
  const { os, send, stage, commands } = await fixture();
  await send(3, request);
  await stage();
  await send(5);
  await send(7, token);
  assert.equal(commands.filter((n) => n === 7).length, 1);
  assert.equal(os.phase, "idle");
  await send(3, { ...request, transferId: "a13" });
  await stage();
  await send(5);
  assert.equal(os.phase, "verified");
});
test("CANCEL survives lost reply, disconnect and power before local completion", async () => {
  for (const before of [true, false]) {
    const { os, send, stage, relay, commands, hello } = await fixture();
    await send(3, request);
    await stage();
    await send(5);
    os.disconnect();
    await hello();
    const original = relay.exchange;
    let lost = false;
    relay.exchange = (b) => {
      if (lost) return null;
      if (b[3] === 7 && b[35] === 7) {
        lost = true;
        if (!before) original(b);
        return null;
      }
      return original(b);
    };
    await send(7, token, 0, "TIMEOUT");
    assert.ok(lost && os.thru && os.muted);
    await os.boot();
    assert.equal(os.phase, "rollback");
    relay.exchange = original;
    await hello();
    assert.equal(commands.filter((n) => n === 7).length, 1);
    assert.equal(os.state.pending, null);
    await send(12, { boardId, slot: 0, digest: factory[0].digest });
    await send(3, { ...request, generation: 10, transferId: "a13" });
    await stage();
    await send(5);
    assert.equal(os.phase, "verified");
  }
});

test("relay binds PAIR to the signed manifest, current versions and actual image bytes", async () => {
  const { relay, commands } = await fixture();
  const trust = new Map([["ephemeral", publicKey]]);
  const candidate = (r) => ({
    ...token,
    generation,
    slot: null,
    target: "pair",
    size: pair.length,
    digest: sha(json(r.manifest)),
    request: r,
  });
  const p = candidate(release());
  assert.throws(() => relay.stage(p, pair, device), /SIGNATURE/);
  assert.throws(
    () => relay.stage({ ...p, digest: "a".repeat(64) }, pair, device, trust),
    /SIGNATURE/,
  );
  assert.throws(
    () =>
      relay.stage(
        candidate(release({ engineMin: "1.1.0" })),
        pair,
        device,
        trust,
      ),
    /VERSION/,
  );
  assert.throws(
    () =>
      relay.stage(
        candidate(release({ rpVersion: "1.0.0" })),
        pair,
        device,
        trust,
      ),
    /VERSION/,
  );
  assert.throws(
    () =>
      relay.stage(
        candidate({ ...release(), transferId: "other" }),
        pair,
        device,
        trust,
      ),
    /PAIR/,
  );
  assert.throws(
    () => relay.stage(p, Buffer.alloc(pair.length), device, trust),
    /DIGEST/,
  );
  assert.ok(commands.every((n) => n === 1));
});
test("mismatched Seed spare stays untouched during cancel reconciliation", async () => {
  const peer = {};
  const { os, send, stage, commands, hello } = await fixture(peer);
  await send(3, request);
  await stage();
  await send(5);
  peer.pending = {
    ...request,
    transferId: "other",
    state: "verifiedPaused",
    target: "program",
    nextOffset: image.length,
  };
  await send(7, token, 0, "STALE");
  await send(6, token, 0, "BUSY");
  os.disconnect();
  assert.equal((await hello()).pending.state, "verifiedPaused");
  assert.ok(
    os.thru && os.muted && !commands.includes(7) && !commands.includes(6),
  );
  delete peer.pending;
  await send(7, token);
  assert.equal(os.phase, "idle");
});
