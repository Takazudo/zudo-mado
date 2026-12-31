import { patch, tone, example } from "../kit.mjs";
export function compose() {
  const {
    graph,
    knobsOut: [drive, trim],
    n,
    ports,
    cv,
    plus,
    mul,
    bound,
    gain,
    curve,
    shape,
    rgb,
    hsv,
    layer,
    out,
    paint,
  } = patch(
    "003",
    "Prism Fold",
    57341,
    3,
    { A: "左の波形", B: "右の波形", K: "ドライブ加算、1 V ごとに 2 倍分" },
    [
      ["drive", 1, 9, 1, "x", 0.5, "折り返しの深さ"],
      ["trim", 0.05, 1, 0.62, "linear", 0.06, "出力の大きさ"],
    ],
  );
  const factor = bound(plus(drive, mul(cv("K")[0], 0.002)), 1, 17);
  const pair = ports("stereo");
  out(...pair.map((a) => gain(n("shape", "fold", [a, factor, 0]), trim)));
  const peak = n(
    "math",
    "max",
    pair.map((a) => n("control", "peak", [a])),
  );
  const folds = curve("floor", mul(0.5, plus(1, mul(peak, factor))));
  const ink = rgb(0.02, 0.04, 0.13);
  const panes = [shape("rect", 0, 0, 31, 31, ink)];
  for (let j = 0; j < 5; j++) {
    const live = n("logic", "gt", [folds, j - 1]);
    const y = j % 2 ? 28 : 3;
    const dye = hsv(
      plus(0.47 + j * 0.105, mul(folds, 0.016)),
      0.78,
      plus(0.13, mul(0.87, live)),
    );
    panes.push(shape("triangle", 3 + j * 6, y, 3, j % 2 ? -24 : 24, dye));
  }
  const half = panes.reduce(layer);
  paint(n("layer", "mirror", [half, half]));
  return graph;
}
export const trace = example([
  ...tone(3200),
  ...tone(236000),
  { at: 238503, cv: { K: 4000 } },
  ...tone(284000, 6400, -1),
]);
