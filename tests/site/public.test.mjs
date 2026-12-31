import test from "node:test";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { resolve } from "node:path";
import { bundle, serve } from "../../apps/site/build.mjs";
import { resolveLaunch } from "../../apps/site/launch.ts";
import { pack, digest } from "../../packages/contract/index.mjs";
import example from "../../contracts/example.json" with { type: "json" };

test("public gallery: deny nonpublished or absent state before reading bytes", async (t) => {
  const bytes = await pack(example);
  const record = {
    id: example.meta.id,
    authorId: "example",
    license: example.meta.license,
    version: example.meta.version,
    bytes: bytes.length,
    digest: (await digest(bytes)).toHex(),
  };
  let state,
    reads = 0;
  t.mock.method(globalThis, "fetch", async (path) => {
    if (path.endsWith("/bytes")) {
      reads++;
      return new Response(bytes, {
        headers: {
          "Content-Type": "application/octet-stream",
          etag: '"' + record.digest + '"',
        },
      });
    }
    return Response.json({ ...record, state });
  });
  for (const route of ["studio", "device"]) {
    const url = new URL(
      "http://127.0.0.1/" + route + "?id=user%2Fexample%2Fmonitor&v=1.0.0",
    );
    const launch = () => resolveLaunch(url, new AbortController().signal);
    state = "published";
    assert.deepEqual((await launch()).bytes, bytes);
    const before = reads;
    for (state of ["withdrawn", "removed", "draft", undefined, null, ""]) {
      await assert.rejects(launch());
      assert.equal(reads, before);
    }
  }
  assert.equal(reads, 2);
});

test("pin-only MIME, static shell allowlist and cache exclusions", async (t) => {
  mkdirSync(".build", { recursive: true });
  const dir = mkdtempSync(resolve(".build/private-check-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const extras = [
    "/assets/private.js",
    "/assets/uploads.js",
    "/assets/session.js",
    "/assets/fixture.js",
    "/assets/local.js",
    "/assets/other.mjs",
    "/assets/other.mado",
    "/assets/other.wasm",
  ];
  await bundle(dir, [
    {
      name: "inert-extra",
      writeBundle() {
        for (const p of extras) writeFileSync(dir + p, "inert");
      },
    },
  ]);
  const mime = {
    "/core.wasm": "application/wasm",
    "/assets/probe.mado": "application/octet-stream",
    "/assets/probe.mjs": "text/javascript",
  };
  const pins = Object.keys(mime).map((path) => {
    const content = "inert " + path;
    writeFileSync(dir + path, content);
    return { path, digest: createHash("sha256").update(content).digest("hex") };
  });
  await assert.rejects(
    serve(dir, 0, [{ ...pins[0], digest: "0".repeat(64) }]),
    /digest mismatch/,
  );
  await assert.rejects(serve(dir, 0, [pins[0], pins[0]]), /Invalid public pin/);
  await assert.rejects(
    serve(dir, 0, [{ ...pins[0], path: "/assets/../core.wasm" }]),
    /Invalid public pin/,
  );
  symlinkSync(dir + "/assets/probe.mjs", dir + "/assets/link.mjs");
  await assert.rejects(
    serve(dir, 0, [{ ...pins[2], path: "/assets/link.mjs" }]),
    /Invalid public file/,
  );
  const paths = JSON.parse(
    readFileSync(dir + "/sw.js", "utf8").match(/const files = (\[.*?\]);/)[1],
  );
  assert(
    paths.includes("/index.html") &&
      paths.some((p) => p.endsWith(".js")) &&
      paths.some((p) => p.endsWith(".css")) &&
      paths.some((p) => p.endsWith(".woff2")),
  );
  const denied = [
    ...extras,
    "/api/v1/session",
    "/api/v1/auth/login",
    "/private",
    "/local",
    "/uploads/data.mado",
    "/__fixture/",
    "/assets/link.mjs",
  ];
  for (const path of [...denied, ...Object.keys(mime), "/account", "/publish"])
    assert(!paths.includes(path));
  // Exercise the generated worker with a synthetic cache and no external requests.
  const handlers = {},
    lookups = [];
  runInNewContext(readFileSync(dir + "/sw.js", "utf8"), {
    self: {
      addEventListener(name, fn) {
        handlers[name] = fn;
      },
    },
    URL,
    location: new URL("http://127.0.0.1"),
    caches: {
      open: async () => ({
        match: async (key) => {
          lookups.push(key);
          return "shell";
        },
      }),
    },
  });
  async function dispatch(path, headers = {}) {
    let result;
    handlers.fetch({
      request: {
        url: "http://127.0.0.1" + path,
        mode: "navigate",
        method: "GET",
        headers: new Headers(headers),
      },
      respondWith(p) {
        result = p;
      },
    });
    return result;
  }
  for (const path of [...denied, ...Object.keys(mime), "/account", "/publish"])
    assert.equal(await dispatch(path), undefined);
  assert.equal(
    await dispatch("/studio", { authorization: "synthetic" }),
    undefined,
  );
  assert.deepEqual(lookups, []);
  assert.equal(
    await dispatch("/studio?id=user%2Fexample%2Fmonitor&v=1.0.0"),
    "shell",
  );
  assert.deepEqual(lookups, ["/index.html"]);
  for (const approved of [[], pins]) {
    const server = await serve(dir, 0, approved);
    const origin = "http://127.0.0.1:" + server.address().port;
    try {
      for (const path of [
        "/studio",
        "/device",
        "/account",
        "/publish",
        "/sw.js",
        ...paths,
      ]) {
        const response = await fetch(origin + path);
        assert.equal(response.status, 200, path);
        await response.arrayBuffer();
      }
      for (const path of denied)
        assert.equal((await fetch(origin + path)).status, 404, path);
      for (const [path, type] of Object.entries(mime)) {
        if (approved.length) writeFileSync(dir + path, "changed after startup");
        const res = await fetch(origin + path);
        assert.equal(res.status, approved.length ? 200 : 404);
        if (approved.length) {
          assert.equal(res.headers.get("content-type"), type);
          assert.equal(res.headers.get("cache-control"), "no-store");
          assert.equal(await res.text(), "inert " + path);
        }
      }
    } finally {
      server.close();
    }
  }
  await bundle(dir, [
    {
      name: "synthetic-only",
      transform(code, id) {
        if (id.endsWith("/apps/site/entry.ts"))
          return 'import "../../tests/site/synthetic.ts"';
      },
    },
  ]);
  assert.match(readFileSync(dir + "/sw.js", "utf8"), /const files = \[\];/);
});

test("public gallery: both routes require binary Content-Type before reading even with valid ETag", async (t) => {
  const bytes = await pack(example);
  const record = {
    id: example.meta.id,
    authorId: "example",
    license: example.meta.license,
    version: example.meta.version,
    bytes: bytes.length,
    digest: (await digest(bytes)).toHex(),
    state: "published",
  };
  let type, response;
  t.mock.method(globalThis, "fetch", async (path) => {
    if (!path.endsWith("/bytes")) return Response.json(record);
    const headers = new Headers({ ETag: '"' + record.digest + '"' });
    if (type !== undefined) headers.set("Content-Type", type);
    return (response = new Response(bytes, { headers }));
  });
  const failures = [];
  for (const route of ["studio", "device"]) {
    const url = new URL(
      "http://127.0.0.1/" + route + "?id=user%2Fexample%2Fmonitor&v=1.0.0",
    );
    const launch = () => resolveLaunch(url, new AbortController().signal);
    for (type of [
      undefined,
      "text/plain",
      "application/json",
      "application/octet-stream-extra",
      "application/octet-stream, text/plain",
    ]) {
      response = undefined;
      const result = await launch().then(
        () => "accepted",
        () => "rejected",
      );
      assert.equal(response.headers.get("etag"), '"' + record.digest + '"');
      console.log(
        route,
        type ?? "missing",
        result,
        "bodyUsed",
        response.bodyUsed,
      );
      if (result !== "rejected" || response.bodyUsed)
        failures.push([route, type]);
    }
    for (type of ["application/octet-stream", "Application/Octet-Stream"]) {
      assert.deepEqual((await launch()).bytes, bytes);
      assert(response.bodyUsed);
    }
  }
  assert.deepEqual(failures, []);
});
