import { patch, example } from "../kit.mjs";
export function compose() {
  const {
    graph,
    knobsOut: [width, zoom],
    n,
    ports,
    plus,
    sub,
    mul,
    gain,
    sum,
    bound,
    shape,
    rgb,
    hsv,
    out,
    paint,
  } = patch("005", "Phase Portrait", 50017, 2, { A: "左の音", B: "右の音" }, [
    ["width", 0, 2, 1, "x", 0.1, "左右の差の倍率"],
    ["zoom", 4, 40, 18, "px", 2, "軌跡の拡大率"],
  ]);
  const [a, b] = ports("stereo");
  const mid = gain(sum(a, b), 0.5);
  const side = gain(n("combine", "subtract", [a, b]), mul(width, 0.5));
  const room = sub(1, n("curve", "abs", [n("control", "sample", [mid])]));
  const safe = n("signal", "hold", [
    bound(n("control", "sample", [side]), mul(-1, room), room),
  ]);
  out(sum(mid, safe), n("combine", "subtract", [mid, safe]));
  const corr = n("analyse", "correlation", [a, b]);
  const coord = (c, input) =>
    plus(c, mul(n("control", "sample", [input]), zoom));
  const x = coord(32, a),
    y = coord(16, b);
  const ink = hsv(plus(0.01, mul(width, 0.48)), 0.78, 1);
  const axis = rgb(0.11, 0.16, 0.21);
  const path = (x, y) => n("raster", "trail", [x, y, ink]);
  paint(
    n("raster", "grid", [7, 7, rgb(0.02, 0.05, 0.09)]),
    shape("line", 0, 16, 63, 16, axis),
    shape("line", 32, 0, 32, 31, axis),
    shape("line", 32, 30, plus(32, mul(29, corr)), 30, ink),
    path(x, y),
    path(plus(x, 1), y),
    path(x, plus(y, 1)),
    shape("ellipse", x, y, 1, 1, rgb(1, 0.9, 0.64)),
  );
  return graph;
}
function tone(at, sign = 1) {
  return Array.from({ length: 257 }, (_, i) => {
    const v =
      i === 256 ? 0 : Math.round(690 * Math.sin((i * Math.PI) / 16)) / 1000;
    return { at: at + i * 25, stereo: v ? [v, v * sign] : [0, 0] };
  });
}
export const trace = example([
  ...tone(3200),
  ...tone(236000),
  ...tone(284000, -1),
]);
