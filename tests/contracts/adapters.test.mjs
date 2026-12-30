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
