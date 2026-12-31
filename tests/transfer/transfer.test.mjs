import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, mkdtempSync } from "node:fs";
import { example } from "../../sdk/example.mjs";
import { compile, inspect } from "../../sdk/index.mjs";
import {
  frame,
  readFrame,
  resumeOffset,
} from "../../packages/contract/wire.mjs";
import vectors from "../../contracts/transport.json" with { type: "json" };
import {
  Client,
  encode,
  decode,
  receiver,
} from "../../packages/transfer/cdc.mjs";
import { VirtualDevice } from "../../packages/transfer/virtual.mjs";

mkdirSync("test-results", { recursive: true });
const dir = mkdtempSync("test-results/transfer-");
const old = await compile(example()),
  changed = example();
changed.meta.version = "1.1.0";
changed.meta.parameters[0].default = 0.6;
const fresh = await compile(changed);
const prior = (await inspect(old)).digest,
  next = (await inspect(fresh)).digest;
const connect = (d, options) => new Client(d.open(options), "testboard");
const identity = (slot, digest) => ({ boardId: "testboard", slot, digest });
async function setup() {
  const d = new VirtualDevice(),
    c = connect(d);
  const claim = await c.begin(old, 101, { transferId: "first" });
  await c.stage(claim, old);
  await c.activate(claim);
  await d.health();
  const row = await c.confirm(claim);
  const backup = await c.backup(row);
  assert.deepEqual(backup, old);
  return { d, c, backup };
}
async function replace(c, backup) {
  return c.begin(fresh, 101, { replace: true, backup, transferId: "second" });
}
function save(name, d, extra = {}) {
  writeFileSync(
    dir + "/" + name + ".json",
    JSON.stringify({
      prior,
      next,
      state: d.state,
      generation: d.generation,
      inventory: Array.from({ length: 128 }, (_, i) => d.row(i)),
      transcript: d.transcript,
      ...extra,
    }),
  );
}

test("real SDK bytes, staged replacement, explicit trial and readback", async () => {
  const { d, c, backup } = await setup();
  assert.notEqual(prior, next);
  const slots = await c.inventory();
  assert.equal(slots.filter((s) => s.factory).length, 100);
  assert.equal(slots.filter((s) => !s.factory).length, 28);
  assert.equal(slots.filter((s) => s.size).length, 1);
  await assert.rejects(c.begin(fresh, 101), /STATE/);
  await assert.rejects(replace(c, fresh), /STALE/);
  const claim = await replace(c, backup);
  await c.stage(claim, fresh);
  assert.equal(d.row(101).digest, prior);
  await c.activate(claim);
  await assert.rejects(c.request(7, claim), /STATE/);
  assert.equal(d.generation, 1);
  await d.health();
  const row = await c.confirm(claim);
  assert.deepEqual(await c.backup(row), fresh);
  assert.equal(row.version, "1.1.0");
  d.power();
  assert.equal(d.generation, 2);
  const again = connect(d);
  assert.deepEqual(await again.backup((await again.inventory())[101]), fresh);
  const restored = await again.begin(backup, 102);
  await again.stage(restored, backup);
  await again.activate(restored);
  await d.health();
  await again.confirm(restored);
  await again.request(9, identity(101, next));
  await assert.rejects(again.request(10, identity(101, next)), /STATE/);
  await again.request(10, identity(102, prior));
  assert.equal(d.row(102).size, 0);
  save("roundtrip", d, { old: old.toHex(), fresh: fresh.toHex() });
});

for (const fault of [
  "disconnect",
  "reset",
  "torn-extent",
  "verified-disconnect",
  "verified-power",
  "trial-power",
  "torn-marker",
  "timeout",
  "bad-load",
  "corruption",
  "cancel",
  "trial-disconnect",
]) {
  test("preserve last good at " + fault, async () => {
    const { d, c, backup } = await setup();
    const claim = await replace(c, backup);
    await c.request(4, fresh.slice(0, 1024));
    let client = c;
    if (["disconnect", "reset", "torn-extent"].includes(fault)) {
      if (fault === "torn-extent") {
        d.tearNextExtent = true;
        await assert.rejects(
          c.request(4, fresh.slice(1024), 1024),
          /DISCONNECT/,
        );
      } else if (fault === "reset") d.power();
      else d.disconnect();
      client = connect(d);
      await assert.rejects(
        client.resume({ ...claim, boardId: "other" }),
        /BOARD/,
      );
      for (const field of [
        "size",
        "slot",
        "target",
        "generation",
        "digest",
        "transferId",
      ])
        await assert.rejects(
          client.resume({ ...claim, [field]: "bad" }),
          /STALE/,
        );
      const result = await client.resume(claim);
      assert.deepEqual(result, { offset: 1024, verified: false });
      await client.stage(claim, fresh, result.offset);
      await client.request(7, {
        boardId: claim.boardId,
        transferId: claim.transferId,
      });
    } else if (fault === "cancel") await c.request(7, claim);
    else {
      await c.request(4, fresh.slice(1024), 1024);
      if (fault === "corruption") {
        d.corruptSpare();
        await assert.rejects(c.request(5), /DIGEST/);
      } else {
        await c.request(5);
        if (fault === "verified-power") d.power();
        else if (fault === "verified-disconnect") {
          d.disconnect();
          client = connect(d);
          assert.deepEqual(await client.resume(claim), {
            offset: fresh.length,
            verified: true,
          });
          await assert.rejects(
            client.request(4, new Uint8Array([1]), fresh.length),
            /STATE/,
          );
          await client.request(7, claim);
        } else {
          await c.activate(claim);
          if (fault === "trial-power") d.power();
          if (fault === "torn-marker") await d.health({ torn: true });
          if (fault === "bad-load") await d.health({ validSlice: false });
          if (fault === "trial-disconnect" || fault === "timeout") {
            d.advance(4999);
            d.disconnect();
            assert.equal(d.state, "trial");
            if (fault === "timeout") d.advance(1);
            else await d.health();
          }
        }
      }
    }
    const committed = fault === "trial-disconnect";
    assert.equal(d.generation, committed ? 2 : 1);
    assert.equal(d.row(101).digest, committed ? next : prior);
    const rolled = [
      "verified-power",
      "trial-power",
      "torn-marker",
      "timeout",
      "bad-load",
      "corruption",
    ].includes(fault);
    assert.equal(d.state, rolled ? "rollback" : committed ? "active" : "idle");
    save(fault, d);
    d.disconnect();
    const after = connect(d);
    await after.hello();
    if (rolled) await after.request(12, identity(101, prior));
    assert.deepEqual(
      await after.backup((await after.inventory())[101]),
      committed ? fresh : old,
    );
  });
}

test("stream splits, coalescing, CRC, stale replay and ACK idempotence", async () => {
  const a = frame({ type: 4, seq: 2, payload: old.slice(0, 1024) }),
    b = frame({ type: 15, seq: 2, offset: 1024 });
  for (const cut of [0, 5, 16, 23, 1043]) {
    const input = receiver();
    input.push(a.slice(0, cut));
    input.push(new Uint8Array([...a.slice(cut), ...b]));
    assert.deepEqual(input.drain(), [a, b]);
    input.finish();
  }
  const partial = receiver();
  partial.push(a.slice(0, 5));
  assert.throws(() => partial.finish(), /TRUNCATED/);
  const d = new VirtualDevice(),
    exchange = d.open();
  const hello = frame({ type: 1, seq: 0 });
  await exchange(hello);
  const stale = readFrame(await exchange(frame({ type: 2, seq: 0 })));
  assert.equal(decode(stale.payload).code, "STALE");
  a[23] ^= 1;
  await assert.rejects(exchange(a), /CRC/);
  const send = d.open();
  const client = new Client(send, "testboard");
  const claim = await client.begin(old, 100);
  await assert.rejects(client.activate(claim), /STATE/);
  await assert.rejects(client.request(4, old.slice(0, 5), 1), /STALE/);
  await assert.rejects(client.request(4, new Uint8Array()), /RANGE/);
  await client.request(4, old.slice(0, 1024));
  const last = d.transcript.at(-1);
  const bytes = Uint8Array.fromHex(last.request);
  assert.equal((await send(bytes)).toHex(), last.reply);
  const q = readFrame(bytes);
  q.payload[0] ^= 1;
  assert.equal(decode(readFrame(await send(frame(q))).payload).code, "STALE");
  assert.equal(d.pending.nextOffset, 1024);
});

test("one pending request and three identical timeout retries, then reconcile", async () => {
  const d = new VirtualDevice();
  const c = new Client(d.open({ drop: (q) => q.type === 4 }), "testboard", {
    timeout: 10,
  });
  const claim = await c.begin(old, 101);
  const pending = c.request(4, old.slice(0, 1024));
  await assert.rejects(c.hello(), /BUSY/);
  await assert.rejects(pending, /TIMEOUT/);
  const lost = d.transcript.filter((r) => r.lost);
  assert.equal(lost.length, 4);
  assert.equal(new Set(lost.map((r) => r.request)).size, 1);
  d.disconnect();
  const again = connect(d);
  assert.equal((await again.resume(claim)).offset, 1024);
  await again.stage(claim, old, 1024);
  assert.equal(d.state, "verified");
  save("lost-ack", d);
});

test("factory source remains protected, storage, capability and board gates", async () => {
  const d = new VirtualDevice();
  const source = example();
  source.meta.id = "001";
  const bytes = await compile(source, { factory: true });
  await d.seedFactory(0, bytes);
  const c = connect(d);
  await assert.rejects(c.begin(old, 0), /RANGE/);
  await assert.rejects(c.begin(bytes, 100), /OWNER/);
  const selected = identity(0, d.row(0).digest);
  await assert.rejects(c.request(10, selected), /STATE/);
  d.corruptFactoryMirror(0);
  await assert.rejects(c.backup(d.row(0)), /DIGEST/);
  await c.request(12, selected);
  assert.deepEqual(
    readFrame(await c.request(11, selected)).payload,
    bytes.slice(0, 1024),
  );
  assert.equal(d.row(0).digest, selected.digest);
  await assert.rejects(
    connect(new VirtualDevice({ boardId: "other" })).hello(),
    /BOARD/,
  );
  await assert.rejects(
    connect(new VirtualDevice({ model: "other" })).hello(),
    /BOARD/,
  );
  await assert.rejects(
    connect(new VirtualDevice({ capacity: 1 })).begin(old, 100),
    /STORAGE/,
  );
  await assert.rejects(
    connect(new VirtualDevice({ capabilities: 0 })).begin(old, 100),
    /CAPABILITY/,
  );
  assert.equal(resumeOffset(vectors.pending, vectors.pending), 1024);
  assert.equal(vectors.pending.size - 1024, 476);
});

test("inventory rejects repeated cursors, duplicates and generation change", async () => {
  for (const fault of ["cursor", "duplicate", "generation"]) {
    const d = new VirtualDevice(),
      send = d.open();
    let count = 0;
    const c = new Client(async (bytes) => {
      const q = readFrame(bytes),
        r = readFrame(await send(bytes)),
        data = decode(r.payload);
      if (q.type === 2) {
        count++;
        if (fault === "cursor") data.next = q.offset;
        if (fault === "duplicate") data.slots[1].index = data.slots[0].index;
      }
      if (q.type === 1 && count) data.generation++;
      return frame({ ...r, payload: encode(data) });
    }, "testboard");
    await assert.rejects(
      c.inventory(),
      fault === "generation" ? /STALE/ : /RANGE/,
    );
    assert.ok(count <= 128);
  }
});

test("lost activation ACK never reboots twice, reconcile on a new connection", async () => {
  const d = new VirtualDevice();
  const c = new Client(d.open({ drop: (q) => q.type === 6 }), "testboard", {
    timeout: 30,
  });
  const claim = await c.begin(old, 100);
  await assert.rejects(c.stage({ ...claim, transferId: "x" }, old), /STALE/);
  await c.stage(claim, old);
  await assert.rejects(c.activate({ ...claim, slot: 101 }), /STALE/);
  await assert.rejects(c.activate(claim), /TIMEOUT/);
  assert.equal(d.transcript.filter((r) => r.lost).length, 1);
  assert.equal(d.state, "trial");
  d.disconnect();
  await d.health();
  const again = connect(d);
  await again.hello();
  assert.equal((await again.confirm(claim)).digest, prior);
});

test("rejected direct BEGIN and export requests do not mutate storage", async () => {
  const { c, d } = await setup();
  const fields = {
    boardId: "testboard",
    transferId: "x",
    generation: 1,
    slot: 101,
    replace: true,
    id: "user/example/lantern",
    version: "1.1.0",
    size: fresh.length,
    digest: next,
  };
  for (const [patch, reason] of [
    [{ generation: 0 }, /STALE/],
    [{ slot: 0 }, /RANGE/],
    [{ boardId: "wrong" }, /BOARD/],
    [{ replace: false }, /STATE/],
    [{ size: 65537 }, /SIZE/],
  ]) {
    await assert.rejects(c.request(3, { ...fields, ...patch }), reason);
  }
  await assert.rejects(c.request(11, identity(101, next)), /STALE/);
  await assert.rejects(c.request(11, identity(101, prior), 1), /RANGE/);
  assert.equal(d.generation, 1);
  assert.equal(d.row(101).digest, prior);
  assert.equal(d.pending, undefined);
});
