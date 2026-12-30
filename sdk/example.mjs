import { builder } from "./index.mjs";
export function example() {
  const { add, graph } = builder({
    id: "user/example/lantern",
    title: "光のものさし",
    author: "Example",
    license: "CC0-1.0",
    version: "1.0.0",
    engine: { min: "1.0.0", before: "2.0.0" },
    capabilities: 111,
    seed: 83,
    parameters: [{ id: "level", min: 0, max: 1, default: 0.4, unit: "linear" }],
    presets: [{ name: "soft", values: [0.2] }],
    slots: [],
    patches: [
      { input: "A", action: "Left monitor" },
      { input: "B", action: "Right monitor" },
      { input: "C", action: "Strike" },
      { input: "D", action: "Pitch CV" },
      { input: "I", action: "Pitch trim" },
      { input: "II", action: "Reset trim" },
    ],
  });
  const constant = (v) => add("const", 0, [], v)[0],
    math = (mode, a, b) => add("math", mode, [a, b])[0];
  const [left, right] = add("stereo"),
    [, hit] = add("cv", 0, [], 2),
    [pitch] = add("cv", 0, [], 3);
  const [turn] = add("encoder", "I"),
    [, push] = add("encoder", "II");
  const [trim] = add("hold", "integrate", [turn, push]);
  const key = math(
    "add",
    constant(60),
    math("add", trim, math("mul", pitch, constant(0.012))),
  );
  const [note] = add("midiOut", "note", [hit, key, constant(90)]);
  add("send", 0, [note]);
  const [midi] = add("midi"),
    [, velocity, gate] = add("voice", "last", [midi]);
  const [pulse] = add("events", "merge", [hit, gate]);
  const [level] = add("param");
  const [env] = add("env", "attackDecay", [
    pulse,
    constant(0.001),
    constant(0.3),
  ]);
  const [noise] = add("noise", "pink", [hit]);
  const [band] = add("filter", "band", [
    noise,
    math("mul", key, constant(12)),
    constant(2),
  ]);
  const [sound] = add("gain", 0, [band, math("mul", env, level)]);
  const channel = (x) =>
    add("combine", "add", [add("gain", 0, [x, level])[0], sound])[0];
  add("out", 0, [channel(left), channel(right)]);
  const [ink] = add("color", "rgb", [env, velocity, level]);
  const [bar] = add("geometry", "rect", [
    constant(2),
    constant(29),
    math("add", constant(3), math("mul", env, constant(55))),
    constant(20),
    ink,
  ]);
  const [x] = add("transport", "beat");
  const [count] = add("hold", "count", [constant(60), x]);
  const [pixel] = add("raster", "pixel", [count, constant(4), ink]);
  add("display", 0, [add("layer", "over", [bar, pixel])[0]]);
  return graph;
}
export const trace = {
  samples: 19200,
  probe: 6,
  changes: [
    { at: 0, stereo: [0.25, -0.5], cv: { D: -500 } },
    { at: 1, stereo: [0, 0] },
    { at: 12, cv: { C: 2000 } },
    { at: 13, cv: { D: 1000 } },
    { at: 14, cv: { C: 1000 } },
    { at: 2000, stereo: [0.4, -0.3] },
    { at: 3500, stereo: [0, 0] },
    { at: 7000, cv: { C: 3000 } },
    { at: 7200, cv: { C: 0 } },
  ],
  controls: [
    { at: 0, route: "engine", midi: true },
    { at: 3200, param: 0, value: 0.8 },
  ],
  events: [
    { at: 0, type: 12 },
    { at: 5, type: 3, a: 2 },
    ...Array.from({ length: 24 }, (_, i) => ({ at: 100 + i * 100, type: 11 })),
    { at: 3200, type: 6, a: 64, b: 100 },
    { at: 4500, type: 7, a: 64 },
    { at: 6000, type: 4, channel: 1 },
    { at: 6050, type: 5, channel: 1 },
    { at: 18000, type: 14 },
  ],
};
