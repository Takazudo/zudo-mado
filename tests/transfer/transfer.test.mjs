import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, mkdtempSync } from "node:fs";
import { example } from "../../sdk/example.mjs";
import { compile, inspect } from "../../sdk/index.mjs";
import {
  frame,
  readFrame,
  readExport,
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

// Exercise semantic checks after framing. Re-encode each edited response with F's CRC.
function intercept(client, type, edit) {
  const exchange = client.exchange;
  client.exchange = async (bytes) => {
    const raw = await exchange(bytes);
    if (readFrame(bytes).type !== type) return raw;
    const response = readFrame(raw);
    assert.equal(response.type, 15);
    if (response.payload.length) {
      const data = decode(response.payload);
      edit(data);
      response.payload = encode(data);
    } else edit(response);
    return frame(response);
  };
}

for (const fault of ["verified-power", "deadline", "load", "torn", "digest"]) {
  test(
    "first install can explicitly restore pristine generation zero after " +
      fault,
    async () => {
      const d = new VirtualDevice(),
        c = connect(d);
      const first = await c.begin(old, 101);
      if (fault === "digest") {
        await c.request(4, old.slice(0, 1024));
        await c.request(4, old.slice(1024), 1024);
        d.corruptSpare();
        await assert.rejects(c.request(5), /DIGEST/);
      } else {
        await c.stage(first, old);
        if (fault === "verified-power") d.power();
        else {
          await c.activate(first);
          if (fault === "deadline") d.advance(5000);
          if (fault === "load") await d.health({ loaded: false });
          if (fault === "torn") await d.health({ torn: true });
        }
      }
      assert.equal(d.state, "rollback");
      d.power();
      const after = connect(d);
      const rows = await after.inventory();
      assert.equal(after.board.generation, 0);
      assert.equal(after.board.pending, undefined);
      assert.ok(
        rows.every(
          (row) => !row.active && row.digest === null && row.size === 0,
        ),
      );
      await assert.rejects(after.begin(old, 101), /STATE/);
      await assert.rejects(after.request(12, identity(101, next)), /STALE/);
      await assert.rejects(after.request(12, identity(100, prior)), /STALE/);
      await after.request(12, identity(first.slot, first.digest));
      assert.equal(d.state, "idle");
      assert.equal(d.generation, 0);
      assert.equal((await after.request(14)).value.rpHealthy, false);
      await assert.rejects(after.request(12, identity(101, prior)), /STALE/);
      const second = await after.begin(fresh, 101);
      await after.stage(second, fresh);
      await after.activate(second);
      await d.health();
      assert.deepEqual(await after.backup(await after.confirm(second)), fresh);
      assert.equal(d.generation, 1);
      save("first-" + fault, d);
    },
  );
}

async function factoryDevice() {
  const d = new VirtualDevice();
  const source = example();
  source.meta.id = "001";
  const bytes = await compile(source, { factory: true });
  await d.seedFactory(0, bytes);
  const c = connect(d);
  await c.hello();
  return { d, c, bytes, selected: identity(0, d.row(0).digest) };
}
test("SELECT rejects damaged factory bytes and preserves the healthy user selection", async () => {
  const { d, c, selected } = await factoryDevice();
  const user = await c.begin(old, 101);
  await c.stage(user, old);
  await c.activate(user);
  await d.health();
  d.corruptFactoryMirror(0);
  await assert.rejects(c.request(9, selected), /DIGEST/);
  assert.equal(d.generation, 1);
  assert.deepEqual(await c.backup(await c.confirm(user)), old);
  await c.request(12, selected);
  await c.request(9, selected);
  assert.equal(d.generation, 2);
  assert.equal(d.row(0).active, true);
});
test("HEALTH checks actual active mirror bytes", async () => {
  const { d, c, selected } = await factoryDevice();
  d.corruptFactoryMirror(0);
  const { value: h } = await c.request(14);
  assert.deepEqual([h.rpHealthy, h.seedHealthy], [false, false]);
  await assert.rejects(c.request(9, selected), /DIGEST/);
  assert.equal(d.generation, 0);
});
test("rollback restores the entire factory mirror from the immutable original", async () => {
  const { d, c, bytes, selected } = await factoryDevice();
  const claim = await c.begin(old, 101);
  await c.stage(claim, old);
  await c.activate(claim);
  d.corruptFactoryMirror(0);
  await d.health({ loaded: false });
  d.power();
  const after = connect(d);
  await after.hello();
  await assert.rejects(after.backup(d.row(0)), /DIGEST/);
  await assert.rejects(after.request(12, identity(0, next)), /STALE/);
  assert.equal(d.state, "rollback");
  await after.request(12, selected);
  assert.equal(d.generation, 0);
  assert.equal(d.state, "idle");
  const restored = await readExport(
    d.row(0),
    readFrame(Uint8Array.fromHex(d.transcript.at(-1).request)).seq + 1,
    ({ offset }) => after.request(11, selected, offset),
  );
  assert.deepEqual(restored, bytes);
  const { value: h } = await after.request(14);
  assert.deepEqual([h.rpHealthy, h.seedHealthy], [true, true]);
  save("factory-repair", d);
});

test("zero-size occupied LIST row cannot authorize a replacement without backup", async () => {
  const { d, c } = await setup();
  intercept(c, 2, ({ slots }) => {
    const row = slots.find((r) => r.index === 101);
    if (row) row.size = 0;
  });
  await assert.rejects(async () => {
    const claim = await c.begin(fresh, 101, { replace: true });
    await c.stage(claim, fresh);
    await c.activate(claim);
    await d.health();
  }, /FORMAT|STATE/);
  assert.equal(d.generation, 1);
  assert.equal(d.pending, undefined);
  assert.deepEqual(await c.backup(d.row(101)), old);
});

for (const [name, type, mutation] of [
  ["string RP health", 14, (h) => (h.rpHealthy = "false")],
  ["string Seed health", 14, (h) => (h.seedHealthy = "false")],
  ["unexpected RP version", 14, (h) => (h.rpVersion = "2.0.0")],
  ["unexpected Seed version", 14, (h) => (h.seedVersion = "2.0.0")],
  ["wrong program ID", 2, (r) => (r.id = "user/example/different")],
  ["wrong program version", 2, (r) => (r.version = "1.2.0")],
  ["string active flag", 2, (r) => (r.active = "false")],
  ["two occupied active slots", 2, (r) => (r.active = true)],
]) {
  test("confirmation rejects valid CRC with " + name, async () => {
    const { d, c } = await factoryDevice();
    const claim = await c.begin(old, 101);
    await c.stage(claim, old);
    await c.activate(claim);
    await d.health();
    assert.equal((await c.confirm(claim)).digest, prior);
    let changed = false;
    intercept(c, type, (data) => {
      const target =
        type === 14
          ? data
          : data.slots.find(
              (row) =>
                row.index === (name === "two occupied active slots" ? 0 : 101),
            );
      if (target) {
        mutation(target);
        changed = true;
      }
    });
    await assert.rejects(c.confirm(claim), /STATE|FORMAT|STALE|VERSION/);
    assert.equal(changed, true);
    assert.equal(d.generation, 1);
  });
}

test("verified ACK must report the complete durable size", async () => {
  const { d, c, backup } = await setup();
  const claim = await replace(c, backup);
  intercept(c, 5, (reply) => {
    assert.equal(reply.offset, fresh.length);
    reply.offset = 0;
  });
  await assert.rejects(c.stage(claim, fresh), /STALE/);
  assert.equal(d.state, "verified");
  assert.equal(d.row(101).digest, prior);
  await assert.rejects(c.activate(claim), /STATE/);
  d.disconnect();
  const again = connect(d);
  assert.deepEqual(await again.resume(claim), {
    offset: fresh.length,
    verified: true,
  });
  await again.activate(claim);
  await d.health();
  assert.equal((await again.confirm(claim)).digest, next);
});

test("even a completely blanked inactive row cannot enable replace without backup", async () => {
  const { d, c, selected } = await factoryDevice();
  const claim = await c.begin(old, 101);
  await c.stage(claim, old);
  await c.activate(claim);
  await d.health();
  await c.request(9, selected);
  const before = d.transcript.length;
  intercept(c, 2, ({ slots }) => {
    const row = slots.find((r) => r.index === 101);
    if (row) Object.assign(row, d.row(102), { index: 101 });
  });
  await assert.rejects(c.begin(fresh, 101, { replace: true }), /STATE/);
  assert.equal(
    d.transcript
      .slice(before)
      .some((t) => readFrame(Uint8Array.fromHex(t.request)).type === 3),
    false,
  );
  assert.equal(d.row(101).digest, prior);
  assert.equal(d.generation, 2);
});

test("full-extent resume still checks VERIFY and keeps confirmation fields local", async () => {
  const d = new VirtualDevice(),
    c = connect(d);
  const claim = await c.begin(old, 101);
  await c.request(4, old.slice(0, 1024));
  await c.request(4, old.slice(1024), 1024);
  d.power();
  const resumed = connect(d);
  const saved = JSON.parse(JSON.stringify(claim));
  const { offset, verified } = await resumed.resume(saved);
  assert.equal(offset, old.length);
  assert.equal(verified, false);
  const wire = decode(
    readFrame(Uint8Array.fromHex(d.transcript.at(-1).request)).payload,
  );
  assert.deepEqual(Object.keys(wire).sort(), [
    "boardId",
    "digest",
    "generation",
    "size",
    "slot",
    "target",
    "transferId",
  ]);
  intercept(resumed, 5, (r) => r.offset++);
  await assert.rejects(resumed.stage(saved, old, offset), /STALE/);
  assert.equal(d.generation, 0);
  assert.equal(d.state, "verified");
  d.disconnect();
  const again = connect(d);
  await again.resume(saved);
  await again.activate(saved);
  await d.health();
  assert.deepEqual(await again.backup(await again.confirm(saved)), old);
});
