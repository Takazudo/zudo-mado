import assert from "node:assert/strict";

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
    const pads = new Map();
    for (const element of copper) {
      const { kind, at, layer, pin } = element;
      if (kind === "track")
        join([layer, ...element.start].join(), [layer, ...element.end].join());
      else if (kind === "via") join("F.Cu," + at, "B.Cu," + at);
      else {
        assert.equal(kind, "pad");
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
        const p = view.parts.flatMap((p) => p.pins).find((p) => p.id === key);
        assert.equal(p.net, pad.net);
        assert.equal(pad.id.split(":").at(-1), p.number);
        if (net === "middle") shared.add(p.signal);
      }
    }
  }
  assert.equal(shared.size, 1);
  assert(view.sheets.some((s) => s.wires.some((w) => shared.has(w.net))));
}
