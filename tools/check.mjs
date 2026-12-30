import { execFileSync } from "node:child_process";
import { inspect, verify } from "./verify-suite.mjs";
import suites from "./suites.json" with { type: "json" };
import assert from "node:assert/strict";
const [mode, base] = process.argv.slice(2);
const keys = Object.keys(suites);
assert.equal(keys.length, 26);
const owners = Object.entries(suites)
  .flatMap(([key, paths]) => paths.map((path) => ({ key, path })))
  .sort((a, b) => b.path.length - a.path.length);
function tracked(...args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(Boolean);
}
const paths = new Map(keys.map((key) => [key, []]));
function owner(file) {
  return owners.find(({ path }) => file === path || file.startsWith(path + "/"))
    ?.key;
}
for (const file of tracked(
  "ls-files",
  "-z",
  "--cached",
  "--others",
  "--exclude-standard",
)) {
  const key = owner(file);
  if (!key && ["present", "matrix", "all", "site-partial"].includes(mode))
    throw Error("Unassigned path " + file + " — request F mapping");
  if (key) paths.get(key).push(file);
}
function assembled() {
  const work = new Set(["F", ...keys.filter((k) => paths.get(k).length)]);
  if (base) {
    assert.match(base, /^[0-9a-f]{40}$/);
    for (const file of tracked(
      "diff",
      "--no-renames",
      "--name-only",
      "-z",
      base,
      "HEAD",
    )) {
      const key = owner(file);
      assert(key, "Unassigned path " + file + " — request F mapping");
      work.add(key);
    }
  }
  return keys.filter((key) => work.has(key));
}
const lanes = { "native-wasm": ["K"], arm: ["O", "E"] };
const partial = keys.filter((key) => !["H", "B", "O", "E", "J"].includes(key));
const plan =
  mode === "all"
    ? keys
    : mode === "site-partial"
      ? partial
      : mode === "present" || mode === "matrix"
        ? assembled()
        : [mode];
const lane = process.env.MADO_CI_LANE;
const jobs = [
  "assembled",
  ...Object.keys(lanes).filter((l) => lanes[l].some((k) => plan.includes(k))),
];
if (mode === "matrix") {
  for (const key of plan) inspect(key, paths.get(key));
  console.log(JSON.stringify(jobs));
} else {
  if (mode === "site-partial")
    console.log("PARTIAL SITE ONLY — excludes H B O E J");
  if (mode === "present" && lane)
    assert(jobs.includes(lane), "No work for lane " + lane);
  for (const key of plan) {
    try {
      const suite = inspect(key, paths.get(key));
      const target =
        Object.keys(lanes).find((l) => lanes[l].includes(key)) ?? "assembled";
      if (mode === "present" && lane && lane !== target) continue;
      await verify(key, suite);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
