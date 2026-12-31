import test from "node:test";
import assert from "node:assert/strict";
import { pack, digest } from "../../packages/contract/index.mjs";
import example from "../../contracts/example.json" with { type: "json" };
import { resolveLaunch } from "../../apps/site/launch.ts";
const signal = new AbortController().signal;
const link = (q) => new URL("http://localhost/studio?" + q);
async function sample(id) {
  const program = structuredClone(example);
  program.meta.id = id;
  const bytes = await pack(program);
  return {
    id,
    version: "1.0.0",
    digest: (await digest(bytes)).toHex(),
    bytes: bytes.length,
    read: () => bytes,
  };
}
test("strict pair, local snapshot and failure without fallback", async (t) => {
  const network = t.mock.method(globalThis, "fetch", () => {
    throw Error("network");
  });
  assert.equal(await resolveLaunch(link(""), signal), undefined);
  const entry = await sample("001");
  for (const query of [
    "id=001",
    "v=1.0.0",
    "id=001&v=01.0.0",
    "id=001&id=001&v=1.0.0",
    "id=001&v=1.0.0&v=1.0.0",
    "id=101&v=1.0.0",
    "id=010&v=1.0.0",
    "id=001&v=1.0.1",
  ]) {
    await assert.rejects(resolveLaunch(link(query), signal, [entry]));
  }
  const url = link("id=001&v=1.0.0&source=gallery");
  for (const catalog of [
    [],
    [entry, entry],
    [{ ...entry, bytes: 65537 }],
    [{ ...entry, digest: "0".repeat(64) }],
    [{ ...(await sample("002")), id: "001" }],
  ])
    await assert.rejects(resolveLaunch(url, signal, catalog));
  const launch = resolveLaunch(url, signal, [entry]);
  entry.read().fill(0);
  assert.equal((await digest((await launch).bytes)).toHex(), entry.digest);
  assert.equal(network.mock.callCount(), 0);
});
test("gallery reauthorizes and binds exact ETag", async (t) => {
  const entry = await sample(example.meta.id);
  const url = link("id=user%2Fexample%2Fmonitor&v=1.0.0");
  let etag = "wrong";
  const network = t.mock.method(globalThis, "fetch", async (path, options) => {
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "error");
    assert.match(
      path,
      /^\/api\/v1\/programs\/user%2Fexample%2Fmonitor\/versions\/1\.0\.0(\/bytes)?$/,
    );
    return path.endsWith("/bytes")
      ? new Response(entry.read(), {
          headers: { etag, "Content-Type": "application/octet-stream" },
        })
      : Response.json({
          ...entry,
          state: "published",
          authorId: "example",
          license: example.meta.license,
        });
  });
  await assert.rejects(resolveLaunch(url, signal));
  etag = '"' + entry.digest + '"';
  const launch = await resolveLaunch(url, signal);
  launch.bytes.fill(0);
  assert.deepEqual((await resolveLaunch(url, signal)).bytes, entry.read());
  assert.equal(network.mock.callCount(), 6);
});

test("public Launch binds the URL owner before bytes and the license after unpack", async (t) => {
  const authorId = "p" + "a".repeat(31);
  const id = "user/" + authorId + "/monitor";
  const program = structuredClone(example);
  program.meta.id = id;
  const original = await pack(program);
  program.meta.license = "CC-BY-4.0";
  const changed = await pack(program);
  assert.equal(original.length, 630);
  assert.equal(changed.length, 632);
  const version = program.meta.version;
  for (const route of ["studio", "device"]) {
    await t.test(route, async (sub) => {
      const url = new URL("http://localhost/" + route);
      url.searchParams.set("id", id);
      url.searchParams.set("v", version);
      let reads = 0;
      let payload = original;
      const record = {
        id,
        version,
        authorId,
        state: "published",
        license: "CC0-1.0",
      };
      sub.mock.method(globalThis, "fetch", async (path) => {
        const hash = (await digest(payload)).toHex();
        if (!path.endsWith("/bytes"))
          return Response.json({
            ...record,
            bytes: payload.length,
            digest: hash,
          });
        reads++;
        return new Response(payload, {
          headers: {
            "Content-Type": "application/octet-stream",
            ETag: '"' + hash + '"',
          },
        });
      });
      const launch = () => resolveLaunch(url, new AbortController().signal);
      assert.deepEqual((await launch()).bytes, original);
      delete record.authorId;
      await assert.rejects(launch());
      assert.equal(reads, 1);
      record.authorId = "p" + "b".repeat(31);
      await assert.rejects(launch());
      assert.equal(reads, 1);
      record.authorId = authorId;
      payload = changed;
      await assert.rejects(launch());
      assert.equal(reads, 2);
      record.license = program.meta.license;
      assert.deepEqual((await launch()).bytes, changed);
      assert.equal(reads, 3);
      payload = original;
      record.license = "CC0-1.0";
      assert.deepEqual((await launch()).bytes, original);
      assert.equal(reads, 4);
    });
  }
});
