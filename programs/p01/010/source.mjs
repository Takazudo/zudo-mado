import { patch, example } from "../kit.mjs";
export function compose() {
  const {
    graph,
    knobsOut: [speed, damp],
    ports,
    n,
    plus,
    mul,
    gain,
    osc,
    env,
    shape,
    rgb,
    hsv,
    out,
    paint,
  } = patch("010", "Night Ferry", 19847, 0, {}, [
    ["speed", 0.5, 4, 1.33, "Hz", 0.17, "二隻の速さ"],
    ["damp", 0.12, 1.8, 0.91, "s", -0.1, "減衰を強める"],
  ]);
  const launch = ports("logic", "gt", [1, 0])[1],
    zero = n("silence");
  const sea = rgb(0.03, 0.1, 0.21),
    hull = rgb(0.12, 0.22, 0.31);
  const images = [
    shape("rect", 0, 17, 63, 31, sea),
    shape("ellipse", 50, 5, 3, 3, rgb(0.87, 0.87, 0.68)),
  ];
  const voices = [147, 221.7].map((hz, i) => {
    const rate = i ? mul(speed, 0.713) : speed;
    const [hit] = ports("clock", "internal", [launch, rate, 0]);
    const envelope = env(hit, damp, 0.012);
    const voice = gain(
      n("filter", "low", [
        osc("modal", hz, zero),
        plus(200, mul(920, envelope)),
        0.8,
      ]),
      mul(0.52, envelope),
    );
    const level = n("analyse", "rms", [voice, voice]);
    const x = plus(
      22,
      mul(n("lfo", "triangle", [launch, mul(rate, 0.047)]), i ? -22 : 22),
    );
    const y = i ? 20 : 10;
    const light = hsv(i ? 0.5 : 0.103, 0.66, plus(0.16, mul(level, 4)));
    const bow = plus(x, 17);
    images.push(shape("rect", x, y, bow, y + 5, hull));
    for (const dx of [3, 11])
      images.push(
        shape("rect", plus(x, dx), y + 1, plus(x, dx + 2), y + 3, light),
      );

    images.push(shape("line", x, y + 6, bow, y + 6, light));
    return voice;
  });
  out(...voices);
  paint(...images);
  return graph;
}
export const trace = example();
