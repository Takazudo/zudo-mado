import { patch, example, pulse } from "../kit.mjs";
const lanes = [..."CDEFGHIJ"];
const drums = [
  "membrane",
  "rim",
  "clap",
  "metal",
  "click",
  "pluck",
  "rim",
  "membrane",
];
export function compose() {
  const {
    graph,
    knobsOut: [level, monitor],
    ports,
    n,
    cv,
    plus,
    mul,
    gain,
    sum,
    shape,
    rgb,
    out,
    paint,
  } = patch(
    "002",
    "Orbit Kit",
    86831,
    3,
    {
      A: "左ミックス",
      B: "右ミックス",
      ...Object.fromEntries(lanes.map((l, i) => [l, drums[i]])),
      O: "歩進",
      P: "先頭に戻す",
    },
    [
      ["level", 0, 0.5, 0.18, "linear", 0.03, "打音の音量"],
      ["monitor", 0, 1, 0.5, "linear", 0.125, "入力音の音量"],
    ],
  );
  const tick = n("events", "reset", [cv("O")[1], cv("P")[1]]);
  const step = ports("clock", "divide", [tick, 16, 0])[1];
  const x = mul(64, step),
    end = plus(x, 3);
  const images = [];
  const groups = [[], []];
  lanes.forEach((l, i) => {
    const [mv, hit] = cv(l);
    const velocity = mul(mv, 0.0002);
    const drum = n("drum", drums[i], [
      hit,
      [65, 330, 0, 825, 0, 440, 825, 110][i],
      velocity,
    ]);
    groups[i % 2].push(drum);
    const energy = n("curve", "slew", [n("control", "peak", [drum])], 0.012);
    const ink = rgb(...(i % 2 ? [energy, 0, energy] : [0, energy, energy]));
    images.push(shape("rect", x, 4 * i, end, 4 * i + 3, ink));
  });
  out(
    ...ports("stereo").map((a, i) =>
      sum(gain(a, monitor), gain(groups[i].reduce(sum), level)),
    ),
  );
  paint(
    n("layer", "add", [
      images.reduce((a, b) => n("layer", "over", [a, b])),
      n("raster", "grid", [3, 3, rgb(0, 0.125, 0.125)]),
    ]),
  );
  return graph;
}
export const trace = example([
  { at: 3500, stereo: [0.2, -0.4] },
  { at: 3540, stereo: [0, 0] },
  ...pulse(4805),
  ...pulse(4805, "J"),
  ...Array.from({ length: 36 }, (_, i) => [
    ...pulse(8000 + i * 8000, "O"),
    ...pulse(8005 + i * 8000, lanes[i % 8], 2500 + (i % 4) * 800),
  ]).flat(),
  ...pulse(160504, "P"),
  ...pulse(238503, "C"),
  ...pulse(238503, "J"),
  ...pulse(238503, "F", 3500),
  ...pulse(287005, "G"),
  ...pulse(287005, "D"),
]);
