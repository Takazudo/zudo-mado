import { patch, example } from "../kit.mjs";
export function compose() {
  const {
    graph,
    knobsOut: [decay, resonance],
    n,
    ports,
    plus,
    sub,
    mul,
    bound,
    gain,
    env,
    curve,
    shape,
    rgb,
    hsv,
    out,
    paint,
  } = patch(
    "004",
    "Rain Keys",
    7329,
    4,
    { MIDI: "ノートと強さ。2音まで同時に保持" },
    [
      ["decay", 0.06, 1.2, 0.55, "s", 0.07, "弦の余韻"],
      ["resonance", 1, 32, 8, "Q", 2, "共鳴の鋭さ"],
    ],
  );
  const midi = n("midi");
  const night = rgb(0.02, 0.05, 0.12);
  const images = [
    shape("rect", 0, 0, 63, 31, night),
    shape("line", 0, 26, 63, 26, rgb(0.07, 0.2, 0.38)),
  ];
  const channels = [0, 1].map((i) => {
    const [key, velocity, gate] = ports("voice", "last", [midi], i);
    const hz = mul(440, curve("exp", sub(key, 69), 1 / 12));
    const pluck = n("drum", "pluck", [gate, hz, velocity]);
    const level = mul(env(gate, decay), n("env", "gate", [gate, 0.001, 0.055]));
    const x = n("select", "switch", [
      -24,
      bound(sub(key, 32), 3, 60),
      n("logic", "gt", [level, 0.01]),
    ]);
    const fall = n("particle", "ballistic", [gate, x, 6]);
    const y = plus(2, mul(24, sub(1, env(gate, 0.19, 0.0001))));
    const ink = hsv(i ? 0.1 : 0.55, 0.74, level);
    const r = plus(mul(fall, 4), mul(10, sub(1, level)));
    images.push(
      shape("ellipse", x, 26, r, 3, ink),
      shape("ellipse", x, 26, sub(r, 1), 2, night),
      shape("line", x, sub(y, 4), x, y, ink),
      shape("ellipse", x, y, 1, 1, ink),
    );
    return gain(n("filter", "resonator", [pluck, hz, resonance]), level);
  });
  out(...channels);
  paint(...images);
  return graph;
}
export const notes = (at) => [
  { at, type: 6, a: 48, b: 110 },
  { at: at + 4000, type: 6, a: 76, b: 92 },
  { at: at + 12000, type: 7, a: 48 },
  { at: at + 19000, type: 7, a: 76 },
];
export const trace = example([], [4003, 233006, 280003].flatMap(notes));
