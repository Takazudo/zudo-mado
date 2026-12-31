import assert from "node:assert/strict";
import test from "node:test";
import { versionReader } from "../../services/gallery/read.mjs";
import { prepareDraft, transition } from "../../services/gallery/version.mjs";
import { owner, other, target, upload, sha } from "./fixtures.mjs";

const unexpected = () => assert.fail("unexpected provider");
const pair = { id: target.id, version: "1.0.0" };
async function memberStore() {
  const { file, version, source } = await prepareDraft(
    owner,
    target,
    await upload(),
  );
  const store = {
    row: version,
    ownerId: owner.ownerId,
    basis: "active",
    viewer: null,
    file,
    source,
    reads: 0,
  };
  store.read = versionReader({
    community: (id, v) => {
      if (store.row.id === id && store.row.version === v) return store;
    },
    inventory: unexpected,
    object: (digest) => {
      store.reads++;
      assert.equal(digest, version.digest);
      return store.file;
    },
  });
  return store;
}

async function invisible(response) {
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("etag"), null);
  assert.deepEqual(await response.json(), {
    error: { code: "NOT_FOUND", message: "見つかりません", retryable: false },
  });
}

async function exact(read, row, file) {
  const query = { id: row.id, version: row.version };
  const metadata = await read(query);
  assert.equal(metadata.status, 200);
  assert.equal(metadata.headers.get("cache-control"), "no-store");
  assert.deepEqual(await metadata.json(), row);
  const result = await read({ ...query, bytes: true });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.equal(result.headers.get("content-type"), "application/octet-stream");
  assert.equal(result.headers.get("etag"), '"' + sha(file) + '"');
  const bytes = await result.bytes();
  assert.deepEqual(bytes, file);
  bytes.fill(0);
  assert.equal(sha(file), row.digest);
}

test("draft metadata and object are equally invisible to guests, other members and moderators", async () => {
  const store = await memberStore();
  for (const viewer of [
    null,
    other,
    { ...other, moderator: true },
    { ...owner, namespace: other.namespace },
  ]) {
    store.viewer = viewer;
    await invisible(await store.read(pair));
    await invisible(await store.read({ ...pair, bytes: true }));
  }
  assert.equal(store.reads, 0);
  store.viewer = owner;
  await exact(store.read, store.row, store.file);
  store.viewer = null;
  await invisible(await store.read({ ...pair, bytes: true }));
  assert.equal(store.reads, 1);
});

test("guest and second member receive the exact pinned published file with private copies", async () => {
  const store = await memberStore();
  store.row = await transition(
    owner,
    { ...store.row, ownerId: owner.ownerId },
    store.row.digest,
    "publish",
    store,
  );
  await exact(store.read, store.row, store.file);
  store.viewer = other;
  await exact(store.read, store.row, store.file);
  await invisible(await store.read({ ...pair, version: "2.0.0", bytes: true }));
  store.row = await transition(
    owner,
    { ...store.row, ownerId: owner.ownerId },
    store.row.digest,
    "withdraw",
  );
  for (const viewer of [null, owner, other]) {
    store.viewer = viewer;
    await invisible(await store.read(pair));
    await invisible(await store.read({ ...pair, bytes: true }));
  }
  assert.equal(store.reads, 2);
});

test("controlled 011 inventory is read-only, never selected by uploads and has no community fallback", async () => {
  // A synthetic format vector only. No product inventory, factory build or offline grant.
  const id = "011";
  const { program: file } = await upload({ id });
  const row = Object.freeze({
    id,
    version: "1.0.0",
    license: target.license,
    authorId: "platform",
    bytes: 588,
    digest: "90208d37153e9f29128d07bf9c226531efde0984c670679248b2972aa5e45ef7",
    state: "published",
  });
  let visible = true;
  let stored = file;
  const read = versionReader({
    inventory: (key, v) =>
      visible && key === id && v === row.version ? { row } : null,
    community: unexpected,
    object: (digest) => {
      assert.equal(digest, row.digest);
      return stored;
    },
  });
  await exact(read, row, file);
  for (const key of ["001", "010", "012", "100"])
    await invisible(await read({ id: key, version: row.version, bytes: true }));
  stored = (await upload({ id, seed: 2 })).program;
  await assert.rejects(
    read({ id, version: row.version, bytes: true }),
    /DIGEST/,
  );
  stored = file;
  visible = false;
  await invisible(await read({ id, version: row.version, bytes: true }));
  const principal = { id: row.authorId, namespace: "platform" };
  for (const action of ["publish", "withdraw"])
    await assert.rejects(
      transition(principal, row, row.digest, action),
      /FORBIDDEN/,
    );
  await assert.rejects(
    prepareDraft(principal, row, await upload({ id })),
    /FORBIDDEN/,
  );
});

test("tampering, substitution, wrong length, digest or decoded identity cannot issue a bytes response", async () => {
  const store = await memberStore();
  const row = { ...store.row, state: "published" };
  const changed = (await upload({ seed: 2 })).program;
  const damaged = store.file.slice();
  damaged[damaged.length - 1] ^= 1;
  for (const [file, patch, reason] of [
    [damaged, { digest: sha(damaged) }, /DIGEST/],
    [changed, {}, /DIGEST/],
    [store.file, { version: "1.0.1" }, /CONFLICT/],
    [store.file, { license: "MIT" }, /CONFLICT/],
    [store.file, { bytes: row.bytes - 1 }, /SIZE/],
    [store.file, { digest: "0".repeat(64) }, /DIGEST/],
  ]) {
    const read = versionReader({
      community: () => ({ row: { ...row, ...patch }, basis: "active" }),
      inventory: unexpected,
      object: () => file,
    });
    await assert.rejects(
      read({ ...pair, version: patch.version ?? pair.version, bytes: true }),
      reason,
    );
  }
});

test("revocation, metadata drift and abort during a read discard the in-flight file", async () => {
  const store = await memberStore();
  const query = { ...pair, bytes: true };
  for (const change of [
    "revoked",
    "removed",
    "changed",
    "abort",
    "interrupted",
  ]) {
    const controller = new AbortController();
    const gate = Promise.withResolvers();
    const started = Promise.withResolvers();
    let current = { row: store.row, ownerId: owner.ownerId, viewer: owner };
    const read = versionReader({
      community: () => current,
      inventory: unexpected,
      object: () => {
        started.resolve();
        return gate.promise;
      },
    });
    const pending = read({ ...query, signal: controller.signal });
    await started.promise;
    if (change === "revoked") current = { row: store.row, viewer: null };
    if (change === "removed")
      current = {
        row: { ...store.row, state: "removed" },
        ownerId: owner.ownerId,
        viewer: owner,
      };
    if (change === "changed")
      current = {
        row: { ...store.row, digest: "0".repeat(64) },
        ownerId: owner.ownerId,
        viewer: owner,
      };
    if (change === "abort") controller.abort();
    if (change === "interrupted") gate.reject(Error("UNAVAILABLE"));
    else gate.resolve(store.file);
    if (change === "changed") await assert.rejects(pending, /CONFLICT/);
    else if (change === "abort")
      await assert.rejects(pending, { name: "AbortError" });
    else if (change === "interrupted")
      await assert.rejects(pending, /UNAVAILABLE/);
    else await invisible(await pending);
  }
});

test("invalid pair, missing provider or stale navigation never tries another source", async () => {
  const read = versionReader({ community: unexpected, object: unexpected });
  for (const bad of [
    { id: "user%2Fexample%2Fmonitor" },
    { id: "000" },
    { id: "101" },
    { id: ["011"] },
    { version: null },
    { version: "1.0.0-preview" },
    { version: ["1.0.0", "1.0.0"] },
  ])
    await assert.rejects(read({ ...pair, ...bad }), /INVALID/);
  await assert.rejects(read({ ...pair, id: "011" }), /UNAVAILABLE/);
  await assert.rejects(read({ ...pair, signal: AbortSignal.abort() }), {
    name: "AbortError",
  });
  const { row } = await memberStore();
  const wrong = versionReader({
    community: () => ({ row: { ...row, state: "published", id: "011" } }),
    inventory: unexpected,
    object: unexpected,
  });
  await assert.rejects(wrong({ ...pair, bytes: true }), /CONFLICT/);
});

test("a numeric record cannot use draft authority, even for a matching viewer", async () => {
  const read = versionReader({
    community: unexpected,
    inventory: () => ({
      row: {
        id: "011",
        version: pair.version,
        authorId: owner.namespace,
        license: target.license,
        bytes: 588,
        digest: "1".repeat(64),
        state: "draft",
      },
      ownerId: owner.ownerId,
      viewer: owner,
    }),
    object: unexpected,
  });
  for (const bytes of [true, false])
    await invisible(await read({ ...pair, id: "011", bytes }));
});
