import { execFileSync, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import config from "../../deploy/cloudflare.config.ts";
import { compile } from "../../sdk/index.mjs";
import { example } from "../../sdk/example.mjs";
import { bundle } from "../../apps/site/build.mjs";
import {
  admit,
  inventory,
  hash,
  demo,
  checkShell,
} from "../../deploy/static.mjs";
import { stage, destination, output, dryRun } from "../../deploy/package.mjs";

const origin = "https://zudo-mado.zudolab.dev";
const head = "a".repeat(40);
function setup(t) {
  mkdirSync(".build", { recursive: true });
  const tmp = mkdtempSync(resolve(".build/l-test-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const dir = tmp + "/site";
  mkdirSync(dir + "/assets", { recursive: true });
  for (const path of [
    "index.html",
    "sw.js",
    "manifest.webmanifest",
    "core.wasm",
    "assets/index-abcd1234.js",
    "assets/studio-worker.mjs",
    "assets/studio-output.mjs",
    "assets/studio-lantern.mado",
    "NOTICE.txt",
    "192.png",
    "512.png",
  ]) {
    writeFileSync(dir + "/" + path, path);
  }
  return { dir, root: tmp + "/release" };
}

test("a failed W command cannot publish even if it leaves site output behind", (t) => {
  const { dir } = setup(t);
  const cwd = resolve(dir, "..");
  mkdirSync(cwd + "/apps/site", { recursive: true });
  writeFileSync(
    cwd + "/apps/site/build.mjs",
    `
    import { mkdirSync, writeFileSync } from "node:fs";
    mkdirSync(".build/site", {recursive:true});
    writeFileSync(".build/site/index.html","incomplete");
    process.exitCode=9;
  `,
  );
  const run = () =>
    spawnSync(process.execPath, [resolve("deploy/package.mjs")], {
      cwd,
      encoding: "utf8",
    });
  const first = run();
  assert.equal(first.status, 1);
  assert.match(first.stderr, /Command failed: .*apps\/site\/build.mjs/);
  const retry = run();
  assert.equal(retry.status, 1);
  assert.match(retry.stderr, /clean build directory required/);
  assert(!existsSync(cwd + "/.build/mado-release"));
});

test("W's generated shell version covers its deployed bytes and excludes Studio runtime", async (t) => {
  const { dir } = setup(t);
  await bundle(dir);
  const paths = inventory(dir).map((f) => f.path);
  checkShell(dir, paths);
  const sw = readFileSync(dir + "/sw.js", "utf8");
  assert.doesNotMatch(sw, /core\.wasm|studio-(worker|output|lantern)\./);
  writeFileSync(dir + "/index.html", "changed");
  assert.throws(() => checkShell(dir, paths), /stale/);
});

test("the allowed Studio example matches the SDK output", async () => {
  const bytes = await compile(example());
  assert.equal(bytes.length, 1372);
  assert.equal(hash(bytes), demo);
});

test("cannot admit a failed or incomplete build, changed inventory or unlisted files", (t) => {
  const { dir } = setup(t);
  const files = inventory(dir);
  assert.throws(() => admit(dir, files), /unreferenced entry/);
  for (const file of [
    "core.wasm",
    "assets/studio-worker.mjs",
    "assets/studio-output.mjs",
    "assets/studio-lantern.mado",
    "NOTICE.txt",
    "sw.js",
  ]) {
    rmSync(dir + "/" + file);
    assert.throws(() => admit(dir, inventory(dir)), /missing/);
    writeFileSync(dir + "/" + file, file);
  }
  writeFileSync(dir + "/sw.js", "changed");
  assert.throws(() => admit(dir, files), /inventory/);
  writeFileSync(dir + "/private.map", "no");
  assert.throws(() => admit(dir, inventory(dir)), /unexpected/);
  symlinkSync("sw.js", dir + "/test.js");
  assert.throws(() => inventory(dir), /invalid output/);
});

test("packaged Static Assets serve only known pages and revalidate mutable files", async (t) => {
  const { dir, root } = setup(t);
  const files = inventory(dir);
  stage(root, dir, files, head);
  const worker = root + "/" + destination;
  const data = JSON.parse(readFileSync(worker + "/worker.config.json"));
  assert.deepEqual(
    JSON.parse(readFileSync(root + "/" + output + "/config.json")),
    { buildContext: { mode: "production", isPreview: false } },
  );
  assert.deepEqual(config.worker, {
    name: "zudo-mado",
    compatibilityDate: "2026-12-17",
    workersDev: false,
    previewUrls: false,
    domains: [
      { hostname: new URL(origin).hostname, production: true, previews: false },
    ],
    env: { ASSETS: { type: "assets" } },
    assets: { htmlHandling: "none", notFoundHandling: "none" },
  });
  const { manifest, ...settings } = data;
  assert.deepEqual(settings, config.worker);
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      host: "127.0.0.1",
      port: 0,
      cf: false,
      workers: [
        {
          name: data.name,
          compatibilityDate: data.compatibilityDate,
          modules: [manifest.mainModule, "routes.mjs"].map((file) => ({
            type: "ESModule",
            path: worker + "/bundle/" + file,
          })),
          assets: {
            directory: worker + "/assets",
            binding: "ASSETS",
            routerConfig: { has_user_worker: true },
            assetConfig: {
              html_handling: data.assets.htmlHandling,
              not_found_handling: data.assets.notFoundHandling,
            },
          },
        },
      ],
    }),
  );
  try {
    for (const path of [
      "/",
      "/studio",
      "/studio?demo=lantern",
      "/programs",
      "/programs/001",
      "/programs/user/test/patch",
      "/device",
      "/publish",
      "/account",
    ]) {
      const r = await mf.dispatchFetch(origin + path);
      assert.equal(r.status, 200, path);
      assert.equal(await r.text(), "index.html", path);
      assert.match(r.headers.get("content-type"), /^text\/html/);
      assert.equal(r.headers.get("cache-control"), "no-store");
      assert.equal(
        (await mf.dispatchFetch(origin + path, { method: "HEAD" })).status,
        200,
      );
    }
    for (const path of [
      "/api",
      "/api/v1/session",
      "/api/v1/programs",
      "/studio/",
      "/other",
      "/assets/missing.js",
      "/programs/bad.js",
      "/programs/user/x",
      "/__fixture/",
      "/apps/studio/author.mjs",
      "/lantern.mado",
      "/_headers",
      "/site-inventory.json",
    ]) {
      const r = await mf.dispatchFetch(origin + path);
      assert.equal(r.status, 404, path);
      assert.doesNotMatch(r.headers.get("content-type") ?? "", /html/);
    }
    for (const url of [
      "http://zudo-mado.zudolab.dev/studio",
      "https://other.example/studio",
    ])
      assert.equal((await mf.dispatchFetch(url)).status, 404);
    assert.notEqual(
      (await mf.dispatchFetch(origin + "/studio", { method: "POST" })).status,
      200,
    );
    for (const [path, type] of [
      ["/sw.js", "text/javascript"],
      ["/core.wasm", "application/wasm"],
      ["/assets/studio-worker.mjs", "text/javascript"],
      ["/assets/studio-output.mjs", "text/javascript"],
      ["/assets/studio-lantern.mado", "application/octet-stream"],
      ["/version.json", "application/json"],
    ]) {
      const r = await mf.dispatchFetch(origin + path);
      assert.equal(r.status, 200, path);
      assert.equal(r.headers.get("content-type")?.split(";")[0], type, path);
      assert.equal(r.headers.get("cache-control"), "no-store", path);
      assert.equal(r.headers.get("x-content-type-options"), "nosniff");
      assert.match(r.headers.get("strict-transport-security"), /max-age=/);
      if (path === "/version.json")
        assert.deepEqual(await r.json(), {
          commit: head,
          inventory: hash(JSON.stringify(files)),
        });
    }
    const immutable = await mf.dispatchFetch(
      origin + "/assets/index-abcd1234.js",
    );
    assert.match(immutable.headers.get("cache-control"), /immutable/);
  } finally {
    await mf.dispose();
  }
});

test("pinned Cloudflare CLI accepts the packaged routing fixture without credentials", (t) => {
  const { dir, root } = setup(t);
  stage(root, dir, inventory(dir), head);
  const tools = root + "/tools";
  execFileSync(
    "npm",
    [
      "install",
      "--prefix",
      tools,
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-save",
      "cf@1.1.0",
    ],
    { stdio: "inherit", timeout: 120000 },
  );
  dryRun(root, tools + "/node_modules/.bin/cf");
});
