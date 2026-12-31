import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import test from "node:test";
import "./graph.test.mjs";
import "./transport.test.mjs";
import "./adapters.test.mjs";
import "./gate.test.mjs";
import "./w-visual-evidence.test.mjs";

mkdirSync(".build", { recursive: true });
const run = (cmd, ...args) =>
  execFileSync(cmd, args, {
    stdio: "inherit",
    env: { ...process.env, NODE_TEST_CONTEXT: undefined },
  });
test("independent Python vectors", () =>
  run("python3", "tests/contracts/vectors.py"));
test("native layout", () => {
  run(
    "g++",
    "-std=c++17",
    "-Werror",
    "-Wall",
    "tests/contracts/layout.cpp",
    "-o",
    ".build/layout",
  );
  run(".build/layout");
});
test("strict TypeScript", () => run("node_modules/.bin/tsc"));
test("built fixture in Chromium", () =>
  run(process.execPath, "design/check.mjs"));
