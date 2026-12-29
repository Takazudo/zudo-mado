import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
mkdirSync(".build", { recursive: true });
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: "inherit" });
run(process.execPath, "--test", "tests/contracts/*.test.mjs");
run("python3", "tests/contracts/vectors.py");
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
run("node_modules/.bin/tsc");
run(process.execPath, "design/check.mjs");
