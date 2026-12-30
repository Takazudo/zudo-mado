import { writeFileSync } from "node:fs";
import { pack, digest } from "../packages/contract/index.mjs";
import program from "../contracts/example.json" with { type: "json" };
const good = await pack(program),
  cyclic = good.slice(),
  future = good.slice();
future[4] = 2;
cyclic[good.length - 32 - 7 * 16 + 6] = 2;
cyclic.set(await digest(cyclic.subarray(0, -32)), cyclic.length - 32);
const cases = {
  OK: good,
  VERSION: future,
  CYCLE: cyclic,
  TRUNCATED: good.slice(0, -1),
};
const vectors = Object.entries(cases).map(([expect, data]) => ({
  expect,
  hex: data.toHex(),
}));
vectors.push({ expect: "SIZE", fill: 0, length: 65537 });
writeFileSync(
  "contracts/vectors.json",
  JSON.stringify(vectors, null, 2) + "\n",
);
