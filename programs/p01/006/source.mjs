import { patch, example, pulse } from "../kit.mjs";
export function compose() {
  const {
    graph,
    knobsOut: [transpose, velocity],
    n,
    cv,
    plus,
    sub,
    mul,
    bound,
    gain,
    curve,
    hold,
    shape,
    rgb,
    hsv,
    out,
    paint,
  } = patch(
    "006",
    "Relay Garden",
    27613,
    9,
    {
      C: "ゲート",
      D: "1 V/oct、0 V で MIDI 60",
      MIDI: "送信を有効にすると ch 1 に出力",
    },
    [
      ["transpose", -24, 24, 0, "st", 1, "次の音を移調"],
      ["velocity", 1, 127, 85, "MIDI", 6, "次の音の強さ"],
    ],
  );
  const gate = cv("C")[1];
  const key = hold(
    bound(
      curve("round", plus(plus(60, transpose), mul(0.012, cv("D")[0]))),
      0,
      127,
    ),
    gate,
  );
  n("send", 0, [n("midiOut", "note", [gate, key, velocity])]);
  const ping = n("drum", "pluck", [
    gate,
    mul(440, curve("exp", sub(key, 69), 1 / 12)),
    mul(velocity, 1 / 127),
  ]);
  out(gain(ping, 0.64), gain(n("delay", "tap", [ping, 910], 910), 0.48));
  const grow = n("env", "charge", [gate, 0.18, 0.08]);
  const x = n("select", "switch", [
      -16,
      plus(6, mul(key, 0.4)),
      n("logic", "gt", [grow, 0.03]),
    ]),
    y = sub(29, mul(grow, 24));
  const green = rgb(0.23, 0.83, 0.41),
    petal = hsv(mul(key, 1 / 12), 0.7, grow);
  paint(
    shape("rect", 0, 0, 63, 31, rgb(0.025, 0.075, 0.09)),
    shape("line", 0, 30, 63, 30, rgb(0.66, 0.32, 0.14)),
    shape("line", x, 30, x, y, green),
    shape("triangle", sub(x, 3), plus(y, 4), 3, 5, green),
    shape("line", x, plus(y, 13), plus(x, 5), plus(y, 8), green),
    shape("ellipse", sub(x, 2), y, 2, 2, petal),
    shape("ellipse", plus(x, 2), y, 2, 2, petal),
    shape("ellipse", x, sub(y, 2), 2, 2, petal),
    shape("point", x, y, 0, 0, rgb(1, 1, 0.6)),
  );
  return graph;
}
export const sprout = (at) => [
  { at, cv: { D: 1000 } },
  ...pulse(at + 3, "C", 5000, 24000),
  { at: at + 4800, cv: { D: -1000 } },
];
export const trace = example([3200, 230400, 275200].flatMap(sprout), [], true);
