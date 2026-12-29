import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Ajv from "ajv";
import {
  operators,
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
