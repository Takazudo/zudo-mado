import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Ajv from "ajv";
import {
  operators,
  digest,
  pack,
  unpack,
  validate,
} from "../../packages/contract/index.mjs";
import graph from "../../contracts/example.json" with { type: "json" };
import schema from "../../contracts/graph.schema.json" with { type: "json" };
import vectors from "../../contracts/vectors.json" with { type: "json" };
test("schema and independent vectors", async () => {
  assert(new Ajv().validate(schema, graph));
  for (const { hex, length, fill, expect } of vectors) {
    const bytes = hex
      ? Uint8Array.fromHex(hex)
      : new Uint8Array(length).fill(fill);
    if (expect === "OK") {
      assert.deepEqual(await unpack(bytes), graph);
      assert.deepEqual(await pack(graph), bytes);
      await assert.rejects(unpack(bytes, "2.0.0"), /VERSION/);
      await assert.rejects(unpack(bytes, "1.0.0", 1), /CAPABILITY/);
      bytes[16] ^= 1;
      await assert.rejects(unpack(bytes), /DIGEST/);
    } else await assert.rejects(unpack(bytes), new RegExp(expect));
  }
});
test("invalid ports, executable fields, indirect cycles and explicit state", async () => {
  const p = structuredClone(graph);
  p.nodes[2].inputs[1].port = 1;
  assert.throws(() => validate(p), /PORT/);
  p.nodes[2].inputs[1].port = 0;
  p.meta.script = "invalid";
  await assert.rejects(pack(p), /FORMAT/);
  delete p.meta.script;
  p.nodes[2].inputs[0].node = 3;
  p.nodes[3].inputs[0] = { node: 2, port: 0 };
  assert.throws(() => validate(p), /CYCLE/);
  Object.assign(p.nodes[2], { op: "delay", value: 16 });
  assert.equal(validate(p).memory, 64);
});
test("coverage plan covers 001–100 with defined opcodes", () => {
  const rows = readFileSync("contracts/catalog.tsv", "utf8").trim().split("\n");
  assert.equal(rows.length, 100);
  rows.forEach((row, i) => {
    const [name, ops] = row.split("\t");
    assert.equal(name.slice(0, 3), String(i + 1).padStart(3, "0"));
    for (const op of ops.split(" "))
      assert(operators.some((t) => t.name === op));
  });
});
test("engine versions and capability masks are canonical before any coercion", async () => {
  const bytes = await pack(graph);
  for (const version of [
    "1",
    "1.0",
    "1.0.0.0",
    "01.0.0",
    "1.00.0",
    "1.0.01",
    "1.0.-0",
    "+1.0.0",
    "1..0",
    "1.0.1e2",
    "1.0.0x0",
    "1.0.0\n",
    "1.0. 1",
    "1.0.10000",
    "1.10000.0",
    null,
    {},
    1,
  ]) {
    assert.throws(() => validate(graph, version), /VERSION/);
    await assert.rejects(unpack(bytes, version), /VERSION/);
  }
  for (const mask of [
    -1,
    34.5,
    256,
    511,
    2 ** 32 + 34,
    Infinity,
    NaN,
    true,
    null,
    "255",
  ]) {
    assert.throws(() => validate(graph, "1.0.0", mask), /CAPABILITY/);
    await assert.rejects(unpack(bytes, "1.0.0", mask), /CAPABILITY/);
  }
  assert.deepEqual(await unpack(bytes, "1.9999.9999", 34), graph);
});
test("validation and packing enforce the same closed record and display value", async () => {
  const extra = { ...graph, script: "forbidden" };
  const nonzero = structuredClone(graph);
  nonzero.nodes.at(-1).value = 1;
  for (const [source, why] of [
    [extra, /FORMAT/],
    [nonzero, /PARAM/],
  ]) {
    assert.throws(() => validate(source), why);
    await assert.rejects(pack(source), why);
  }
  const bytes = await pack(graph);
  new DataView(bytes.buffer).setFloat32(bytes.length - 46, 1, true);
  bytes.set(await digest(bytes.subarray(0, -32)), bytes.length - 32);
  await assert.rejects(unpack(bytes), /PARAM/);
});
function shared(depth) {
  const p = structuredClone(graph);
  const display = p.nodes.pop();
  for (let i = 0; i < depth; i++) {
    const input = { node: p.nodes.length - 1, port: 0 };
    p.nodes.push({
      op: "layer",
      mode: i % 3,
      value: 0,
      inputs: [input, input],
    });
  }
  display.inputs[0].node = p.nodes.length - 1;
  p.nodes.push(display);
  return p;
}
test("every raster operand is charged even when subtrees are shared", async () => {
  const exact = shared(11);
  assert.equal(validate(exact).drawCommands, 4096);
  assert.deepEqual(await unpack(await pack(exact)), exact);
  for (const depth of [12, 119]) {
    const tooMany = shared(depth);
    assert.throws(() => validate(tooMany), /BUDGET/);
    await assert.rejects(pack(tooMany), /BUDGET/);
  }
  // Same-length valid file with an altered shared edge and a fresh checksum.
  const single = shared(12);
  single.nodes.at(-2).inputs = [
    { node: 7, port: 0 },
    { node: 7, port: 0 },
  ];
  const bad = await pack(single);
  bad[bad.length - 58] = bad[bad.length - 56] = single.nodes.length - 3;
  bad.set(await digest(bad.subarray(0, -32)), bad.length - 32);
  await assert.rejects(unpack(bad), /BUDGET/);
});

async function reservedValue(source, index, value) {
  const bytes = await pack(source);
  const view = new DataView(bytes.buffer);
  const pos = 12 + view.getUint32(8, true) + 16 * index + 2;
  assert.equal(view.getUint32(pos, true), 0);
  const changed = structuredClone(source);
  changed.nodes[index].value = value;
  view.setFloat32(pos, value, true);
  bytes.set(await digest(bytes.subarray(0, -32)), bytes.length - 32);
  const label = source.nodes[index].op + "[" + source.nodes[index].mode + "]";
  for (const [api, action] of [
    ["validate", () => validate(changed)],
    ["pack", () => pack(changed)],
    ["unpack", () => unpack(bytes)],
  ])
    await assert.rejects(async () => action(), /PARAM/, label + " " + api);
}
for (const op of ["stereo", "gain", "out", "color", "raster"]) {
  test(
    op + " rejects nonzero reserved values in source and rehashed bytes",
    async () => {
      await reservedValue(
        graph,
        graph.nodes.findIndex((n) => n.op === op),
        123,
      );
    },
  );
}

test("every operator mode has an explicit static value policy", async () => {
  const base = structuredClone(graph);
  base.meta.capabilities = 255;
  base.meta.slots = [{ name: "test.wav", fallback: "noise" }];
  base.nodes.push(
    { op: "idle", mode: 0, value: 0, inputs: [] },
    { op: "midi", mode: 0, value: 0, inputs: [] },
    { op: "asset", mode: 0, value: 0, inputs: [] },
  );
  const sources = { a: 0, c: 1, r: 6, v: 7, e: 9, m: 10, b: 11 };
  const used = {
    cv: 15,
    voice: 15,
    midiOut: 15,
    param: 0,
    const: -1.25,
    curve: 0.5,
    delay: 16,
    record: 192000,
    grain: 1,
    asset: 0,
    sample: 1,
    fft: 7,
    midiValue: 127,
  };
  for (const { name, inputs, modes } of operators) {
    for (const [mode, kind] of modes.entries()) {
      const source = structuredClone(base);
      const index =
        name === "out" ? 4 : name === "display" ? 8 : source.nodes.length;
      const value =
        (name === "midiOut" && kind === "clock") ||
        (name === "midiValue" && kind !== "cc")
          ? undefined
          : used[name];
      source.nodes[index] = {
        op: name,
        mode,
        value: value ?? 0,
        inputs: [...inputs].map((type) => ({ node: sources[type], port: 0 })),
      };
      if (value === undefined) await reservedValue(source, index, 1);
      else assert.deepEqual(await unpack(await pack(source)), source);
    }
  }
});
