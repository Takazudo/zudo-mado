import assert from "node:assert/strict";
import test from "node:test";
import { canonical } from "../../sdk/index.mjs";
import {
  prepareDraft,
  serializeVersion,
  transition,
} from "../../services/gallery/version.mjs";
import { owner, other, target, upload, sha } from "./fixtures.mjs";

test("K checks an isolated snapshot and the serializer emits only F Version fields", async () => {
  const input = await upload();
  const original = structuredClone(input);
  const pending = prepareDraft(owner, target, input);
  input.program.fill(0);
  input.provenance.attribution = "changed";
  input.graph = "";
  const { file, version, source } = await pending;
  assert.deepEqual(file, original.program);
  assert.deepEqual(version, {
    id: target.id,
    license: target.license,
    authorId: target.authorId,
    version: "1.0.0",
    state: "draft",
    digest: sha(file),
    bytes: file.length,
  });
  assert.deepEqual(
    serializeVersion({ ...version, source, privateKey: "internal" }),
    version,
  );
  assert.equal(
    source,
    canonical({
      graph: JSON.parse(original.graph),
      patch: JSON.parse(original.patch),
      notes: original.notes,
      provenance: original.provenance,
    }),
  );
  assert.notEqual(version.digest, file.slice(-32).toHex());
  assert.ok(Object.isFrozen(version));
});

test("missing identity, owner drift, numeric uploads and undeclared fields cannot create a draft", async () => {
  const input = await upload();
  await assert.rejects(prepareDraft(null, target, input), /SESSION/);
  for (const viewer of [
    other,
    { ...other, moderator: true },
    { ...owner, namespace: other.namespace },
    { ...other, namespace: owner.namespace },
  ])
    await assert.rejects(prepareDraft(viewer, target, input), /FORBIDDEN/);
  for (const id of ["001", "010", "011", "100", "user/second/monitor"]) {
    const foreign = await upload({ id });
    await assert.rejects(prepareDraft(owner, target, foreign), /OWNER/);
    await assert.rejects(
      prepareDraft(owner, { ...target, id }, foreign),
      /FORBIDDEN/,
    );
  }
  await assert.rejects(
    prepareDraft(owner, target, await upload({ id: "user/example/different" })),
    /CONFLICT/,
  );
  for (const key of ["owner", "authorId", "factory", "state", "digest"])
    await assert.rejects(
      prepareDraft(owner, target, { ...input, [key]: true }),
      /INVALID/,
    );
});

test("exact graph, editable patch, attribution and redistribution declarations are required", async () => {
  const input = await upload();
  const changed = await upload({ seed: 2 });
  await assert.rejects(
    prepareDraft(owner, target, { ...input, graph: changed.graph }),
    /DIGEST/,
  );
  await assert.rejects(
    prepareDraft(owner, target, {
      ...input,
      graph: input.graph.replace('"seed":1', '"seed":2,"seed":1'),
    }),
    /CANONICAL/,
  );
  await assert.rejects(
    prepareDraft(owner, target, {
      ...(await upload({ license: "MIT" })),
      provenance: input.provenance,
    }),
    /CONFLICT/,
  );
  for (const patch of ["[]", '{"extra":1}'])
    await assert.rejects(
      prepareDraft(owner, target, { ...input, patch }),
      /INVALID/,
    );
  for (const bad of [
    { license: "MIT" },
    { redistributable: false },
    { attribution: " " },
    { factory: true },
  ])
    await assert.rejects(
      prepareDraft(owner, target, {
        ...input,
        provenance: { ...input.provenance, ...bad },
      }),
      /INVALID/,
    );
});

test("bad checksum, engine range, capabilities, length and format fail without changing an existing draft", async () => {
  const input = await upload();
  const draft = await prepareDraft(owner, target, input);
  const saved = structuredClone(draft);
  const bad = input.program.slice();
  bad[bad.length - 1] ^= 1;
  for (const [program, reason] of [
    [bad, /DIGEST/],
    [new Uint8Array(65537), /SIZE/],
    [bad.slice(1), /FORMAT/],
    [bad.slice(0, 43), /TRUNCATED/],
  ])
    await assert.rejects(
      prepareDraft(owner, target, { ...input, program }),
      reason,
    );
  // Keep the internal checksum valid so these cases reach ZM1 compatibility checks.
  for (const [from, to, reason] of [
    ['"min":"1.0.0"', '"min":"2.0.0"', /VERSION/],
    ['"capabilities":34', '"capabilities":32', /CAPABILITY/],
  ]) {
    const file = Buffer.from(input.program);
    const start = file.indexOf(from);
    assert.ok(start >= 12);
    file.write(to, start);
    file.set(Buffer.from(sha(file.subarray(0, -32)), "hex"), file.length - 32);
    await assert.rejects(
      prepareDraft(owner, target, { ...input, program: file }),
      reason,
    );
  }
  assert.deepEqual(draft, saved);
});

test("reject malformed stored versions before serialization", async () => {
  const { version } = await prepareDraft(owner, target, await upload());
  for (const field of [
    { id: "101" },
    { id: "user/example/3" },
    { version: "01.0.0" },
    { version: "1.0" },
    { bytes: 0 },
    { bytes: 65537 },
    { bytes: 1.5 },
    { license: " " },
    { authorId: null },
    { state: "visible" },
    { digest: version.digest.toUpperCase() },
    { digest: version.digest.slice(1) },
  ])
    assert.throws(() => serializeVersion({ ...version, ...field }), /INVALID/);
});

test("owner and pinned digest guard draft → published → withdrawn, without changing bytes", async () => {
  const saved = await prepareDraft(owner, target, await upload());
  const draft = saved.version;
  const { digest } = draft;
  await assert.rejects(
    transition(
      other,
      { ...draft, ownerId: owner.ownerId },
      digest,
      "publish",
      saved,
    ),
    /FORBIDDEN/,
  );
  await assert.rejects(
    transition(
      owner,
      { ...draft, ownerId: owner.ownerId },
      "0".repeat(64),
      "publish",
      saved,
    ),
    /CONFLICT/,
  );
  await assert.rejects(
    transition(owner, { ...draft, ownerId: owner.ownerId }, digest, "withdraw"),
    /CONFLICT/,
  );
  await assert.rejects(
    transition(owner, { ...draft, ownerId: owner.ownerId }, digest, "publish"),
    /UNAVAILABLE/,
  );
  const changed = await prepareDraft(owner, target, await upload({ seed: 2 }));
  await assert.rejects(
    transition(
      owner,
      { ...draft, ownerId: owner.ownerId },
      digest,
      "publish",
      changed,
    ),
    /CONFLICT/,
  );
  await assert.rejects(
    transition(owner, { ...draft, ownerId: owner.ownerId }, digest, "publish", {
      ...saved,
      file: changed.file,
    }),
    /DIGEST/,
  );
  const published = await transition(
    owner,
    { ...draft, ownerId: owner.ownerId },
    digest,
    "publish",
    saved,
  );
  assert.deepEqual(published, { ...draft, state: "published" });
  await assert.rejects(
    transition(
      other,
      { ...published, ownerId: owner.ownerId },
      digest,
      "withdraw",
    ),
    /FORBIDDEN/,
  );
  const withdrawn = await transition(
    owner,
    { ...published, ownerId: owner.ownerId },
    digest,
    "withdraw",
  );
  assert.deepEqual(withdrawn, { ...draft, state: "withdrawn" });
  for (const row of [published, withdrawn, { ...draft, state: "removed" }])
    await assert.rejects(
      transition(
        owner,
        { ...row, ownerId: owner.ownerId },
        digest,
        "publish",
        saved,
      ),
      /CONFLICT/,
    );
  assert.equal(draft.state, "draft");
});

import {
  candidate,
  isName,
  gallery,
} from "../../services/gallery/ownership.mjs";
test("only new 32-byte public names pass the issuance boundary. Internal and self IDs cannot authorize", async () => {
  const name = candidate();
  assert.ok(isName(name));
  for (const bad of [
    name.slice(1),
    name + "0",
    name + "\n",
    name.replace("p", "P"),
    "0".repeat(32),
    crypto.randomUUID(),
    null,
  ])
    assert.equal(isName(bad), false);
  const draft = await prepareDraft(owner, target, await upload());
  assert.throws(
    () => serializeVersion({ ...draft.version, authorId: owner.ownerId }),
    /INVALID/,
  );
  await assert.rejects(
    prepareDraft(
      { id: owner.ownerId, namespace: owner.namespace },
      target,
      await upload(),
    ),
    /FORBIDDEN/,
  );
  await assert.rejects(
    transition(owner, draft.version, draft.version.digest, "publish", draft),
    /FORBIDDEN/,
  );
});

test("forged ownership fields and absent recovery authority cannot reach any storage operation", async () => {
  const g = gallery({}, { authorize: async () => ({}), authority: () => ({}) });
  const request = new Request("https://gallery.example.test/", {
    method: "POST",
    headers: { "Idempotency-Key": "test" },
  });
  const data = { slug: "a", license: "CC0-1.0" };
  for (const key of ["authorId", "ownerId", "moderator", "namespace"])
    await assert.rejects(
      g.write(request, "create", { ...data, [key]: "x" }),
      /INVALID/,
    );
  await assert.rejects(g.write(request, "create", data), /UNAVAILABLE/);
});
