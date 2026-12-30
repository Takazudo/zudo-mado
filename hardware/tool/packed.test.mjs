import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { pack, json } from "./pack.mjs";
import { pins } from "./pins.mjs";
import { checkStock } from "./continuity.mjs";

test("pinned packed consumer — synthetic controls only", () => {
  const { stack, work, env } = pack();
  function check(file, mutate, code, diagnostic, inspect) {
    const path = stack + "/" + file,
      raw = readFileSync(path),
      model = JSON.parse(raw);
    mutate(model);
    writeFileSync(path, JSON.stringify(model));
    function cli(args, exit) {
      const r = spawnSync("node_modules/.bin/zpg", args, {
        cwd: stack,
        env,
        encoding: "utf8",
      });
      assert.equal(r.status, exit, r.stdout + r.stderr);
      return r.stdout;
    }
    try {
      const result = cli(["validate", "--strict"], code);
      assert(result.includes(diagnostic), result);
      console.log(code, diagnostic);
      if (inspect) {
        cli(["build"], 0);
        const view = json(stack + "/dist/view.json");
        inspect(view);
        assert.throws(() => checkStock(view), assert.AssertionError);
      }
    } finally {
      writeFileSync(path, raw);
    }
  }
  const stock = json(stack + "/dist/view.json");
  checkStock(stock);
  // Same pad number on different components. The copper and pin labels are unchanged.
  for (const id of ["core", "front"]) {
    const swapped = structuredClone(stock);
    const { copper } = swapped.boards.find((board) => board.id === id);
    const [upper, lower] = ["upper", "lower"].map((ref) =>
      copper.find((p) => p.id === `pad:${id}:${id}:${ref}:chip:2`),
    );
    [upper.id, lower.id] = [lower.id, upper.id];
    assert.throws(() => checkStock(swapped), /pad identity/);
  }
  const otherLand = structuredClone(stock);
  otherLand.parts.find((p) => p.id === "front:upper").footprint =
    "ZudoSynthetic:TestPad";
  assert.throws(() => checkStock(otherLand), /footprint identity/);
  check(
    "assembly.json",
    (d) => d.pairs.pop(),
    2,
    "project.assembly.missing link:return",
    (v) =>
      assert.equal(v.links.find((l) => l.id === "return").state, "missing"),
  );
  check(
    "assembly.json",
    (d) => {
      const [a, b] = d.pairs;
      [a.to, b.to] = [b.to, a.to];
    },
    2,
    "project.assembly.crossed",
    (v) => assert(v.links.every((l) => l.state === "crossed")),
  );
  check(
    "boards/front/board.json",
    (d) => d.vias.pop(),
    2,
    "project.continuity.disconnected net:front:front:middle",
    (v) =>
      assert.equal(
        v.boards[1].nets.find((n) => n.id.endsWith(":middle")).groups.length,
        2,
      ),
  );
  check(
    "zpg.json",
    (d) =>
      Object.assign(d.blocks[0].ports[0], { component: "upper", pin: "b" }),
    1,
    "Invalid boundary testpoint",
  );
  const circuit = "circuits/divider.json";
  // Project the real pin identities into the first unsupported schema boundary only.
  for (const [ref, kind] of [
    ["U2", "adc"],
    ["P1", "connector"],
    ["DA", "diode"],
  ]) {
    const terminals = pins
      .filter((p) => p.refdes === ref)
      .map((p) => ({ id: "p" + p.pin, number: p.pin, type: p.role }));
    check(
      circuit,
      (d) => d.symbols.push({ id: "part", kind, pins: terminals }),
      1,
      "circuit.unsupported $.symbols[2].kind",
    );
  }
  for (const kind of ["adc", "connector", "diode"]) {
    check(
      circuit,
      (d) =>
        d.symbols.push({
          id: "device",
          kind,
          pins: ["sig", "gnd"].map((id, i) => ({
            id,
            number: String(i + 1),
            type: "passive",
          })),
        }),
      1,
      "circuit.unsupported $.symbols[2].kind",
    );
  }
  check(
    circuit,
    (d) => (d.symbols[0].pins[0].type = "input"),
    1,
    "circuit.unsupported $.symbols[0].pins[0].type",
  );
  check(
    circuit,
    (d) => (d.components[0].noConnect = ["a"]),
    1,
    'Unknown field "noConnect"',
  );
  check(
    circuit,
    (d) => (d.footprints[0].drill = "1"),
    1,
    'Unknown field "drill"',
  );
  check(
    circuit,
    (d) =>
      (d.components = Array.from({ length: 33 }, (_, i) => ({
        ...d.components[0],
        id: "p" + i,
        ref: "R" + (i + 1),
      }))),
    1,
    "circuit.shape $.components",
  );
  rmSync(work, { recursive: true });
});
