import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createDevicePage } from "../../apps/device/page.mjs";
import { VirtualDevice } from "../../packages/transfer/virtual.mjs";
import { Client, decode, encode } from "../../packages/transfer/cdc.mjs";
import { frame, readFrame } from "../../packages/contract/wire.mjs";
import { digest } from "../../packages/contract/index.mjs";
import { compile } from "../../sdk/index.mjs";
import { example } from "../../sdk/example.mjs";

// No browser or replacement transport. This tree only records what the actual
// local renderer creates and lets tests retain a callback after its removal.
class Element {
  children = [];
  dataset = {};
  attrs = {};
  events = new Map();
  textContent = "";
  renders = 0;
  constructor(tag) {
    this.tag = tag;
  }
  ownerDocument = { createElement: (tag) => new Element(tag) };
  setAttribute(key, value) {
    this.attrs[key] = value;
  }
  append(node) {
    this.children.push(node);
  }
  replaceChildren(...nodes) {
    this.children = nodes;
    this.renders++;
  }
  addEventListener(type, fn) {
    this.events.set(type, fn);
  }
  removeEventListener(type, fn) {
    if (this.events.get(type) === fn) this.events.delete(type);
  }
  all() {
    return [this, ...this.children.flatMap((child) => child.all())];
  }
  text() {
    return this.all()
      .map((node) => node.textContent)
      .join(" ");
  }
  button(name) {
    return this.all().find((node) => node.dataset.action === name);
  }
  click(name) {
    const fn = this.button(name)?.events.get("click");
    assert.equal(
      typeof fn,
      "function",
      name + " unavailable: " + this.text().slice(0, 300),
    );
    return fn();
  }
  choose(index) {
    const select = this.all().find((node) => node.tag === "select");
    assert.equal(select.disabled, false);
    select.value = String(index);
    select.events.get("change")();
  }
}

mkdirSync("test-results", { recursive: true });
const dir = mkdtempSync("test-results/device-page-");
const old = await launchFor(example());
const variant = example();
variant.meta.version = "1.1.0";
variant.meta.parameters[0].default = 0.6;
const fresh = await launchFor(variant);
const factoryGraph = example();
factoryGraph.meta.id = "001";
const factory = await launchFor(factoryGraph, true);
async function launchFor(graph, trusted = false) {
  const bytes = await compile(graph, { factory: trusted });
  return {
    id: graph.meta.id,
    version: graph.meta.version,
    digest: (await digest(bytes)).toHex(),
    bytes,
  };
}
function link(launch) {
  const url = new URL("https://example.invalid/device");
  if (launch) {
    url.searchParams.set("id", launch.id);
    url.searchParams.set("v", launch.version);
  }
  return url;
}
function make(device = new VirtualDevice()) {
  return { device, page: createDevicePage({ device, boardId: "testboard" }) };
}
async function mount(page, launch, url = link(launch)) {
  const root = new Element("root"),
    controller = new AbortController();
  const dispose = await page(root, url, launch, controller.signal);
  assert.match(root.text(), /シミュレーション/);
  return { root, controller, dispose };
}
const requests = (device, type) =>
  device.transcript
    .map((t) => readFrame(Uint8Array.fromHex(t.request)))
    .filter((q) => type === undefined || q.type === type);
async function install(root, slot = 101) {
  await root.click("connect");
  root.choose(slot);
  await root.click("prepare");
  await root.click("stage");
  await root.click("activate");
  assert.match(root.text(), /読み戻しを確認/);
}
async function exported(device, index, expected) {
  const client = new Client(device.open(), "testboard");
  try {
    const rows = await client.inventory();
    assert.equal(rows[index].digest, expected.digest);
    const bytes = await client.backup(rows[index]);
    assert.deepEqual(bytes, expected.bytes);
    return bytes.toHex();
  } finally {
    device.disconnect();
  }
}
function save(device, name, extra = {}) {
  writeFileSync(
    dir + "/" + name + ".json",
    JSON.stringify({
      generation: device.generation,
      state: device.state,
      inventory: Array.from({ length: 128 }, (_, i) => device.row(i)),
      transcript: device.transcript,
      ...extra,
    }),
  );
}

test("Page empty mount, explicit opt-in and operation end with no stale reconnect", async () => {
  const { page, device } = make();
  const { root, dispose } = await mount(page);
  assert.match(root.text(), /作品の指定なし/);
  assert.equal(device.transcript.length, 0);
  const connect = root.button("connect").events.get("click");
  const first = connect();
  assert.equal(connect(), undefined);
  await first;
  assert.match(root.text(), /登録された作品はありません/);
  assert.equal(root.all().filter((n) => n.tag === "option").length, 128);
  assert.equal(root.button("prepare"), undefined);
  const end = root.button("end").events.get("click");
  await end();
  assert.match(root.text(), /接続を終了/);
  assert.equal(connect(), undefined);
  assert.equal(end(), undefined);
  const count = device.transcript.length;
  await dispose();
  assert.equal(device.transcript.length, count);
  device.open();
  device.disconnect();
});

test("Page snapshots Lantern before asynchronous verification and sends its exact bytes", async () => {
  const { page, device } = make();
  const incoming = structuredClone(old);
  const pending = mount(page, incoming);
  incoming.bytes.fill(0);
  incoming.digest = "changed";
  const { root, dispose } = await pending;
  assert.equal(old.bytes.length, 1372);
  assert.equal(
    old.digest,
    "8e96e42332614f381f2edd9028767291d4f0201f3e394283414be3a129092093",
  );
  await install(root);
  const data = requests(device, 4);
  assert.deepEqual(
    data.map((q) => [q.offset, q.payload.length]),
    [
      [0, 1024],
      [1024, 348],
    ],
  );
  assert.deepEqual(
    new Uint8Array(data.flatMap((q) => [...q.payload])),
    old.bytes,
  );
  await dispose();
  device.power();
  save(device, "lantern", { exportHex: await exported(device, 101, old) });
});

test("Page rejects incomplete, duplicate, drifted or corrupted Launch before any transfer", async () => {
  const { page, device } = make();
  const duplicate = link(old);
  duplicate.searchParams.append("v", old.version);
  const partial = link(old);
  partial.searchParams.delete("v");
  const corrupt = structuredClone(old);
  corrupt.bytes[20] ^= 1;
  corrupt.digest = (await digest(corrupt.bytes)).toHex();
  for (const [launch, url, code] of [
    [old, duplicate, "LAUNCH"],
    [old, partial, "LAUNCH"],
    [undefined, link(old), "LAUNCH"],
    [old, link(fresh), "LAUNCH"],
    [{ ...old, digest: fresh.digest }, link(old), "DIGEST"],
    [{ ...old, version: fresh.version }, link(fresh), "LAUNCH"],
    [corrupt, link(old), "DIGEST"],
  ]) {
    const { root, dispose } = await mount(page, launch, url);
    assert.match(root.text(), new RegExp(code));
    assert.equal(root.button("prepare"), undefined);
    assert.equal(root.button("connect"), undefined);
    await dispose();
  }
  assert.equal(device.transcript.length, 0);
});

test("Page backup, reviewed replacement and backup restore are separate from activation", async () => {
  const { page, device } = make();
  const first = await mount(page, old);
  await install(first.root);
  await first.dispose();
  const { root, dispose } = await mount(page, fresh);
  await root.click("connect");
  root.choose(101);
  assert.match(root.text(), /1\.0\.0/);
  assert.equal(root.button("prepare"), undefined);
  await root.click("backup");
  await root.click("prepare");
  const stale = root.button("stage").events.get("click");
  assert.match(root.text(), /置換/);
  await root.click("back");
  assert.equal(stale(), undefined);
  assert.equal(requests(device, 3).length, 1);
  await root.click("prepare");
  await root.click("stage");
  assert.equal(device.row(101).digest, old.digest);
  await root.click("activate");
  assert.equal(device.row(101).digest, fresh.digest);
  const restore = "restore-" + old.digest;
  assert.equal(root.button(restore), undefined);
  await root.click("backup");
  await root.click(restore);
  await root.click("stage");
  assert.equal(device.row(101).digest, fresh.digest);
  await root.click("activate");
  assert.equal(device.generation, 3);
  assert.equal(device.row(101).digest, old.digest);
  await root.click("end");
  save(device, "replacement", {
    old: old.digest,
    fresh: fresh.digest,
    exportHex: await exported(device, 101, old),
  });
  await dispose();
});

test("Page rejects a reviewed destination after a power cycle", async () => {
  const { page, device } = make();
  const { root, dispose } = await mount(page, old);
  await root.click("connect");
  root.choose(101);
  await root.click("prepare");
  device.power();
  await root.click("stage");
  assert.match(root.text(), /DISCONNECT/);
  assert.equal(requests(device, 3).length, 0);
  await root.click("connect");
  assert.equal(root.button("stage"), undefined);
  await dispose();
});

test("Page cancellation is explicit, discards only the spare and never activates", async () => {
  const { page, device } = make();
  const { root, dispose } = await mount(page, old);
  await root.click("connect");
  root.choose(100);
  await root.click("prepare");
  await root.click("stage");
  const retired = root.button("activate").events.get("click");
  await root.click("cancel");
  assert.equal(retired(), undefined);
  assert.equal(device.state, "idle");
  assert.equal(requests(device, 7).length, 1);
  assert.equal(requests(device, 6).length, 0);
  assert.equal(device.row(100).size, 0);
  await dispose();
});

test("Page distinguishes explicit stop during staging from disposal", async () => {
  const { page, device } = make();
  const { root, dispose } = await mount(page, old);
  await root.click("connect");
  await root.click("prepare");
  const started = root.click("stage");
  root.click("stop");
  await started;
  assert.equal(device.state, "idle");
  assert.equal(requests(device, 3).length, 0);
  assert.equal(requests(device, 7).length, 0);
  assert.equal(requests(device, 4).length, 0);
  assert.equal(requests(device, 6).length, 0);
  await dispose();
});

test("Page validated factory mirror restore never enables factory BEGIN", async () => {
  const { device, page } = make();
  await device.seedFactory(0, factory.bytes);
  const { root, dispose } = await mount(page, factory);
  await root.click("connect");
  assert.equal(root.button("prepare"), undefined);
  root.choose(0);
  assert.equal(root.button("removeReview"), undefined);
  device.corruptFactoryMirror(0);
  await root.click("factory");
  assert.match(root.text(), /復旧を確認/);
  const copies = device.transcript
    .filter((t) => readFrame(Uint8Array.fromHex(t.request)).type === 11)
    .map((t) => readFrame(Uint8Array.fromHex(t.reply)));
  assert.deepEqual(
    new Uint8Array(copies.flatMap((r) => [...r.payload])),
    factory.bytes,
  );
  assert.equal(requests(device, 3).length, 0);
  assert.equal(device.generation, 0);
  save(device, "factory-mirror");
  await dispose();
});

test("Page reports storage, model and board errors, releasing only acquired connections", async () => {
  for (const [options, code] of [
    [{ capacity: 1 }, "STORAGE"],
    [{ boardId: "another" }, "BOARD"],
    [{ model: "another" }, "BOARD"],
    [{ capabilities: 0 }, "CAPABILITY"],
  ]) {
    const { page, device } = make(new VirtualDevice(options));
    const { root, dispose } = await mount(page, old);
    await root.click("connect");
    if (root.button("prepare")) {
      await root.click("prepare");
      await root.click("stage");
    }
    assert.match(root.text(), new RegExp(code));
    assert.equal(requests(device, 3).length, 0);
    assert.equal(device.generation, 0);
    await dispose();
    device.open();
    device.disconnect();
  }
  const { page, device } = make();
  const held = new Client(device.open(), "testboard");
  const { root, dispose } = await mount(page);
  await root.click("connect");
  assert.match(root.text(), /BUSY/);
  await dispose();
  assert.equal((await held.hello()).boardId, "testboard");
  device.disconnect();
});

test("Page first trial failure restores empty state once and permits a new explicit install", async () => {
  class FirstFault extends VirtualDevice {
    fail = true;
    async health() {
      const loaded = !this.fail;
      this.fail = false;
      return super.health({ loaded });
    }
  }
  const { page, device } = make(new FirstFault());
  const { root, dispose } = await mount(page, old);
  await root.click("connect");
  await root.click("prepare");
  await root.click("stage");
  await root.click("activate");
  assert.equal(device.state, "rollback");
  assert.match(root.text(), /ROLLBACK/);
  await root.click("recover");
  assert.equal(device.generation, 0);
  assert.equal(device.state, "idle");
  assert.equal(root.button("recover"), undefined);
  await root.click("end");
  await install(root, 100);
  assert.equal(device.generation, 1);
  save(device, "empty-recovery");
  await dispose();
});

test("Page abort during verified stage disconnects without CANCEL, then explicitly resumes", async () => {
  const { page, device } = make();
  const first = await mount(page, old);
  await first.root.click("connect");
  await first.root.click("prepare");
  await first.root.click("stage");
  const oldActivate = first.root.button("activate").events.get("click");
  first.controller.abort();
  assert.equal(oldActivate(), undefined);
  await first.dispose();
  assert.equal(device.state, "verifiedPaused");
  assert.equal(requests(device, 7).length, 0);
  const again = await mount(page);
  assert.equal(requests(device, 8).length, 0);
  await again.root.click("connect");
  assert.equal(again.root.button("activate"), undefined);
  await again.root.click("resume");
  assert.equal(requests(device, 4).length, 2);
  await again.root.click("activate");
  assert.equal(device.row(100).digest, old.digest);
  await again.dispose();
});

test("Page torn extent resumes at the last acknowledged boundary", async () => {
  const { page, device } = make();
  device.tearNextExtent = true;
  const { root, dispose } = await mount(page, old);
  await root.click("connect");
  await root.click("prepare");
  await root.click("stage");
  assert.match(root.text(), /DISCONNECT/);
  assert.equal(device.pending.nextOffset, 0);
  await root.click("connect");
  await root.click("resume");
  await root.click("activate");
  assert.equal(device.row(100).digest, old.digest);
  await dispose();
});

test("Page disposal waits for a late acquisition, closes once and blocks overlapping mounts", async () => {
  const started = Promise.withResolvers(),
    gate = Promise.withResolvers();
  class SlowOpen extends VirtualDevice {
    closes = 0;
    async open() {
      const exchange = super.open();
      started.resolve();
      await gate.promise;
      return exchange;
    }
    disconnect() {
      this.closes++;
      super.disconnect();
    }
  }
  const { page, device } = make(new SlowOpen());
  const { root, controller, dispose } = await mount(page, old);
  const click = root.button("connect").events.get("click");
  const pending = click();
  await started.promise;
  const before = root.renders;
  controller.abort();
  const closing = dispose();
  assert.equal(closing, dispose());
  let released = false;
  closing.then(() => (released = true));
  await assert.rejects(mount(page), /BUSY/);
  assert.equal(click(), undefined);
  assert.equal(released, false);
  assert.equal(device.closes, 0);
  gate.resolve();
  await Promise.all([pending, closing]);
  assert.equal(device.closes, 1);
  assert.equal(root.renders, before);
  assert.equal(device.transcript.length, 0);
  const again = await mount(page);
  await again.dispose();
});

test("Page disposal cannot use timeout or another navigation as release proof", async () => {
  const started = Promise.withResolvers(),
    gate = Promise.withResolvers();
  class SlowClose extends VirtualDevice {
    attempts = 0;
    async disconnect() {
      this.attempts++;
      started.resolve();
      await gate.promise;
      super.disconnect();
    }
  }
  const { page, device } = make(new SlowClose());
  const { root, dispose, controller } = await mount(page);
  await root.click("connect");
  const end = root.click("end");
  await started.promise;
  controller.abort();
  const release = dispose();
  const result = await Promise.race([
    release.then(() => "released"),
    new Promise((resolve) => setImmediate(() => resolve("still pending"))),
  ]);
  assert.equal(result, "still pending");
  await assert.rejects(mount(page), /BUSY/);
  gate.resolve();
  await Promise.all([release, end]);
  assert.equal(device.attempts, 1);
  const another = await mount(page);
  await another.dispose();
});

for (const failure of ["throw", "reject"]) {
  test(
    "Page blocks reuse after close " +
      failure +
      " without another disposal attempt",
    async () => {
      class BrokenClose extends VirtualDevice {
        attempts = 0;
        disconnect() {
          this.attempts++;
          if (failure === "throw") throw Error("UNCERTAIN");
          return Promise.reject(Error("UNCERTAIN"));
        }
      }
      const { page, device } = make(new BrokenClose());
      const { root, dispose } = await mount(page);
      await root.click("connect");
      const end = root.button("end").events.get("click");
      await end();
      assert.match(root.text(), /RELEASE/);
      assert.equal(end(), undefined);
      const original = dispose();
      await assert.rejects(original, /UNCERTAIN/);
      assert.equal(dispose(), original);
      await assert.rejects(mount(page), /BUSY/);
      assert.equal(device.attempts, 1);
    },
  );
}

test("Page revocation after first DATA stops further writes, then remount resumes at 1024", async () => {
  const arrived = Promise.withResolvers(),
    gate = Promise.withResolvers();
  class DelayAck extends VirtualDevice {
    open() {
      const send = super.open();
      return async (bytes) => {
        const reply = await send(bytes);
        if (readFrame(bytes).type === 4 && readFrame(reply).offset === 1024) {
          arrived.resolve();
          await gate.promise;
        }
        return reply;
      };
    }
  }
  const { page, device } = make(new DelayAck());
  const a = await mount(page, old);
  await a.root.click("connect");
  await a.root.click("prepare");
  const staging = a.root.click("stage");
  await arrived.promise;
  const staleStop = a.root.button("stop").events.get("click");
  a.controller.abort();
  const renders = a.root.renders;
  const closing = a.dispose();
  assert.equal(staleStop(), undefined);
  gate.resolve();
  await Promise.all([closing, staging]);
  assert.equal(a.root.renders, renders);
  assert.equal(device.pending.state, "paused");
  assert.equal(device.pending.nextOffset, 1024);
  assert.equal(requests(device, 4).length, 1);
  assert.equal(requests(device, 7).length, 0);
  assert.equal(requests(device, 5).length, 0);
  const b = await mount(page, old);
  await b.root.click("connect");
  await b.root.click("resume");
  assert.deepEqual(
    requests(device, 4).map((q) => q.offset),
    [0, 1024],
  );
  await b.root.click("activate");
  await b.dispose();
  save(device, "resume-at-1024", {
    exportHex: await exported(device, 100, old),
  });
});

test("Page pending transaction from another operator remains untouched", async () => {
  const { page, device } = make();
  const c = new Client(device.open(), "testboard");
  const claim = await c.begin(old.bytes, 101);
  await c.stage(claim, old.bytes);
  device.disconnect();
  const { root, dispose } = await mount(page, fresh);
  await root.click("connect");
  assert.match(root.text(), /STALE/);
  for (const name of ["resume", "cancel", "activate", "stage"])
    assert.equal(root.button(name), undefined);
  assert.equal(device.pending.transferId, claim.transferId);
  await dispose();
  assert.equal(device.pending.state, "verifiedPaused");
});

test("Page trial failure preserves previous generation, exact backup and explicit recovery", async () => {
  class Fault extends VirtualDevice {
    async health() {
      return super.health({ validSlice: this.generation === 0 });
    }
  }
  const { page, device } = make(new Fault());
  const first = await mount(page, old);
  await install(first.root);
  await first.dispose();
  const { root, dispose } = await mount(page, fresh);
  await root.click("connect");
  root.choose(101);
  await root.click("backup");
  await root.click("prepare");
  await root.click("stage");
  await root.click("activate");
  assert.equal(device.generation, 1);
  assert.equal(device.state, "rollback");
  assert.match(root.text(), /ROLLBACK/);
  await root.click("recover");
  assert.equal(device.row(101).digest, old.digest);
  await dispose();
  save(device, "rollback", { exportHex: await exported(device, 101, old) });
});

test("Page selection, explicit backup and removal preserve the remaining active version", async () => {
  const { page, device } = make();
  const first = await mount(page, old);
  await install(first.root, 100);
  await first.dispose();
  const { root, dispose } = await mount(page, fresh);
  await install(root, 101);
  root.choose(100);
  await root.click("select");
  assert.equal(device.row(100).active, true);
  assert.equal(root.button("removeReview"), undefined);
  root.choose(101);
  assert.equal(root.button("removeReview"), undefined);
  await root.click("backup");
  await root.click("removeReview");
  await root.click("remove");
  assert.equal(device.row(101).size, 0);
  assert.equal(device.row(100).active, true);
  await dispose();
});

test("Page late mount and stale event callbacks cannot touch the next root", async () => {
  const { page, device } = make();
  const root = new Element("root"),
    controller = new AbortController();
  const pending = page(root, link(old), old, controller.signal);
  controller.abort();
  const cleanup = await pending;
  assert.equal(root.renders, 0);
  await cleanup();
  const other = await mount(page, old);
  assert.equal(device.transcript.length, 0);
  const stale = other.root.button("connect").events.get("click");
  await other.dispose();
  const newest = await mount(page, fresh);
  assert.equal(stale(), undefined);
  assert.match(newest.root.text(), /1\.1\.0/);
  assert.equal(device.transcript.length, 0);
  await newest.dispose();
});

test("Page requested cancellation settles the in-flight transfer then discards the verified candidate", async () => {
  const gate = Promise.withResolvers(),
    started = Promise.withResolvers();
  class SlowData extends VirtualDevice {
    open() {
      const send = super.open();
      return async (bytes) => {
        const result = await send(bytes);
        if (readFrame(bytes).type === 4) {
          started.resolve();
          await gate.promise;
        }
        return result;
      };
    }
  }
  const { page, device } = make(new SlowData());
  const { root, dispose } = await mount(page, old);
  await root.click("connect");
  await root.click("prepare");
  const pending = root.click("stage");
  await started.promise;
  root.click("stop");
  gate.resolve();
  await pending;
  assert.equal(device.state, "idle");
  assert.equal(device.generation, 0);
  assert.equal(requests(device, 7).length, 1);
  assert.equal(requests(device, 6).length, 0);
  assert.equal(root.button("activate"), undefined);
  await dispose();
});

test("Page mount error leaves no acquisition or stale mount lock", async () => {
  const { page, device } = make();
  const root = new Element("root");
  root.replaceChildren = () => {
    throw Error("RENDER");
  };
  await assert.rejects(
    page(root, link(), undefined, new AbortController().signal),
    /RENDER/,
  );
  const other = await mount(page);
  await other.dispose();
  assert.equal(device.transcript.length, 0);
});

test("Page does not repeat activation after navigation during a trial", async () => {
  const gate = Promise.withResolvers(),
    started = Promise.withResolvers();
  class SlowActivate extends VirtualDevice {
    open() {
      const send = super.open();
      return async (bytes) => {
        const result = await send(bytes);
        if (readFrame(bytes).type === 6) {
          started.resolve();
          await gate.promise;
        }
        return result;
      };
    }
  }
  const { page, device } = make(new SlowActivate());
  const a = await mount(page, old);
  await a.root.click("connect");
  await a.root.click("prepare");
  await a.root.click("stage");
  const pending = a.root.click("activate");
  await started.promise;
  a.controller.abort();
  const cleanup = a.dispose();
  gate.resolve();
  await Promise.all([cleanup, pending]);
  assert.equal(device.state, "trial");
  await device.health();
  const b = await mount(page);
  await b.root.click("connect");
  assert.match(b.root.text(), /読み戻しを確認/);
  assert.equal(requests(device, 6).length, 1);
  assert.equal(requests(device, 7).length, 0);
  await b.dispose();
});

test("Page ending an operation preserves verification, stale controls cannot affect a reconnected mount", async () => {
  const { page, device } = make();
  const { root, dispose } = await mount(page, old);
  await root.click("connect");
  await root.click("prepare");
  await root.click("stage");
  const stale = root.button("activate").events.get("click");
  await root.click("end");
  assert.equal(device.state, "verifiedPaused");
  assert.equal(requests(device, 7).length, 0);
  assert.equal(root.button("activate"), undefined);
  await root.click("connect");
  assert.equal(stale(), undefined);
  assert.equal(requests(device, 6).length, 0);
  assert.equal(requests(device, 8).length, 0);
  await root.click("cancel");
  assert.equal(device.state, "idle");
  assert.equal(device.generation, 0);
  assert.equal(requests(device, 7).length, 1);
  await dispose();
});

test("Page failed asynchronous acquisition cannot detach a different owner or publish after abort", async () => {
  const gate = Promise.withResolvers(),
    started = Promise.withResolvers();
  class LateFailure extends VirtualDevice {
    opens = 0;
    closes = 0;
    open() {
      if (++this.opens === 1) {
        started.resolve();
        return gate.promise;
      }
      return super.open();
    }
    disconnect() {
      this.closes++;
      super.disconnect();
    }
  }
  const { page, device } = make(new LateFailure());
  const a = await mount(page);
  const attempt = a.root.click("connect");
  await started.promise;
  const held = new Client(device.open(), "testboard");
  a.controller.abort();
  const renders = a.root.renders;
  const disposed = a.dispose();
  gate.reject(Error("BUSY"));
  await Promise.all([attempt, disposed]);
  assert.equal(a.root.renders, renders);
  assert.equal(device.closes, 0);
  assert.equal((await held.hello()).boardId, "testboard");
  device.disconnect();
});

// Advance the Client's real retry loop only once each lost request reached
// the virtual journal. A stranded operation must fail an assertion, not hang.
const turn = () => new Promise((resolve) => setImmediate(resolve));
async function settled(operation) {
  assert.equal(
    await Promise.race([
      operation.then(() => "done"),
      turn().then(() => "pending"),
    ]),
    "done",
  );
}
async function prepare(page) {
  const a = await mount(page, old);
  await a.root.click("connect");
  a.root.choose(101);
  await a.root.click("prepare");
  return a;
}

for (const [type, count, abort] of [
  [4, 1, false],
  [4, 4, false],
  [4, 1, true],
  [3, 4, false],
]) {
  test(`Page lost ${type === 4 ? "DATA" : "BEGIN"} x${count} ${abort ? "abort" : "retry"} settles, releases once and remounts`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const losses = Array.from({ length: count }, () => Promise.withResolvers());
    let n = 0;
    class Lost extends VirtualDevice {
      closes = 0;
      open() {
        return super.open({
          drop: (q) => {
            if (q.type !== type || n === count) return false;
            losses[n++].resolve();
            return true;
          },
        });
      }
      disconnect() {
        this.closes++;
        super.disconnect();
      }
    }
    const { page, device } = make(new Lost());
    const a = await prepare(page);
    const stage = a.root.click("stage");
    let cleanup;
    for (const [index, loss] of losses.entries()) {
      await loss.promise;
      if (abort) {
        a.controller.abort();
        cleanup = a.dispose();
        await assert.rejects(mount(page), /BUSY/);
      }
      t.mock.timers.tick(999);
      await turn();
      assert.equal(requests(device, type).length, index + 1);
      t.mock.timers.tick(1);
    }
    if (count === 1 && !abort) {
      await stage;
      assert.ok(a.root.button("activate"));
      await settled(a.root.click("end"));
    } else {
      await settled(stage);
      if (!abort) assert.match(a.root.text(), /TIMEOUT/);
    }
    await settled(cleanup ?? a.dispose());
    assert.equal(device.closes, 1);
    const attempts = device.transcript.filter(
      (x) => readFrame(Uint8Array.fromHex(x.request)).type === type,
    );
    assert.equal(attempts.length, count === 1 && !abort ? 3 : count);
    assert.equal(
      new Set(attempts.filter((x) => x.lost).map((x) => x.request)).size,
      1,
    );
    if (count === 1 && !abort)
      assert.equal(attempts[0].request, attempts[1].request);
    assert.equal(
      device.pending.nextOffset,
      type === 3 ? 0 : count === 4 || abort ? 1024 : old.bytes.length,
    );
    assert.equal(requests(device, 7).length, 0);
    assert.equal(requests(device, 6).length, 0);
    const b = await mount(page, old);
    await b.root.click("connect");
    await b.root.click("resume");
    await b.root.click("activate");
    await b.dispose();
    assert.equal(device.generation, 1);
    assert.equal(device.closes, 2);
    save(device, `loss-${type}-${count}-${abort}`, {
      exportHex: await exported(device, 101, old),
    });
  });
}

test("Page expires delayed replies before retry and ignores their late success or rejection", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const delayed = [Promise.withResolvers(), Promise.withResolvers()];
  const arrived = [Promise.withResolvers(), Promise.withResolvers()];
  let n = 0;
  class Late extends VirtualDevice {
    open() {
      const send = super.open();
      return async (bytes) => {
        const reply = await send(bytes);
        if (readFrame(bytes).type === 4 && n < 2) {
          const index = n++;
          arrived[index].resolve();
          await delayed[index].promise;
        }
        return reply;
      };
    }
  }
  const { page, device } = make(new Late());
  const a = await prepare(page);
  const staging = a.root.click("stage");
  for (const item of arrived) {
    await item.promise;
    t.mock.timers.tick(1000);
  }
  await staging;
  assert.ok(a.root.button("activate"));
  await settled(a.dispose());
  const b = await mount(page, old);
  await b.root.click("connect");
  const renders = b.root.renders;
  const frames = device.transcript.length;
  delayed[1].resolve();
  delayed[0].reject(Error("LATE"));
  await turn();
  assert.equal(b.root.renders, renders);
  assert.equal(device.transcript.length, frames);
  await b.root.click("resume");
  await b.root.click("activate");
  await b.dispose();
  assert.equal(device.row(101).digest, old.digest);
});

class LostBegin extends VirtualDevice {
  once = true;
  mutate;
  open() {
    const send = super.open();
    return async (bytes) => {
      const reply = await send(bytes);
      const q = readFrame(bytes);
      if (this.once && q.type === 3) {
        this.once = false;
        assert.equal(readFrame(reply).type, 15);
        this.disconnect();
        throw Error("DISCONNECT");
      }
      if (this.mutate && q.type === 1) {
        const result = readFrame(reply);
        const board = decode(result.payload);
        this.mutate(board);
        return frame({ ...result, payload: encode(board) });
      }
      return reply;
    };
  }
}
for (const action of ["resume", "cancel"]) {
  test(
    "Page lost BEGIN disconnect keeps exact private identity for explicit " +
      action,
    async () => {
      const { page, device } = make(new LostBegin());
      const a = await prepare(page);
      await a.root.click("stage");
      assert.match(a.root.text(), /DISCONNECT/);
      await a.dispose();
      const original = device.pending;
      assert.equal(original.state, "paused");
      assert.equal(original.nextOffset, 0);
      assert.equal(
        original.transferId,
        decode(requests(device, 3)[0].payload).transferId,
      );
      const b = await mount(page, old);
      await b.root.click("connect");
      assert.equal(requests(device, 8).length, 0);
      assert.equal(requests(device, 7).length, 0);
      await b.root.click(action);
      if (action === "resume") {
        const sent = decode(requests(device, 8)[0].payload);
        for (const key of Object.keys(sent))
          assert.equal(sent[key], original[key]);
        await b.root.click("activate");
        assert.equal(device.row(101).digest, old.digest);
      } else {
        assert.equal(
          decode(requests(device, 7)[0].payload).transferId,
          original.transferId,
        );
        assert.equal(requests(device, 4).length, 0);
        assert.equal(device.state, "idle");
      }
      assert.equal(requests(device, 3).length, 1);
      assert.equal(device.pending, undefined);
      await b.dispose();
      save(device, "begin-disconnect-" + action);
    },
  );
}

test("Page recovery refuses another owner, artifact or drifted claim without losing the original", async () => {
  const { page, device } = make(new LostBegin());
  const a = await prepare(page);
  await a.root.click("stage");
  await a.dispose();
  const original = device.pending;
  const sameVersion = example();
  sameVersion.meta.parameters[0].default = 0.6;
  const different = await launchFor(sameVersion);
  assert.notEqual(different.digest, old.digest);
  async function denied(owner, launch, mutate) {
    device.mutate = mutate;
    const b = await mount(owner, launch);
    await b.root.click("connect");
    assert.match(b.root.text(), /STALE/);
    for (const key of ["resume", "cancel", "activate", "stage"])
      assert.equal(b.root.button(key), undefined);
    await b.dispose();
    assert.deepEqual(device.pending, original);
  }
  await denied(make(device).page, old);
  await denied(page, fresh);
  await denied(page, different);
  for (const [key, value] of Object.entries({
    nextOffset: 1024,
    state: "staging",
    transferId: "foreign",
    slot: 100,
    boardId: "other",
    target: "pair",
    size: 1371,
    digest: fresh.digest,
    generation: 1,
  }))
    await denied(page, old, (b) => {
      b.pending[key] = value;
    });
  await denied(page, old, (b) => {
    b.rpVersion = "2.0.0";
  });
  await denied(page, old, (b) => {
    b.generation++;
  });
  device.mutate = undefined;
  const exact = await mount(page);
  await exact.root.click("connect");
  assert.ok(exact.root.button("resume"));
  assert.equal(requests(device, 8).length, 0);
  assert.equal(requests(device, 7).length, 0);
  device.mutate = (b) => {
    b.pending.transferId = "foreign";
  };
  await exact.root.click("cancel");
  assert.match(exact.root.text(), /STALE/);
  assert.equal(requests(device, 7).length, 0);
  await exact.dispose();
});

for (const which of [1, 2]) {
  test(
    "Page stop during staging LIST " + which + " prevents BEGIN and CANCEL",
    async () => {
      const gate = Promise.withResolvers(),
        arrived = Promise.withResolvers();
      let count = 0;
      class DelayList extends VirtualDevice {
        open() {
          const send = super.open();
          return async (bytes) => {
            const reply = await send(bytes);
            const q = readFrame(bytes);
            if (q.type === 2 && !q.offset && ++count === 1 + which) {
              arrived.resolve();
              await gate.promise;
            }
            return reply;
          };
        }
      }
      const { page, device } = make(new DelayList());
      const a = await prepare(page);
      const staging = a.root.click("stage");
      await arrived.promise;
      a.root.click("stop");
      gate.resolve();
      await staging;
      assert.deepEqual(
        requests(device)
          .filter((q) => q.type > 2)
          .map((q) => q.type),
        [],
      );
      assert.match(a.root.text(), /開始せず/);
      assert.equal(device.state, "idle");
      assert.equal(device.pending, undefined);
      await a.dispose();
      save(device, "stop-list-" + which);
      const b = await mount(page, old);
      await install(b.root);
      await b.dispose();
    },
  );
}

test("Page synchronous BEGIN send failure before delivery closes and allows a clean new review", async () => {
  class Unsent extends VirtualDevice {
    fail = true;
    open() {
      const send = super.open();
      return (bytes) => {
        if (this.fail && readFrame(bytes).type === 3) {
          this.fail = false;
          throw Error("DISCONNECT");
        }
        return send(bytes);
      };
    }
  }
  const { page, device } = make(new Unsent());
  const a = await prepare(page);
  await a.root.click("stage");
  assert.match(a.root.text(), /DISCONNECT/);
  assert.equal(requests(device, 3).length, 0);
  assert.equal(device.pending, undefined);
  await install(a.root);
  assert.equal(requests(device, 3).length, 1);
  assert.equal(requests(device, 8).length, 0);
  await a.dispose();
});

test("Page lost DATA deadline never proves a slow disconnect complete", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lost = Promise.withResolvers(),
    closing = Promise.withResolvers(),
    gate = Promise.withResolvers();
  class DelayClose extends VirtualDevice {
    closes = 0;
    open() {
      return super.open({
        drop: (q) => {
          if (q.type !== 4) return false;
          lost.resolve();
          return true;
        },
      });
    }
    async disconnect() {
      this.closes++;
      closing.resolve();
      await gate.promise;
      super.disconnect();
    }
  }
  const { page, device } = make(new DelayClose());
  const a = await prepare(page);
  const stage = a.root.click("stage");
  await lost.promise;
  a.controller.abort();
  const done = a.dispose();
  t.mock.timers.tick(1000);
  await closing.promise;
  t.mock.timers.tick(60000);
  await turn();
  assert.equal(a.dispose(), done);
  await assert.rejects(mount(page), /BUSY/);
  assert.equal(device.closes, 1);
  assert.equal(requests(device, 4).length, 1);
  gate.resolve();
  await Promise.all([done, stage]);
  const b = await mount(page);
  await b.dispose();
  assert.equal(device.closes, 1);
});

test("Page rejects a mismatched DATA reply sequence even with a valid CRC", async () => {
  class WrongSeq extends VirtualDevice {
    open() {
      const send = super.open();
      return async (bytes) => {
        const reply = await send(bytes);
        const q = readFrame(bytes);
        return q.type === 4
          ? frame({ ...readFrame(reply), seq: q.seq - 1 })
          : reply;
      };
    }
  }
  const { page, device } = make(new WrongSeq());
  const a = await prepare(page);
  await a.root.click("stage");
  assert.match(a.root.text(), /STALE/);
  assert.equal(requests(device, 4).length, 1);
  assert.equal(requests(device, 5).length, 0);
  assert.equal(device.pending.nextOffset, 1024);
  await a.root.click("connect");
  await a.root.click("cancel");
  await a.dispose();
  assert.equal(device.state, "idle");
});

test("Page stop after accepted BEGIN with a lost ACK retries only that BEGIN then cancels", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lost = Promise.withResolvers();
  let dropped = false;
  class LateBegin extends VirtualDevice {
    open() {
      return super.open({
        drop: (q) => {
          if (q.type !== 3 || dropped) return false;
          dropped = true;
          lost.resolve();
          return true;
        },
      });
    }
  }
  const { page, device } = make(new LateBegin());
  const a = await prepare(page);
  const stage = a.root.click("stage");
  await lost.promise;
  a.root.click("stop");
  t.mock.timers.tick(1000);
  await stage;
  const begin = requests(device, 3);
  assert.equal(begin.length, 2);
  assert.deepEqual(begin[0], begin[1]);
  assert.equal(requests(device, 7).length, 1);
  assert.equal(requests(device, 4).length, 0);
  assert.equal(requests(device, 6).length, 0);
  assert.equal(device.state, "idle");
  await a.dispose();
  save(device, "stop-after-begin");
});
