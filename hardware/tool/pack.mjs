import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  copyFileSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import pin from "./rounds/001/baseline.json" with { type: "json" };

export const digest = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
export const json = (path) => JSON.parse(readFileSync(path));
export function pack() {
  // npm pack includes mode bits from both the checkout and the staging area.
  const mask = process.umask(0o077);
  try {
    return build();
  } finally {
    process.umask(mask);
  }
}

function build() {
  mkdirSync(".build", { recursive: true });
  const work = resolve(mkdtempSync(".build/H-")),
    runtime = work + "/runtime",
    source = work + "/source",
    archives = work + "/packs",
    consumer = archives + "/consumer",
    stack = consumer + "/stack";
  console.log("Round directory", work);
  const env = {
    ...process.env,
    NODE_TEST_CONTEXT: undefined,
    TMPDIR: work,
    npm_config_audit: "false",
    npm_config_fund: "false",
  };
  const run = (cwd, cmd, ...args) =>
    execFileSync(cmd, args, {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    }).trim();
  mkdirSync(runtime);
  for (const f of ["package.json", "package-lock.json"])
    copyFileSync("hardware/tool/runtime/" + f, runtime + "/" + f);
  run(runtime, "npm", "ci", "--ignore-scripts");
  env.PATH = [
    runtime + "/node_modules/node-linux-x64/bin",
    runtime + "/node_modules/.bin",
    env.PATH,
  ].join(":");
  assert.equal(run(work, "node", "-v"), pin.node);
  assert.equal(run(work, "npm", "-v"), pin.npm);
  run(work, "git", "init", "-q", source);
  run(
    source,
    "git",
    "fetch",
    "--depth=1",
    "https://github.com/Takazudo/zudo-pcb-gen.git",
    pin.upstream,
  );
  run(source, "git", "checkout", "--quiet", "--detach", "FETCH_HEAD");
  assert.equal(run(source, "git", "rev-parse", "HEAD"), pin.upstream);
  run(source, "npm", "ci", "--ignore-scripts");
  run(source, "node", "tools/pack-project.mjs", archives);
  for (const [archive, hash] of Object.entries(pin.archives))
    assert.equal(digest(archives + "/" + archive), hash, archive);
  mkdirSync(consumer);
  writeFileSync(
    consumer + "/package.json",
    JSON.stringify({
      private: true,
      dependencies: {
        "@takazudo/create-zudo-pcb-gen":
          "file:../takazudo-create-zudo-pcb-gen-0.0.0.tgz",
      },
    }),
  );
  function install(dir, name) {
    copyFileSync(
      "hardware/tool/rounds/001/" + name + "-lock.json",
      dir + "/package-lock.json",
    );
    run(dir, "npm", "ci", "--offline", "--ignore-scripts");
  }
  install(consumer, "initializer");
  run(
    consumer,
    "node_modules/.bin/create-zudo-pcb-gen",
    "stack",
    "--packages",
    archives,
    "--two-board",
  );
  install(stack, "stack");
  for (const args of [["validate"], ["validate", "--", "--strict"], ["build"]])
    console.log(run(stack, "npm", "run", ...args));
  const dist = stack + "/dist/";
  assert.equal(digest(dist + "assets.json"), pin.assets);
  const assets = json(dist + "assets.json");
  for (const [file, entry] of Object.entries(assets.assets))
    assert.equal(digest(dist + file), entry.sha256, file);
  assert.equal(digest(dist + "view.json"), pin.view);
  assert.equal(json(dist + "view.json").revision.manifest, pin.manifest);
  console.log("Stock synthetic view", pin.view);
  return { stack, work, env };
}
if (import.meta.main) pack();
