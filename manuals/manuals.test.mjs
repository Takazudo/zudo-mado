import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { resolve } from "node:path";
import { compare } from "./navigation.mjs";

function pnpm(...args) {
  const run = spawnSync("corepack", ["pnpm", ...args], {
    cwd: "manuals",
    stdio: "inherit",
    env: { ...process.env, NODE_TEST_CONTEXT: undefined },
  });
  assert.equal(run.status, 0, args.join(" "));
}

test("frozen documentation workspace, evidence and generated drift", () => {
  pnpm("install", "--frozen-lockfile");
  pnpm("circuit:doctor");
  pnpm("circuit:check");
  pnpm("check");
});
test("reject a false BOM count and unowned publication source", (t) => {
  mkdirSync(".build", { recursive: true });
  const dir = resolve(mkdtempSync(".build/d-bad-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of [".claude", "circuit", "circuit.config.ts"])
    cpSync("manuals/" + name, dir + "/" + name, { recursive: true });
  symlinkSync(resolve("manuals/node_modules"), dir + "/node_modules", "dir");
  const path =
    dir + "/.claude/skills/component-spec-audit/references/inventory.json";
  const inventory = JSON.parse(readFileSync(path));
  inventory.assertions.orderable_lines++;
  writeFileSync(path, JSON.stringify(inventory));
  const run = spawnSync(
    resolve("manuals/node_modules/.bin/zudo-circuit-doc"),
    ["validate"],
    { cwd: dir, encoding: "utf8" },
  );
  console.log("Expected rejection:", run.stdout, run.stderr);
  assert.equal(run.status, 1);
  assert.match(run.stdout + run.stderr, /orderable line count differs/);
  inventory.assertions.orderable_lines--;
  writeFileSync(path, JSON.stringify(inventory));
  const file = dir + "/circuit/publication/selection.json";
  const selection = JSON.parse(readFileSync(file));
  selection.sourceIds.push("MISSING");
  writeFileSync(file, JSON.stringify(selection));
  const bad = spawnSync(
    resolve("manuals/node_modules/.bin/zudo-circuit-doc"),
    ["generate"],
    { cwd: dir, encoding: "utf8" },
  );
  console.log("Expected rejection:", bad.stdout, bad.stderr);
  assert.ok(bad.status > 0);
  assert.match(
    bad.stdout + bad.stderr,
    /STALE_SELECTION[\s\S]*missingSources:[\s\S]*MISSING/,
  );
});
test("static output, published assets and strict links", () => {
  pnpm("circuit:generate");
  pnpm("build");
  pnpm("check:site");
  const root = "manuals/doc/dist/";
  for (const path of [
    "",
    "docs/components",
    "docs/hardware",
    "docs/verification",
    "docs/simulator",
    "docs/sdk",
    "docs/guide",
  ])
    assert.ok(existsSync(root + path + "/index.html"), path);
  assert.ok(!existsSync(root + "docs/claude"));
  assert.match(
    readFileSync(root + "docs/verification/index.html", "utf8"),
    /https:\/\/zudo-mado-doc\.zudolab\.dev\/docs\/verification/,
  );
});
test("Japanese Graphite routes, evidence, touch and model stage", compare);
