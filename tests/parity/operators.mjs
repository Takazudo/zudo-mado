import { builder, operators } from "../../sdk/index.mjs";
import { example } from "../../sdk/example.mjs";
export function fixture(op, mode = 0) {
  const { graph, add } = builder({
    ...example().meta,
    capabilities: 255,
    slots: [{ name: "tone.wav", fallback: "sine" }],
  });
  const [a, right] = add("stereo");
  const [mv, e] = add("cv", 0, [], 2),
    [m] = add("midi"),
    [b] = add("asset");
  const constant = (v) => add("const", 0, [], v)[0];
  const c = constant(0.5),
    one = constant(1),
    zero = constant(0),
    hz = constant(375);
  const [r] = add("color", 0, [one, c, zero]);
  const [v] = add("raster", 0, [one, one, r]);
  const [idle] = add("idle");
  const def = operators.find((t) => t.name === op);
  const inputs =
    {
      osc: [hz, c, zero, right],
      filter: [a, hz, one],
      delay: [a, constant(16)],
      env: [e, constant(0.001), constant(0.05)],
      record: [a, e, idle],
      drum: [e, hz, one],
      sample: [b, e, zero, one],
      grain: [b, c, e, one],
      analyse: [a, right],
      midiOut: [e, constant(65), constant(92)],
      geometry: [one, one, constant(20), constant(10), r],
      raster: [one, one, r],
      clock: [e, constant(3), one],
      sequence: [e, constant(8)],
      schedule: [e, constant(16), constant(2)],
      field: [e, one, c],
      particle: [e, one, c],
      control: [a],
      logic: [mv, one],
      lfo: [e, hz],
      shape: [a, constant(3), c],
      events: [e, idle],
      out: [a, right],
      math: [c, constant(2)],
    }[op] ?? Array.from(def.inputs, (t) => ({ a, c, e, m, b, r, v })[t]);
  const probe = graph.nodes.length;
  const outputs = add(
    op,
    mode,
    inputs,
    { delay: 64, record: 2048, curve: 1, cv: 2, fft: 2 }[op] ?? 0,
  );
  const source = outputs[0];
  if (op !== "out") {
    const audio =
      def.outputs[0] === "a"
        ? source
        : def.outputs[0] === "c"
          ? add("signal", 0, [source])[0]
          : op === "record"
            ? add("sample", "loop", [source, idle, zero, one])[0]
            : a;
    add("out", 0, [audio, right]);
  }
  if (op === "midiOut") add("send", 0, [source]);
  if (op !== "display")
    add("display", 0, [
      def.outputs === "v"
        ? source
        : op === "color"
          ? add("raster", 0, [one, one, source])[0]
          : v,
    ]);
  return {
    graph,
    trace: {
      samples: 3200,
      probe,
      controls: [{ at: 0, route: "engine", midi: true }],
      changes: [
        { at: 0, stereo: [0.5, -0.25], cv: { C: -2000 } },
        { at: 15, cv: { C: 2500 } },
        { at: 99, cv: { C: 0 } },
        { at: 255, stereo: [-0.25, 0.5] },
        { at: 431, cv: { C: 2500 } },
        { at: 1601, cv: { C: 0 } },
      ],
      events: [
        { at: 0, type: 12 },
        { at: 15, type: 6, a: 54, b: 101 },
        { at: 31, type: 8, b: 88 },
        { at: 47, type: 9, a: -20 },
        { at: 63, type: 10, a: 80 },
        { at: 79, type: 11 },
        { at: 95, type: 16, a: 54, b: 42 },
        { at: 111, type: 17, a: 4 },
        { at: 127, type: 7, a: 54 },
        { at: 143, type: 3, a: 4, channel: 1 },
        { at: 159, type: 3, a: -1 },
      ],
    },
  };
}
