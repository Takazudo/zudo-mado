import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { inspect, verify, ioFiles } from "./verify-suite.mjs";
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
  if (
    !key &&
    ["present", "matrix", "all", "site-partial", "H-contract"].includes(mode)
  )
    throw Error("Unassigned path " + file + " — request F mapping");
  if (key) paths.get(key).push(file);
}
// H-contract is a scoped check, never a writer key. Use the same admission
// for planning, execution and an explicit request. Only CI supplies BASE.
function previous() {
  if (base !== undefined) {
    assert.match(base, /^[0-9a-f]{40}$/);
    return base;
  }
  const parent = spawnSync(
    "git",
    ["rev-parse", "--verify", "--quiet", "HEAD^1"],
    { encoding: "utf8" },
  );
  if (parent.error) throw parent.error;
  assert([0, 1].includes(parent.status), "Cannot resolve local parent");
  return parent.stdout.trim();
}

function admitIO(before, changed) {
  const expected = Object.keys(ioFiles).sort();
  assert.deepEqual(
    [...paths.get("H")].sort(),
    expected,
    "H-contract path set differs",
  );
  assert(before, "H-contract requires a comparison base");
  const entries = (rev) =>
    tracked("ls-tree", "-rz", rev, "--", "hardware")
      .filter((row) => owner(row.slice(row.indexOf("\t") + 1)) === "H")
      .sort();
  const pinned = expected
    .map((path) => "100644 blob " + ioFiles[path] + "\t" + path)
    .sort();
  const prior = entries(before);
  if (prior.length) {
    assert.deepEqual(prior, pinned, "Cannot downgrade or replace H");
  } else {
    assert.deepEqual(
      [...changed].sort(),
      expected,
      "Initial H-contract must be an isolated addition",
    );
    assert(
      !tracked("status", "--porcelain=v1", "-z", "--untracked-files=all")
        .length,
      "Dirty H-contract addition",
    );
  }
  assert.deepEqual(entries("HEAD"), pinned, "H-contract commit differs");
  // Check the index independently and hash the actual input bytes without
  // Git filters. A cached path can be deleted or replaced in the worktree.
  const staged = tracked("ls-files", "--stage", "-z", "--", ...expected).sort();
  assert.deepEqual(
    staged,
    expected.map((path) => "100644 " + ioFiles[path] + " 0\t" + path).sort(),
    "H-contract index differs",
  );
  for (const path of expected) {
    const stat = lstatSync(path);
    assert(
      stat.isFile() &&
        !(stat.mode & 0o111) &&
        realpathSync(path) === resolve(path),
      "Invalid H-contract mode or link " + path,
    );
  }
  const blobs = execFileSync(
    "git",
    ["hash-object", "--no-filters", "--", ...expected],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n");
  assert.deepEqual(
    blobs,
    expected.map((path) => ioFiles[path]),
    "H-contract worktree differs",
  );
  paths.set("H-contract", paths.get("H"));
}

function assembled() {
  const work = new Set(["F", ...keys.filter((k) => paths.get(k).length)]);
  const before = previous();
  const changed = before
    ? tracked("diff", "--no-renames", "--name-only", "-z", before, "HEAD")
    : [];
  for (const file of changed) {
    const key = owner(file);
    // Without an explicit base only H needs the local history guard.
    if (base === undefined && key !== "H") continue;
    assert(key, "Unassigned path " + file + " — request F mapping");
    work.add(key);
  }
  // Include staged deletions even when the last commit did not touch H.
  if (
    before &&
    tracked("ls-tree", "-rz", "--name-only", "HEAD", "--", "hardware").some(
      (file) => owner(file) === "H",
    )
  )
    work.add("H");
  const io =
    mode === "H-contract" ||
    (work.has("H") && !paths.get("H").includes("hardware/check.mjs"));
  if (io) admitIO(before, changed);
  if (mode === "H-contract") return ["H-contract"];
  return keys
    .filter((key) => work.has(key))
    .map((key) => (io && key === "H" ? "H-contract" : key));
}
const lanes = { "native-wasm": ["K"], arm: ["O", "E"] };
const partial = keys.filter((key) => !["H", "B", "O", "E", "J"].includes(key));
const plan =
  mode === "all"
    ? keys
    : mode === "site-partial"
      ? partial
      : mode === "present" || mode === "matrix" || mode === "H-contract"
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
