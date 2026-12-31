import { patch, pulse, example } from "../kit.mjs";
export function compose() {
  const {
    graph,
    knobsOut: [rate, level],
    ports,
    n,
    cv,
    mul,
    plus,
    bound,
    gain,
    env,
    curve,
    shape,
    rgb,
    out,
    paint,
  } = patch(
    "009",
    "Pocket Tape",
    19347,
    17,
    { C: "スライスを鳴らす", D: "0〜5 V で 16 分割の位置を選択" },
    [
      ["rate", 0.025, 2, 0.08, "x", 0.02, "テープ送り"],
      ["level", 0, 1, 0.6, "linear", 0.06, "再生音量"],
    ],
    [{ name: "pocket.wav", fallback: "noise" }],
  );
  const asset = n("asset"),
    trigger = cv("C")[1],
    position = bound(mul(cv("D")[0], 0.0002), 0, 1);
  const [[l, cursor], [r]] = [0, 1].map((ch) =>
    ports("sample", "slice", [asset, trigger, position, rate], ch),
  );
  out(gain(l, level), gain(r, level));
  const head = mul(64, cursor);
  const block = mul(4, curve("floor", mul(16, cursor)));
  const hot = env(trigger, 0.19);
  const gold = rgb(1, 0.74, 0.18),
    tape = rgb(0.07, 0.18, 0.23),
    paper = rgb(0.85, 0.89, 0.8);
  const images = [
    shape("rect", 0, 4, 63, 27, tape),
    shape("rect", 0, 9, block, 22, rgb(0.04, 0.56, 0.61)),
    shape("rect", block, 9, plus(block, 3), 22, rgb(hot, 0.3, 0.25)),

    n("raster", "grid", [3, 31, rgb(0.025, 0.045, 0.075)]),
  ];
  for (const x of [12, 52]) {
    const angle = mul(cursor, 16);
    images.push(
      shape("ellipse", x, 16, 6, 6, paper),
      shape("ellipse", x, 16, 4, 4, tape),
      shape(
        "line",
        x,
        16,
        plus(x, mul(4, curve("cos", angle))),
        plus(16, mul(4, curve("sin", angle))),
        gold,
      ),
    );
  }
  paint(...images, shape("line", head, 6, head, 25, gold));
  return graph;
}
export const slice = (at, d) => [{ at, cv: { D: d } }, ...pulse(at + 3)];
export const trace = example([
  ...slice(3200, 0),
  ...slice(72000, 4000),
  ...slice(239200, 2200),
  ...slice(287700, 3000),
]);
