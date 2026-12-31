import { execFileSync } from "node:child_process";
import { syntheticSlot } from "./page-types.ts";
import { digest, pack, unpack } from "../../packages/contract/index.mjs";
import graph from "../../contracts/example.json" with { type: "json" };
import assert from "node:assert/strict";
import test from "node:test";
import { dispatch, route, ordered } from "../../packages/contract/routes.mjs";
import { local, mailbox } from "../../tools/local.mjs";
import { discover } from "../../tools/discover.mjs";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
test("local D1, private R2, no live mail", async () => {
  const mf = local();
  try {
    const db = await mf.getD1Database("DB"),
      bucket = await mf.getR2Bucket("PROGRAMS");
    assert.equal(await db.prepare("SELECT 24+24 AS value").first("value"), 48);
    await bucket.put("synthetic", "data");
    assert.equal(await (await bucket.get("synthetic")).text(), "data");
    const res = await mf.dispatchFetch("http://localhost/api/v1/programs");
    assert.equal(res.status, 503);
    assert.equal(
      (await mf.dispatchFetch("http://localhost/__fixture")).status,
      404,
    );
  } finally {
    await mf.dispose();
  }
  const mail = mailbox();
  await assert.rejects(mail.send("other@invalid.test", "123"), /MAIL_DISABLED/);
  await mail.send("a@example.test", "123");
  assert.equal(mail.take("a@example.test"), "123");
  assert.equal(mail.take("a@example.test"), undefined);
});
test("adapters and deterministic discovery", async () => {
  const api = dispatch({
    identity: () => new Response("session"),
    studio: () => new Response("studio"),
  });
  for (const [path, target] of [
    ["/api/v1/session", "session"],
    ["/studio", "studio"],
  ]) {
    const response = await api(new Request("https://example.test" + path), {
      DB: {},
      PROGRAMS: {},
    });
    assert.equal(await response.text(), target);
  }
  assert.equal(route("/api/v1/sessionX"), null);
  assert.equal(route("/__fixture"), null);
  assert.equal(route("/programs/user/demo/test"), "gallery");
  assert.throws(() => ordered([{ id: "a" }, { id: "a" }]), /ID/);
  const root = mkdtempSync(".build/discover-");
  try {
    for (const id of ["022", "003"]) {
      const dir = root + "/programs/p01/" + id;
      mkdirSync(dir, { recursive: true });
      writeFileSync(dir + "/manifest.json", JSON.stringify({ id }));
    }
    assert.deepEqual(
      discover(root).programs.map((x) => x.id),
      ["003", "022"],
    );
  } finally {
    rmSync(root, { recursive: true });
  }
});

test("Page accepts legacy adapters but requires an explicit signal at every call", () => {
  assert.doesNotThrow(() =>
    execFileSync(
      "node_modules/.bin/tsc",
      [
        "--ignoreConfig",
        "--strict",
        "--noEmit",
        "--target",
        "ES2023",
        "--module",
        "ESNext",
        "--moduleResolution",
        "Bundler",
        "--skipLibCheck",
        "tests/contracts/page-types.ts",
      ],
      { stdio: "inherit" },
    ),
  );
});

test(
  "synthetic Page handoff revokes a pending mount and waits for its late disposer",
  { timeout: 5000 },
  async () => {
    const navigate = syntheticSlot();
    const url = new URL("https://example.test/studio");
    const started = Promise.withResolvers();
    const finishMount = Promise.withResolvers();
    const disposing = Promise.withResolvers();
    const release = Promise.withResolvers();
    const log = [];
    const a = navigate(async (_root, _url, launch, signal) => {
      assert.equal(launch, undefined);
      started.resolve();
      await finishMount.promise;
      if (!signal.aborted) log.push("stale write");
      return async () => {
        log.push("dispose A");
        disposing.resolve();
        await release.promise;
        log.push("released A");
      };
    }, url);
    await started.promise;
    const b = navigate(async () => assert.fail("superseded mount B"), url);
    assert(a.signal.aborted);
    finishMount.resolve();
    await disposing.promise;
    const c = navigate(async () => {
      log.push("mounted C");
      return () => {
        log.push("released C");
      };
    }, url);
    assert(b.signal.aborted);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(log, ["dispose A"]);
    release.resolve();
    await Promise.all([a.mounted, b.mounted, c.mounted]);
    await navigate(async () => () => {}, url).mounted;
    assert.deepEqual(log, [
      "dispose A",
      "released A",
      "mounted C",
      "released C",
    ]);
  },
);

test(
  "synthetic Page handoff cannot reuse a resource after failed disposal",
  { timeout: 5000 },
  async () => {
    const url = new URL("https://example.test/");
    let attempts = 0;
    const fail = () => {
      attempts++;
      throw Error("release failed");
    };
    for (const dispose of [fail, async () => fail()]) {
      attempts = 0;
      const navigate = syntheticSlot();
      await navigate(async () => dispose, url).mounted;
      for (let i = 0; i < 2; i++)
        await assert.rejects(
          navigate(async () => assert.fail("unexpected reuse"), url).mounted,
          /release failed/,
        );
      assert.equal(attempts, 1);
    }

    // A page that never returns a disposer owns the partial acquisition.
    const navigate = syntheticSlot();
    const acquired = Promise.withResolvers();
    const close = Promise.withResolvers();
    const log = [];
    const mount = navigate(async (_root, _url, _launch, signal) => {
      acquired.resolve();
      try {
        await new Promise((resolve) =>
          signal.addEventListener("abort", resolve, { once: true }),
        );
        signal.throwIfAborted();
      } finally {
        await close.promise;
        log.push("closed");
      }
    }, url);
    const rejection = assert
      .rejects(mount.mounted, { name: "AbortError" })
      .then(() => log.push("rejected"));
    await acquired.promise;
    const blocked = navigate(async () => assert.fail("unexpected reuse"), url);
    const wait = assert.rejects(blocked.mounted, { name: "AbortError" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(log, []);
    close.resolve();
    await Promise.all([rejection, wait]);
    assert.deepEqual(log, ["closed", "rejected"]);
  },
);

test("direct program links select the adapter by pathname and isolate Launch bytes", async () => {
  const navigate = syntheticSlot();
  const bytes = await pack(graph);
  const { id, version } = graph.meta;
  const hash = (await digest(bytes)).toHex();
  const record = { id, version, bytes: bytes.length, digest: hash };
  // Synthetic authorized responses only. W owns history and network resolution.
  async function resolveLaunch(url, read) {
    const { meta, body, etag } = await read();
    const decoded = await unpack(body);
    for (const [key, field] of [
      ["id", "id"],
      ["v", "version"],
    ]) {
      assert.deepEqual(
        url.searchParams.getAll(key),
        [meta[field]],
        "URL identity",
      );
      assert.equal(decoded.meta[field], meta[field], "package identity");
    }
    assert.equal(body.length, meta.bytes, "size");
    assert.equal((await digest(body)).toHex(), meta.digest, "digest");
    assert.equal(etag, '"' + meta.digest + '"', "ETag");
    return {
      id: meta.id,
      version: meta.version,
      bytes: body,
      digest: meta.digest,
    };
  }
  const response = { meta: record, body: bytes, etag: '"' + hash + '"' };
  for (const target of ["studio", "device"]) {
    const url = new URL("https://example.test/" + target);
    url.searchParams.set("id", id);
    url.searchParams.set("v", version);
    const launch = await resolveLaunch(url, async () => response);
    assert.equal(route(url.pathname), target);
    assert.equal(route(url.pathname + url.search), null);
    await navigate(
      async (_root, snapshot, copy, signal) => {
        assert(!signal.aborted);
        assert.equal(snapshot.searchParams.get("id"), copy.id);
        assert.equal(snapshot.searchParams.get("v"), copy.version);
        assert.equal((await digest(copy.bytes)).toHex(), copy.digest);
        assert.deepEqual(await unpack(copy.bytes), graph);
        copy.bytes.fill(0);
        snapshot.search = "";
        return () => {};
      },
      url,
      launch,
    ).mounted;
    assert.equal(url.searchParams.get("id"), id);
    assert.equal((await digest(bytes)).toHex(), launch.digest);
    // The same URL can lose authorization on back/forward.
    await assert.rejects(
      resolveLaunch(new URL(url), async () => {
        throw Error("NOT_FOUND");
      }),
      /NOT_FOUND/,
    );
    for (const [change, error] of [
      [{ meta: { ...record, id: "001" } }, /URL identity/],
      [{ meta: { ...record, version: "1.0.1" } }, /URL identity/],
      [{ meta: { ...record, bytes: bytes.length - 1 } }, /size/],
      [{ meta: { ...record, digest: "0".repeat(64) } }, /digest/],
      [{ etag: hash }, /ETag/],
    ]) {
      await assert.rejects(
        resolveLaunch(url, async () => ({ ...response, ...change })),
        error,
      );
    }
    const other = new URL(url);
    other.searchParams.set("id", "001");
    await assert.rejects(
      resolveLaunch(other, async () => ({
        ...response,
        meta: { ...record, id: "001" },
      })),
      /package identity/,
    );
    url.searchParams.append("v", version);
    await assert.rejects(
      resolveLaunch(url, async () => response),
      /URL identity/,
    );
  }
});

test("community projections keep private identifiers out of the public types", async () => {
  const { default: ts } = await import("typescript");
  const file = ts.createSourceFile(
    "routes.ts",
    ts.sys.readFile("packages/contract/routes.ts"),
    ts.ScriptTarget.Latest,
  );
  function fields(name) {
    const declaration = file.statements.find(
      (s) => ts.isTypeAliasDeclaration(s) && s.name.text === name,
    );
    assert(declaration && ts.isTypeLiteralNode(declaration.type));
    return declaration.type.members
      .map((field) => {
        assert(ts.isPropertySignature(field) && !field.questionToken);
        return field.name.text;
      })
      .sort();
  }
  assert.deepEqual(fields("Session"), [
    "displayName",
    "expiresAt",
    "id",
    "moderator",
  ]);
  assert.deepEqual(fields("Version"), [
    "authorId",
    "bytes",
    "digest",
    "id",
    "license",
    "state",
    "version",
  ]);
});

const namespace = "p0123456789abcdef0123456789abcde";
const otherNamespace = "p0123456789abcdef0123456789abcdf";
const communityDigest =
  "11300bdfe22361a92cfa9e7ebb9444fd61792ca1a479a2f1c18914130da5387c";

function communityGraph(owner) {
  return { ...graph, meta: { ...graph.meta, id: `user/${owner}/monitor` } };
}

test("community namespaces preserve legacy V1 bytes and bind exact package IDs", async () => {
  for (const [source, length, hash] of [
    [
      graph,
      605,
      "7b453fd9d34028e5595571bb9f6b65e90294f05ad9e7cf31a5ec39f272e1ef97",
    ],
    [communityGraph(namespace), 630, communityDigest],
    [
      communityGraph(otherNamespace),
      630,
      "70b50dca54c8c6e01b7fc7842a4882c914e572b9c831fb53490d26cd1791e1e2",
    ],
  ]) {
    const bytes = await pack(source);
    assert.equal(bytes.length, length);
    assert.equal((await digest(bytes)).toHex(), hash);
    assert.deepEqual(await unpack(bytes), source);
    assert.equal(route("/programs/" + source.meta.id), "gallery");
  }
  await assert.rejects(pack(communityGraph(namespace + "0")), /FORMAT/);
});

// Synthetic public-link consumer for newly issued community IDs. G owns the
// actual rights decision. Neither the public DTO nor the caller can grant it.
test("community links reject invisible metadata, mismatched authors and stale bytes", async () => {
  const source = communityGraph(namespace);
  const { id, version, license } = source.meta;
  const file = await pack(source);
  const published = {
    id,
    version,
    license,
    authorId: namespace,
    bytes: file.length,
    digest: communityDigest,
    state: "published",
  };
  const origin = "https://example.test";
  const path = `/api/v1/programs/${encodeURIComponent(id)}/versions/${version}`;
  const self = "00000000-0000-4000-8000-000000000001";
  const internal = "00000000-0000-4000-8000-000000000002";
  const env = { DB: {}, PROGRAMS: {} };
  const strong = '"' + communityDigest + '"';
  let record = published;
  let body = file;
  let tag = strong;
  let visible = true;
  let byteRequests = 0;
  const api = dispatch({
    identity: () =>
      Response.json({
        id: self,
        displayName: "Example",
        moderator: false,
        expiresAt: "2030-01-01T00:00:00Z",
      }),
    "gallery-api": (req) => {
      const pathname = new URL(req.url).pathname;
      if (!visible) return new Response(null, { status: 404 });
      if (pathname === path) return Response.json(record);
      assert.equal(pathname, path + "/bytes");
      byteRequests++;
      return new Response(body, { headers: { ETag: tag } });
    },
  });
  const get = (suffix) => api(new Request(origin + suffix), env);
  const session = await (await get("/api/v1/session")).json();
  assert.equal(session.id, self);
  async function requireVisible(response, resource) {
    if (response.status === 200) return;
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("ETag"), null);
    assert.equal((await response.arrayBuffer()).byteLength, 0);
    throw new Error("hidden " + resource);
  }
  async function resolve(afterMetadata = () => {}) {
    const response = await get(path);
    await requireVisible(response, "metadata");
    const row = await response.json();
    assert.equal(row.state, "published", "visibility");
    assert.equal(row.id, id, "requested ID");
    assert.equal(row.version, version, "requested version");
    assert.equal(row.authorId, id.split("/")[1], "public namespace");
    afterMetadata();
    const data = await get(path + "/bytes");
    await requireVisible(data, "bytes");
    assert.equal(data.headers.get("ETag"), '"' + row.digest + '"', "ETag");
    const bytes = new Uint8Array(await data.arrayBuffer());
    assert.equal(bytes.length, row.bytes);
    assert.equal((await digest(bytes)).toHex(), row.digest, "digest");
    const { meta } = await unpack(bytes);
    assert.equal(meta.id, id, "decoded package ID");
    assert.equal(meta.version, version, "decoded package version");
    assert.equal(meta.license, row.license, "decoded package license");
    return bytes;
  }
  assert.deepEqual(await resolve(), file);
  for (const state of [
    "draft",
    "withdrawn",
    "removed",
    "deleted",
    "unknown",
    undefined,
  ]) {
    record = { ...published, state };
    await assert.rejects(resolve(), /visibility/);
  }
  for (const authorId of [session.id, internal, otherNamespace, undefined]) {
    record = { ...published, authorId };
    await assert.rejects(resolve(), /public namespace/);
  }
  assert.equal(byteRequests, 1);
  record = published;
  for (const invalid of [communityDigest, "W/" + strong, strong + ", " + strong]) {
    tag = invalid;
    await assert.rejects(resolve(), /ETag/);
  }
  tag = '"' + file.slice(-32).toHex() + '"';
  record = { ...published, digest: file.slice(-32).toHex() };
  await assert.rejects(resolve(), /digest/);

  // Keep the requested identity and license fixed. Match all transport
  // fields to the actual replacement so only the inner checks can reject it.
  async function serve(bytes) {
    body = bytes;
    const hash = (await digest(body)).toHex();
    record = { ...published, bytes: body.length, digest: hash };
    tag = '"' + hash + '"';
  }
  await serve(await pack(communityGraph(otherNamespace)));
  await assert.rejects(resolve(), {
    code: "ERR_ASSERTION",
    message: /^decoded package ID\b/,
  });

  const relicensed = communityGraph(namespace);
  relicensed.meta.license = "CC-BY-4.0";
  await serve(await pack(relicensed));
  await assert.rejects(resolve(), {
    code: "ERR_ASSERTION",
    message: /^decoded package license\b/,
  });

  const corrupt = file.slice();
  corrupt[corrupt.length - 1] ^= 1;
  await serve(corrupt);
  await assert.rejects(resolve(), { message: "DIGEST" });

  await serve(file);
  assert.deepEqual(await resolve(), file);
  // G withdraws access between the two reads. Reopening the same link must
  // resolve again, even when an earlier snapshot had a valid ETag.
  await assert.rejects(
    resolve(() => {
      visible = false;
    }),
    { message: "hidden bytes" },
  );
  await assert.rejects(resolve(), { message: "hidden metadata" });
});

// Contract model only. The fixed entries below are synthetic, never release data.
async function syntheticFactory(id = "001", version = "1.0.0") {
  const body = await pack({ ...graph, meta: { ...graph.meta, id, version } });
  const meta = Object.freeze({
    id,
    version,
    bytes: body.length,
    digest: (await digest(body)).toHex(),
  });
  return { meta, body };
}

async function offlineLaunch(
  url,
  catalog,
  signal,
  engine = "1.0.0",
  caps = 255,
) {
  signal.throwIfAborted();
  const [id] = url.searchParams.getAll("id");
  const [version] = url.searchParams.getAll("v");
  assert.deepEqual(url.searchParams.getAll("id"), [id], "URL identity");
  assert.deepEqual(url.searchParams.getAll("v"), [version], "URL identity");
  assert.match(id, /^(00[1-9]|010)$/, "offline scope");
  const matches = catalog.filter(
    ({ meta }) => meta.id === id && meta.version === version,
  );
  assert.equal(matches.length, 1, "catalog");
  const [{ meta, body }] = matches;
  assert(body instanceof Uint8Array, "missing bytes");
  assert(body.length === meta.bytes && body.length <= 65536, "size");
  const snapshot = new Uint8Array(body);
  const hash = (await digest(snapshot)).toHex();
  signal.throwIfAborted();
  assert.equal(hash, meta.digest, "digest");
  const decoded = await unpack(snapshot, engine, caps);
  signal.throwIfAborted();
  assert.equal(decoded.meta.id, id, "package identity");
  assert.equal(decoded.meta.version, version, "package identity");
  return { id, version, digest: hash, bytes: snapshot.slice() };
}

test("synthetic offline Launch pins both boundaries and isolates each navigation", async (t) => {
  const network = t.mock.method(globalThis, "fetch", () =>
    assert.fail("offline lookup attempted fetch"),
  );
  const catalog = await Promise.all(
    ["001", "010"].map((id) => syntheticFactory(id)),
  );
  for (const { meta, body } of catalog) {
    const url = new URL(
      "https://example.test/studio?id=" + meta.id + "&v=" + meta.version,
    );
    const signal = new AbortController().signal;
    const original = body.slice();
    const pending = offlineLaunch(url, catalog, signal);
    body.fill(0);
    const first = await pending;
    assert.deepEqual(first.bytes, original);
    assert.equal(first.digest, meta.digest);
    await assert.rejects(offlineLaunch(url, catalog, signal), /digest/);
    body.set(original);
    first.bytes.fill(0);
    url.pathname = "/device";
    const next = await offlineLaunch(url, catalog, signal);
    assert.deepEqual(next.bytes, original);
    assert.notEqual(next.bytes.buffer, body.buffer);
    assert.deepEqual(
      [next.id, next.version, next.digest],
      [meta.id, meta.version, meta.digest],
    );
  }
  assert.equal(network.mock.callCount(), 0);
});

test("synthetic offline Launch rejects ambiguous, missing, stale and incompatible input", async (t) => {
  const network = t.mock.method(globalThis, "fetch", () =>
    assert.fail("unexpected fallback"),
  );
  const entry = await syntheticFactory();
  const { meta, body } = entry;
  const url = new URL("https://example.test/device?id=001&v=1.0.0");
  const controller = new AbortController();
  const resolve = (catalog, target = url, ...args) =>
    offlineLaunch(target, catalog, controller.signal, ...args);
  for (const query of [
    "id=001",
    "v=1.0.0",
    "id=001&v=1.0.0&v=1.0.0",
    "id=001&id=001&v=1.0.0",
    "id=001&v=1.0.1",
    "id=001&v=1.0",
  ]) {
    await assert.rejects(
      resolve([entry], new URL("?" + query, url)),
      /URL identity|catalog/,
    );
  }
  for (const id of ["011", "user/example/monitor"]) {
    await assert.rejects(
      resolve(
        [await syntheticFactory(id)],
        new URL("?id=" + id + "&v=1.0.0", url),
      ),
      /offline scope/,
    );
  }
  await assert.rejects(resolve([]), /catalog/);
  await assert.rejects(resolve([entry, entry]), /catalog/);
  await assert.rejects(resolve([{ meta }]), /missing bytes/);
  await assert.rejects(resolve([{ meta, body: body.slice(1) }]), /size/);
  await assert.rejects(
    resolve([{ meta: { ...meta, bytes: 65537 }, body: new Uint8Array(65537) }]),
    /size/,
  );
  const altered = await pack({
    ...graph,
    meta: { ...graph.meta, id: meta.id, seed: 2 },
  });
  assert.equal(altered.length, body.length);
  await assert.rejects(resolve([{ meta, body: altered }]), /digest/);
  const corrupt = body.slice();
  corrupt[corrupt.length - 1] ^= 1;
  for (const [bytes, error] of [
    [corrupt, /DIGEST/],
    [(await syntheticFactory("002")).body, /package identity/],
    [(await syntheticFactory("001", "1.0.1")).body, /package identity/],
  ]) {
    const pinned = {
      ...meta,
      bytes: bytes.length,
      digest: (await digest(bytes)).toHex(),
    };
    await assert.rejects(resolve([{ meta: pinned, body: bytes }]), error);
  }
  await assert.rejects(resolve([entry], url, "2.0.0"), /VERSION/);
  await assert.rejects(resolve([entry], url, "1.0.0", 0), /CAPABILITY/);
  const pending = resolve([entry]);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(network.mock.callCount(), 0);
});
