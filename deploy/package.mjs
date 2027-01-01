import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { createEngine } from "../sdk/index.mjs";
import config from "./cloudflare.config.ts";
import { admit, hash, headers, inventory } from "./static.mjs";

export const output = ".cloudflare/output/v1";
export const destination = output + "/workers/default";

function json(path, value) {
  writeFileSync(path, JSON.stringify(value) + "\n", { flag: "wx" });
}

// cf Build Output v1, one static assets binding and a page fallback module.
export function stage(root, dir, files, commit) {
  assert.match(commit, /^[0-9a-f]{40}$/);
  const worker = root + "/" + destination;
  const assets = worker + "/assets";
  mkdirSync(root);
  mkdirSync(worker + "/bundle", { recursive: true });
  cpSync(dir, assets, { recursive: true });
  assert.deepEqual(inventory(assets), files);
  writeFileSync(assets + "/_headers", headers(), { flag: "wx" });
  json(assets + "/version.json", {
    commit,
    inventory: hash(JSON.stringify(files)),
  });
  copyFileSync("deploy/worker.mjs", worker + "/bundle/worker.mjs");
  copyFileSync("packages/contract/routes.mjs", worker + "/bundle/routes.mjs");
  json(root + "/" + output + "/config.json", {
    buildContext: { mode: "production", isPreview: false },
  });
  json(worker + "/worker.config.json", {
    ...config.worker,
    manifest: {
      type: "complete",
      mainModule: "worker.mjs",
      modules: {
        "worker.mjs": { type: "esm" },
        "routes.mjs": { type: "esm" },
      },
    },
  });
}

export function dryRun(root, cli) {
  execFileSync(
    resolve(cli),
    [
      "deploy",
      "--prebuilt",
      "--mode",
      "production",
      "--dry-run",
      "--no-provision",
    ],
    {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: resolve(root), CI: "true" },
      stdio: "inherit",
      timeout: 300000,
    },
  );
}

if (import.meta.main) {
  const root = resolve(".build/mado-release");
  const dir = resolve(".build/site");
  const manifest = dir + "-inventory.json";
  assert(
    !existsSync(root) && !existsSync(dir) && !existsSync(manifest),
    "clean build directory required",
  );
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  if (process.env.GITHUB_ACTIONS) assert.equal(head, process.env.GITHUB_SHA);
  execFileSync(process.execPath, ["apps/site/build.mjs"], { stdio: "inherit" });
  const files = admit(dir, JSON.parse(readFileSync(manifest)));
  const engine = await createEngine(
    readFileSync(dir + "/core.wasm"),
    readFileSync(dir + "/assets/studio-lantern.mado"),
  );
  assert.equal(engine.meta.id, "user/example/lantern");
  assert.equal(engine.meta.version, "1.0.0");
  stage(root, dir, files, head);
  dryRun(root, process.argv[2]);
  console.log(
    "Checked",
    head,
    files.length,
    "site files",
    hash(JSON.stringify(files)),
  );
}
