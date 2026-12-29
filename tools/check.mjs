import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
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
function assembled() {
  const files = tracked(
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
  );
  if (base) {
    assert.match(base, /^[0-9a-f]{40}$/);
    files.push(
      ...tracked("diff", "--no-renames", "--name-only", "-z", base, "HEAD"),
    );
  }
  const work = new Set(["F"]);
  for (const file of files) {
    const owner = owners.find(
      ({ path }) => file === path || file.startsWith(path + "/"),
    );
    assert(owner, "Unassigned path " + file + " — request F mapping");
    work.add(owner.key);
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
function entry(key) {
  assert(keys.includes(key), "Unknown suite " + key);
  const path = suites[key][0] + "/check.mjs";
  assert(
    lstatSync(path, { throwIfNoEntry: false })?.isFile(),
    "Missing suite " + key + " " + path,
  );
  return path;
}
if (mode === "matrix") {
  plan.forEach(entry);
  const jobs = [
    "assembled",
    ...Object.keys(lanes).filter((l) => lanes[l].some((k) => plan.includes(k))),
  ];
  console.log(JSON.stringify(jobs));
} else {
  if (mode === "site-partial")
    console.log("PARTIAL SITE ONLY — excludes H B O E J");
  let errors = 0;
  const lane = process.env.MADO_CI_LANE;
  assert(!lane || ["assembled", ...Object.keys(lanes)].includes(lane));
  for (const key of plan) {
    if (
      mode === "present" &&
      lane &&
      lane !==
        (Object.keys(lanes).find((l) => lanes[l].includes(key)) ?? "assembled")
    )
      continue;
    try {
      const path = entry(key);
      console.log("Running", key, path);
      const child = spawnSync(process.execPath, [path], { stdio: "inherit" });
      if (child.error) throw child.error;
      if (child.status !== 0)
        throw Error(key + " failed " + (child.signal ?? child.status));
    } catch (error) {
      console.error(error.message);
      errors++;
    }
  }
  if (errors) process.exitCode = 1;
}
