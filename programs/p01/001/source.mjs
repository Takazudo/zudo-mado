import { patch, example, pulse, tone } from "../kit.mjs";
export function compose() {
  const {
    graph,
    knobsOut: [spray, cut],
    ports,
    n,
    cv,
    plus,
    mul,
    sub,
    bound,
    gain,
    sum,
    curve,
    shape,
    rgb,
    out,
    paint,
  } = patch(
    "001",
    "Tideglass",
    38219,
    3,
    { A: "左の音", B: "右の音", C: "水平線の位相を戻す" },
    [
      ["spray", 0, 2, 0.8, "linear", 0.12, "波しぶきの量"],
      ["shore", 120, 3800, 970, "Hz", 160, "共鳴の高さ"],
    ],
  );
  const reset = cv("C")[1];
  const tide = n("lfo", "sine", [reset, 0.19]);
  const sky = rgb(0.02, 0.07, 0.18),
    water = rgb(0.03, 0.18, 0.27),
    foam = rgb(0.72, 1, 0.89),
    rim = rgb(0.08, 0.68, 0.75);
  const horizon = plus(20, mul(tide, 3));
  const moon = shape("ellipse", 32, 7, 4, 4, rgb(1, 0.63, 0.36));
  const images = [
    shape("rect", 0, 0, 63, 31, sky),
    moon,
    shape("rect", 0, horizon, 63, 31, water),
  ];
  const audio = ports("stereo").map((a, i) => {
    const rms = n("analyse", "rms", [a, a]);
    const swell = curve("slew", rms, 0.045);
    const y = sub(horizon, bound(mul(swell, 260), 0, 13));
    const x = i * 33,
      tip = plus(y, mul(tide, i ? 2 : -2));
    images.push(
      shape("line", x, horizon, x + 13, y, rim),
      shape("line", x + 13, y, x + 20, tip, foam),
      shape("line", x + 20, tip, x + 30, horizon, rim),
      shape("line", x + 9, plus(y, 4), x + 23, plus(tip, 4), rim),
      shape("point", x + 16, sub(y, 2), 0, 0, foam),
    );
    const surf = n("filter", "resonator", [
      n("noise", "pink", [reset]),
      cut,
      5,
    ]);
    return sum(a, gain(surf, mul(spray, swell)));
  });
  out(...audio);
  paint(...images);
  return graph;
}
export const trace = example([
  { at: 3065, stereo: [1, 0] },
  { at: 3066, stereo: [0, 0] },
  ...pulse(98503),
  ...tone(236000),
  ...tone(284000, 6400, -1),
]);
