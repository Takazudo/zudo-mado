import { builder } from "../../sdk/index.mjs";

export function patch(
  id,
  title,
  seed,
  capabilities,
  inputs,
  knobs,
  slots = [],
) {
  const parameters = knobs.map(([id, min, max, value, unit]) => ({
    id,
    min,
    max,
    default: value,
    unit,
  }));
  const patches = Object.entries(inputs).map(([input, action]) => ({
    input,
    action,
  }));
  knobs.forEach((k, i) =>
    patches.push({
      input: i ? "II" : "I",
      action: k[6] + "（押すと補正を解除）",
    }),
  );
  const { graph, add } = builder({
    id,
    title,
    seed,
    author: "MADO",
    license: "CC0-1.0",
    version: "1.0.0",
    engine: { min: "1.0.0", before: "2.0.0" },
    capabilities: 96 | capabilities,
    parameters,
    presets: [],
    slots,
    patches,
  });
  const literals = new Map();
  function ref(v) {
    if (typeof v !== "number") return v;
    if (!literals.has(v)) literals.set(v, add("const", 0, [], v)[0]);
    return literals.get(v);
  }
  const ports = (op, mode = 0, args = [], v = 0) =>
    add(op, mode, args.map(ref), v);
  const n = (...args) => ports(...args)[0];
  const binary = (op, mode) => (a, b) => n(op, mode, [a, b]);
  const plus = binary("math", "add"),
    sub = binary("math", "sub"),
    mul = binary("math", "mul");
  const bound = (x, min, max) =>
    n("math", "min", [max, n("math", "max", [min, x])]);
  const curve = (mode, a, v = 1) => n("curve", mode, [a], v);
  const knobsOut = knobs.map(([, min, max, , , step], i) => {
    const [turn, push] = ports("encoder", i);
    const offset = n("hold", "integrate", [turn, push]);
    return bound(plus(n("param", 0, [], i), mul(offset, step)), min, max);
  });
  const cv = (lane) => ports("cv", 0, [], lane.charCodeAt(0) - 65);
  const rgb = (...args) => n("color", "rgb", args),
    hsv = (...args) => n("color", "hsv", args);
  const shape = (mode, ...args) => n("geometry", mode, args);
  const layer = binary("layer", "over");
  const paint = (...images) => n("display", 0, [images.reduce(layer)]);
  const out = (l, r = l) => n("out", 0, [l, r]);
  const env = (e, decay, attack = 0.001) =>
    n("env", "attackDecay", [e, attack, decay]);
  const osc = (mode, hz, zero) => n("osc", mode, [hz, 0, 0, zero]);
  return {
    graph,
    knobsOut,
    n,
    ports,
    cv,
    plus,
    mul,
    sub,
    bound,
    curve,
    env,
    osc,
    rgb,
    hsv,
    shape,
    layer,
    paint,
    out,
    gain: binary("gain", 0),
    sum: binary("combine", "add"),
    hold: binary("hold", "sample"),
  };
}

export function pulse(at, lane = "C", mv = 5000, duration = 960) {
  return [
    { at, cv: { [lane]: mv } },
    { at: at + duration, cv: { [lane]: 0 } },
  ];
}
export function tone(at, frames = 6400, sign = 1) {
  return Array.from({ length: frames / 32 + 1 }, (_, i) => {
    const v =
      i === frames / 32
        ? 0
        : Math.round(700 * Math.sin((i * Math.PI) / 6)) / 1000;
    return { at: at + i * 32, stereo: v ? [v, sign * v] : [0, 0] };
  });
}
export function example(changes = [], events = [], midi = false) {
  const byTime = (a, b) => a.at - b.at;
  return {
    samples: 480000,
    controls: [{ at: 0, route: "engine", midi }],
    changes: changes.sort(byTime),
    events: [
      ...events,
      { at: 271991, type: 3, a: 4 },
      { at: 272003, type: 3, channel: 1, a: 5 },
      { at: 412000, type: 4 },
      { at: 412100, type: 5 },
      { at: 413000, type: 4, channel: 1 },
      { at: 413100, type: 5, channel: 1 },
      { at: 448000, type: 14 },
    ].sort(byTime),
  };
}
