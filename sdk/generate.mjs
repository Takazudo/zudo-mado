import { operators } from "../packages/contract/index.mjs";
import { writeFileSync } from "node:fs";
const cost = {
  fft: 32,
  field: 16,
  particle: 8,
  grain: 8,
  filter: 4,
  osc: 4,
  drum: 8,
};
const cap = {
  cv: 1,
  stereo: 2,
  midi: 4,
  send: 8,
  asset: 16,
  display: 32,
  encoder: 64,
  fft: 128,
};
const limit = {
  lane: 16,
  voice: 16,
  channel: 16,
  controller: 128,
  band: 8,
  stereoChannel: 2,
  parameter: -1,
  slot: -2,
  frames: -3,
  literal: -4,
  coefficient: -4,
  zero: 0,
};
const ops = operators.map(
  ({ name, opcode, modes, inputs, outputs, valueRole, valueModes }) => {
    const limits = modes.map((m) =>
      !valueModes || valueModes.includes(m) ? limit[valueRole] : 0,
    );
    return `{"${inputs}","${outputs}",${modes.length},${cost[name] ?? 1},${cap[name] ?? 0},{${limits}}}`;
  },
);
const table = (fn, n) =>
  Array.from(
    { length: n },
    (_, i) => Math.fround(fn(i)).toExponential(9) + "f",
  ).join(",\n");
// Radix-2 plan for the even/odd packed real FFT. All offsets are
// generated once, with no division or bit reversal in the butterfly loop.
const butterflies = [];
for (let half = 1; half < 512; half *= 2) {
  for (let base = 0; base < 512; base += 2 * half) {
    for (let j = 0; j < half; j++) {
      butterflies.push(`{${base + j},${base + j + half},${(j * 1024) / half}}`);
    }
  }
}
writeFileSync(
  process.argv[2] + `/operators.hpp`,
  `#pragma once
#include <stdint.h>
namespace mado {
enum Op { ${operators.map((o) => "op_" + o.name + "=" + o.opcode)} };
struct Spec{const char *in,*out;int modes,cost,cap,limit[10];};
inline constexpr Spec spec[]={{},${ops.join(",\n")}};
inline constexpr float wave[]={${table((i) => Math.sin((i * Math.PI) / 1024), 2049)}};
struct Butterfly {uint16_t a,b,t;};
inline constexpr Butterfly butterflies[]={${butterflies.join(",\n")}};
inline constexpr uint16_t reverse10[]={${Array.from({ length: 1024 }, (_, i) => parseInt(i.toString(2).padStart(10, "0").split("").reverse().join(""), 2)).join(",")}};
inline constexpr float hann[]={${table((i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 1023), 1024)}};
}`,
);
