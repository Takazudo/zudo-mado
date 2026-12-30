import assert from "node:assert/strict";

// Fixed expectations from the divider recipe, independent of generated pad IDs.
const refs = {
  input: "TP1",
  return: "TP2",
  tap: "TP3",
  upper: "R1",
  lower: "R2",
};
function boardPins(view, board) {
  const expected = new Map();
  for (const [component, ref] of Object.entries(refs)) {
    const id = board + ":" + component;
    const resistor = ref.startsWith("R");
    const symbol = resistor ? "res" : "point";
    const land = resistor ? "chip" : "probe";
    const footprint = resistor
      ? "ZudoSynthetic:R_Wide"
      : "ZudoSynthetic:TestPad";
    const part = view.parts.find((p) => p.id === id);
    assert(part, "missing part " + id);
    assert.deepEqual(
      [
        part.board,
        part.circuit,
        part.ref,
        part.kind,
        part.symbol,
        part.land,
        part.footprint,
      ],
      [
        board,
        "divider",
        ref,
        resistor ? "resistor" : "testpoint",
        symbol,
        land,
        footprint,
      ],
      "footprint identity " + id,
    );
    const pins = resistor ? ["a", "b"] : ["tip"];
    const reverse = view.reverse.find((r) => r.part === id);
    assert.equal(part.pins.length, pins.length);
    assert.equal(reverse?.pins.length, pins.length);
    for (const [i, name] of pins.entries()) {
      const pin = `pin:${id}:${symbol}:${name}`;
      const pad = `pad:${board}:${id}:${land}:${i + 1}`;
      const terminal = part.pins.find((p) => p.id === pin);
      assert.equal(terminal?.number, String(i + 1), "pin identity " + pin);
      assert.deepEqual(
        reverse.pins.find((p) => p.pin === pin)?.pads,
        [pad],
        "reverse mapping " + pin,
      );
      expected.set(pin, { pad, terminal });
    }
  }
  return expected;
}

// Exact centreline oracle for the two-board recipe only. Never infer contact from net names.
export function checkStock(view) {
  assert.deepEqual(
    view.assembly.pairs,
    ["out", "return"].map((id) => ({
      from: "panel:front:" + id,
      to: "base:core:" + id,
    })),
  );
  assert.deepEqual(
    view.boards.map((b) => b.id),
    ["core", "front"],
  );
  assert.equal(view.parts.length, 10);
  assert.equal(view.reverse.length, 10);
  const shared = new Set();
  for (const { id, copper, start, end, thickness } of view.boards) {
    assert.deepEqual(
      [...end.map((n, i) => n - start[i]), thickness],
      [46000000, 36000000, 1600000],
    );
    const edges = new Map();
    function join(a, b) {
      for (const [x, y] of [
        [a, b],
        [b, a],
      ]) {
        if (!edges.has(x)) edges.set(x, new Set());
        edges.get(x).add(y);
      }
    }
    const mapping = boardPins(view, id);
    const pads = new Map();
    for (const element of copper) {
      const { kind, at, layer, pin } = element;
      if (kind === "track")
        join([layer, ...element.start].join(), [layer, ...element.end].join());
      else if (kind === "via") join("F.Cu," + at, "B.Cu," + at);
      else {
        assert.equal(kind, "pad");
        assert(mapping.has(pin), "unexpected pin " + pin);
        assert.equal(element.id, mapping.get(pin).pad, "pad identity " + pin);
        assert(!pads.has(pin));
        pads.set(pin, element);
        join(pin, "F.Cu," + at);
      }
    }
    assert.equal(pads.size, 7);
    for (const [net, terminals] of Object.entries({
      ground: ["lower:res:b", "return:point:tip"],
      middle: ["upper:res:b", "lower:res:a", "tap:point:tip"],
      supply: ["input:point:tip", "upper:res:a"],
    })) {
      const expected = terminals.map((t) => "pin:" + id + ":" + t);
      const seen = new Set([expected[0]]);
      for (const x of seen) for (const y of edges.get(x) ?? []) seen.add(y);
      assert.deepEqual(
        new Set([...seen].filter((x) => pads.has(x))),
        new Set(expected),
        "copper " + id + " " + net,
      );
      for (const key of expected) {
        const pad = pads.get(key);
        assert.equal(pad.net, "net:" + id + ":" + id + ":" + net);
        const p = mapping.get(key).terminal;
        assert.equal(p.net, pad.net);
        assert.equal(p.source, id + ":" + net);
        if (net === "middle") shared.add(p.signal);
      }
    }
  }
  assert.equal(shared.size, 1);
  assert(view.sheets.some((s) => s.wires.some((w) => shared.has(w.net))));
}
