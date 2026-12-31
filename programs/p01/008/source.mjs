import { patch, pulse, example } from "../kit.mjs";
export function compose() {
  const {
    graph,
    knobsOut: [hz, decay],
    n,
    ports,
    cv,
    plus,
    mul,
    gain,
    env,
    shape,
    rgb,
    hsv,
    out,
    paint,
  } = patch("008", "Dust Lantern", 338765, 1, { C: "一粒の火種" }, [
    ["band", 180, 6000, 1480, "Hz", 240, "光る帯域の中心"],
    ["life", 0.04, 1.6, 0.62, "s", 0.1, "音と粒の寿命"],
  ]);
  const hit = cv("C")[1];
  const [noise, seed] = ports("noise", "white", [hit]);
  const level = env(hit, decay, 0.003);
  const burst = gain(n("filter", "band", [noise, hz, 2.3]), mul(level, 0.68));
  out(burst, gain(n("delay", "tap", [burst, 480], 480), 0.8));
  const brass = rgb(0.36, 0.18, 0.04);
  const images = [
    shape("ellipse", 32, 16, 14, 13, brass),
    shape("ellipse", 32, 16, 13, 12, rgb(0.055, 0.02, 0)),
    shape("rect", 28, 1, 36, 3, brass),
    shape("rect", 26, 29, 38, 30, brass),
    shape(
      "ellipse",
      32,
      16,
      mul(level, 7),
      mul(level, 10),
      rgb(level, mul(level, 0.46), 0),
    ),
  ];
  const ink = hsv(mul(hz, 0.00007), 0.56, level);
  const start = mul(seed, 6);
  for (let i = 0; i < 8; i++) {
    const walk = n("particle", "walk", [
      hit,
      plus([28, 19, 38, 26, 32, 14, 36, 24][i], start),
      0,
    ]);
    images.push(shape("ellipse", mul(walk, 64), 4 + 3 * i, i % 2, 1, ink));
  }
  paint(...images);
  return graph;
}
export const trace = example(
  [3203, 71003, 147005, 232003, 280003].flatMap((at) => pulse(at)),
);
