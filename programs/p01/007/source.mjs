import { patch, pulse, example } from "../kit.mjs";
export function compose() {
  const {
    graph,
    knobsOut: [root, decay],
    n,
    ports,
    cv,
    plus,
    mul,
    gain,
    sum,
    env,
    osc,
    shape,
    hsv,
    out,
    paint,
  } = patch(
    "007",
    "Clock Weave",
    17409,
    1,
    { O: "クロック", P: "分周を初期化" },
    [
      ["root", 80, 880, 214, "Hz", 24, "基準音の高さ"],
      ["decay", 0.008, 0.32, 0.09, "s", 0.02, "クリックの長さ"],
    ],
  );
  const tick = n("events", "reset", [cv("O")[1], cv("P")[1]]);
  const zero = n("silence"),
    images = [];
  const voices = [1, 2, 3, 5].map((division, i) => {
    const [hit, phase] = ports("clock", "divide", [tick, division, 0]);
    const click = env(hit, decay, 0.0004);
    const ink = hsv(plus(i * 0.22, phase), 0.72, plus(0.26, mul(0.74, click)));
    const y = 4 + i * 8;
    const pivot = plus(4, mul(phase, 55));
    images.push(
      shape("line", 0, y, pivot, 31 - y, ink),
      shape("line", pivot, 31 - y, 63, y, ink),
      shape("ellipse", pivot, 31 - y, 2, 2, ink),
    );
    return gain(osc("sine", mul(root, [1, 1.5, 2.25, 3.5][i]), zero), click);
  });
  out(
    gain(sum(voices[0], voices[2]), 0.46),
    gain(sum(voices[1], voices[3]), 0.46),
  );
  paint(...images);
  return graph;
}
export const weave = Array.from({ length: 40 }, (_, i) =>
  pulse(7203 + i * 8000, "O"),
).flat();
export const trace = example([...weave, ...pulse(115201, "P")]);
