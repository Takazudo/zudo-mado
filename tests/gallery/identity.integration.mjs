import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fixture, apply, origin, second } from "../identity/fixtures.mjs";
import { authorize, authority } from "../../services/identity/index.mjs";
import { gallery } from "../../services/gallery/ownership.mjs";
import { upload } from "./fixtures.mjs";

const migration = readFileSync("db/gallery/0001_ownership.sql", "utf8");
const P = "p0123456789abcdef0123456789abcde",
  Q = P.slice(0, -1) + "f";
const request = (user, key = crypto.randomUUID()) =>
  new Request(origin + "/api/v1/programs", {
    method: "POST",
    headers: {
      Origin: origin,
      "Idempotency-Key": key,
      ...(user ? { Cookie: user.cookie } : {}),
    },
  });
async function setup(t) {
  const f = await fixture(t);
  const { env, db, signup, call } = f;
  await apply(db, migration);
  const user = await signup();
  const controls = {
    authorize,
    authority,
    draw: () => P,
    reconciled: () => true,
  };
  const service = () => gallery(env, controls);
  const create = (slug = "monitor", who = user, key) =>
    service().write(request(who, key), "create", { slug, license: "CC0-1.0" });
  const remove = () =>
    call("account", null, { method: "DELETE", cookie: user.cookie });
  const count = (table) =>
    db.prepare("SELECT count(*) n FROM " + table).first("n");
  async function draft(version = "1.0.0") {
    const id = "user/" + P + "/monitor";
    return service().write(request(user), "upload", {
      id,
      input: await upload({ id, version }),
    });
  }
  const change = (row, op = "publish", key) =>
    service().write(request(user, key), op, row);
  return {
    ...f,
    user,
    controls,
    service,
    create,
    remove,
    count,
    draft,
    change,
  };
}

test("A migrations → G, authenticated owner draft → exact public bytes → M0/P0", async (t) => {
  const { db, user, service, create, remove, count, draft, change } =
    await setup(t);
  await apply(db, migration);
  const { id } = await create();
  assert.equal(id, "user/" + P + "/monitor");
  const row = await draft();
  const read = (who, privatePreview = false) =>
    service().read(request(who), { ...row, privatePreview, bytes: true });
  assert.equal((await read()).status, 404);
  assert.equal((await read(user)).status, 404);
  assert.equal((await read(user, true)).status, 200);
  await change(row);
  const r = await read();
  assert.equal(r.status, 200);
  assert.equal(
    r.headers.get("etag"),
    '"11300bdfe22361a92cfa9e7ebb9444fd61792ca1a479a2f1c18914130da5387c"',
  );
  assert.equal((await r.bytes()).length, 630);
  const info = await (await service().read(request(), row)).json();
  assert.equal(info.authorId, P);
  assert.ok(!JSON.stringify(info).includes(user.ownerId));
  await draft("1.0.1");
  assert.equal((await remove()).status, 204);
  for (const table of [
    "gallery_issue",
    "gallery_source",
    "gallery_binding",
    "gallery_receipt",
    "gallery_frozen",
  ])
    assert.equal(await count(table), 0, table);
  assert.equal(await count("gallery_version"), 1);
  assert.equal(
    await db.prepare("SELECT status FROM gallery_reservation").first("status"),
    "retired",
  );
  assert.equal((await read()).status, 404);
});

test("concurrent creation converges, explicit collision budget, distinct account cannot inherit retired name", async (t) => {
  const { db, create, user, controls, signup, remove, count } = await setup(t);
  let seq = 0;
  controls.draw = () => [P, Q][seq++];
  const both = await Promise.all([create(), create("next")]);
  const winner = both[0].id.split("/")[1];
  assert.equal(both[1].id.split("/")[1], winner);
  assert.equal(await count("gallery_reservation"), 1);
  assert.equal(await count("gallery_binding"), 1);
  const other = await signup(second);
  let tries = 0;
  controls.draw = () => {
    tries++;
    return winner;
  };
  await assert.rejects(create("monitor", other), /UNAVAILABLE/);
  assert.equal(tries, 5);
  assert.equal(await count("gallery_receipt"), 2);
  assert.equal((await remove()).status, 204);
  tries = 0;
  await assert.rejects(create("monitor", other), /UNAVAILABLE/);
  assert.equal(tries, 5);
  controls.draw = () => (winner === P ? Q : P);
  assert.notEqual((await create("monitor", other)).id, both[0].id);
  assert.equal(await count("gallery_reservation"), 2);
  assert.equal(await count("gallery_receipt"), 1);
  assert.equal(
    await db
      .prepare("SELECT count(*) n FROM gallery_binding WHERE owner=?")
      .bind(user.ownerId)
      .first("n"),
    0,
  );
});

test("reservation rollback, missing I binding fails closed before drawing or retiring", async (t) => {
  const { db, create, controls, count, remove } = await setup(t);
  await db
    .prepare(
      "CREATE TRIGGER fault BEFORE INSERT ON gallery_binding BEGIN SELECT RAISE(ABORT,'fault'); END",
    )
    .run();
  await assert.rejects(create(), /fault/);
  for (const table of [
    "gallery_reservation",
    "gallery_receipt",
    "gallery_binding",
    "gallery_program",
  ])
    assert.equal(await count(table), 0);
  assert.equal(
    await db.prepare("SELECT phase FROM gallery_issue").first("phase"),
    "N",
  );
  await db.prepare("DROP TRIGGER fault").run();
  await create();
  await db.prepare("DELETE FROM gallery_binding").run();
  controls.draw = () => assert.fail("no replacement");
  await assert.rejects(create("other"), /UNAVAILABLE/);
  assert.equal((await remove()).status, 503);
  assert.equal(await count("identity_user"), 1);
  assert.equal(
    await db.prepare("SELECT status FROM gallery_reservation").first("status"),
    "active",
  );
  assert.equal(await count("gallery_receipt"), 1);
});

test("failed unlink rolls back identity, reservation and private deletion together", async (t) => {
  const { db, create, draft, remove, count } = await setup(t);
  await create();
  await draft();
  await db
    .prepare(
      "CREATE TRIGGER fault AFTER UPDATE ON gallery_reservation BEGIN SELECT RAISE(ABORT,'fault'); END",
    )
    .run();
  assert.equal((await remove()).status, 503);
  for (const table of [
    "identity_user",
    "identity_session",
    "gallery_binding",
    "gallery_version",
    "gallery_source",
  ])
    assert.equal(await count(table), 1);
  assert.equal(
    await db.prepare("SELECT status FROM gallery_reservation").first("status"),
    "active",
  );
  assert.equal(
    await db
      .prepare("SELECT count(*) n FROM identity_audit WHERE event='deleted'")
      .first("n"),
    0,
  );
});

test("zero-row authority across asynchronous private R2 preparation leaves no draft or success receipt", async (t) => {
  const { env, call, user, create, draft, count, db, service } = await setup(t);
  const { id } = await create();
  const bucket = env.PROGRAMS;
  env.PROGRAMS = {
    async put(...args) {
      const stored = await bucket.put(...args);
      assert.equal(
        (await call("session/renew", {}, { cookie: user.cookie })).status,
        200,
      );
      return stored;
    },
  };
  await assert.rejects(draft(), /SESSION/);
  assert.equal(await count("gallery_receipt"), 1);
  assert.equal(await count("gallery_version"), 0);
  assert.equal(
    (await service().read(request(), { id, version: "1.0.0", bytes: true }))
      .status,
    404,
  );
  assert.equal((await bucket.list()).objects.length, 1);
  assert.equal(
    await db
      .prepare("SELECT generation FROM identity_generation")
      .first("generation"),
    1,
  );
});

test("replays are scoped to actor and body. Concurrent publish commits once and withdrawal prevails", async (t) => {
  const { create, user, signup, change, draft, service, count } =
    await setup(t);
  const { id } = await create("monitor", user, "first");
  assert.equal((await create("monitor", user, "first")).id, id);
  await assert.rejects(create("other", user, "first"), /CONFLICT/);
  const row = await draft();
  const other = await signup(second);
  await assert.rejects(
    service().write(request(other), "publish", row),
    /NOT_FOUND/,
  );
  const attempts = await Promise.allSettled(
    ["p1", "p2"].map((key) => change(row, "publish", key)),
  );
  assert.equal(attempts.filter((x) => x.status === "fulfilled").length, 1);
  assert.match(
    attempts.find((x) => x.status === "rejected").reason.message,
    /CONFLICT/,
  );
  const key = attempts[0].status === "fulfilled" ? "p1" : "p2";
  assert.deepEqual(await change(row, "publish", key), row);
  assert.equal(await count("gallery_receipt"), 3);
  await assert.rejects(
    service().write(request(other), "withdraw", row),
    /FORBIDDEN/,
  );
  await change(row, "withdraw", "w");
  await assert.rejects(change(row, "publish", key), /NOT_FOUND/);
  assert.equal((await service().read(request(), row)).status, 404);
  assert.equal(await count("gallery_stop"), 1);
});

async function evidence(db, row, surface, overrides = {}) {
  const bytes = await db
    .prepare("SELECT bytes FROM gallery_version WHERE id=? AND version=?")
    .bind(row.id, row.version)
    .first("bytes");
  const values = {
    ...row,
    bytes,
    rights: "explicit-continuation",
    decision: "author-opt-in",
    license: "CC0-1.0",
    surface,
    revision: "assessment-v1",
    terms: "terms-v1",
    consent: "opt-in-v2",
    provenance: "reviewed",
    assets: "cleared",
    attribution: "fulfilled",
    anonymousSource: "cleared",
    requiredSurface: "detail",
    expires: "9999-01-01T00:00:00Z",
    ...overrides,
  };
  await db
    .prepare(
      "INSERT INTO gallery_evidence(id,version,digest,bytes,rights,decision,license,surface,revision,terms,consent,provenance,assets,attribution,anonymousSource,requiredSurface,expires) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    )
    .bind(
      ...[
        "id",
        "version",
        "digest",
        "bytes",
        "rights",
        "decision",
        "license",
        "surface",
        "revision",
        "terms",
        "consent",
        "provenance",
        "assets",
        "attribution",
        "anonymousSource",
        "requiredSurface",
        "expires",
      ].map((k) => values[k]),
    )
    .run();
}

test("P1 freezes only reviewed surfaces for the exact version, P0 cannot be promoted later", async (t) => {
  const { create, db, service, draft, change, remove, count } = await setup(t);
  await create();
  const a = await draft();
  await change(a);
  for (const surface of ["detail", "bytes"]) await evidence(db, a, surface);
  const b = await draft("1.0.1");
  await change(b);
  const stopped = await draft("1.0.2");
  await change(stopped);
  await evidence(db, stopped, "detail");
  await change(stopped, "withdraw");
  assert.equal((await remove()).status, 204);
  assert.equal(await count("gallery_frozen"), 2);
  const read = (row, opts = {}) =>
    service().read(request(), { ...row, ...opts });
  assert.equal((await read(a)).status, 200);
  assert.equal((await read(a, { bytes: true })).status, 200);
  assert.equal((await read(a, { surface: "search" })).status, 404);
  await evidence(db, b, "detail");
  assert.equal((await read(b)).status, 404);
  assert.equal((await read(stopped)).status, 404);
  await db
    .prepare(
      "DELETE FROM gallery_evidence WHERE surface='detail' AND version='1.0.0'",
    )
    .run();
  assert.equal((await read(a, { bytes: true })).status, 404);
  await evidence(db, a, "detail");
  assert.equal((await read(a)).status, 404);
});

test("absence or mismatch of any mandatory proof denies that version without preventing M0", async (t) => {
  const { create, db, draft, change, remove, count } = await setup(t);
  await create();
  let n = 0;
  for (const bad of [
    { rights: "generic" },
    { decision: "default" },
    { bytes: 629 },
    { terms: "" },
    { license: "other" },
    { consent: "" },
    { digest: "0".repeat(64) },
    { provenance: "" },
    { assets: "" },
    { attribution: "" },
    { anonymousSource: "" },
    { requiredSurface: "absent" },
    { expires: "2000-01-01" },
  ]) {
    const row = await draft("1.0." + n++);
    await change(row);
    await evidence(db, row, "detail", bad);
  }
  assert.equal((await remove()).status, 204);
  assert.equal(await count("gallery_binding"), 0);
  assert.equal(await count("gallery_frozen"), 0);
});

test("unreconciled restore blocks reads and issuance. A stop during R2 wins over frozen evidence", async (t) => {
  const { create, env, db, service, draft, change, remove, controls } =
    await setup(t);
  await create();
  const row = await draft();
  await change(row);
  for (const surface of ["detail", "bytes"]) await evidence(db, row, surface);
  controls.reconciled = () => false;
  await assert.rejects(create("extra"), /UNAVAILABLE/);
  await assert.rejects(service().read(request(), row), /UNAVAILABLE/);
  controls.reconciled = () => true;
  assert.equal((await remove()).status, 204);
  const bucket = env.PROGRAMS;
  env.PROGRAMS = {
    async get(key) {
      const data = await bucket.get(key);
      await db
        .prepare("INSERT INTO gallery_stop(scope) VALUES(?)")
        .bind(P)
        .run();
      return data;
    },
  };
  const r = await service().read(request(), { ...row, bytes: true });
  assert.equal(r.status, 404);
  assert.equal(r.headers.has("etag"), false);
  await assert.rejects(
    db.prepare("DELETE FROM gallery_stop").run(),
    /terminal/,
  );
});

test("logout of the original session wins even with another active session for the same owner", async (t) => {
  const { signup, env, call, user, create, draft, count, service, db } =
    await setup(t);
  // Model the next login after the synthetic challenge cooldown, as in A.
  await db.prepare("UPDATE identity_challenge SET created=created-61000").run();
  const secondLogin = await signup();
  assert.equal(secondLogin.ownerId, user.ownerId);
  const { id } = await create();
  const bucket = env.PROGRAMS;
  env.PROGRAMS = {
    async put(...args) {
      const stored = await bucket.put(...args);
      assert.equal(
        (await call("session", null, { method: "DELETE", cookie: user.cookie }))
          .status,
        204,
      );
      return stored;
    },
  };
  await assert.rejects(draft(), /SESSION/);
  assert.equal(await count("identity_session"), 1);
  assert.equal(await count("gallery_version"), 0);
  assert.equal(await count("gallery_receipt"), 1);
  await assert.rejects(
    service().write(request(user), "create", {
      slug: "next",
      license: "CC0-1.0",
    }),
    /SESSION/,
  );
  assert.equal(
    await db.prepare("SELECT id FROM gallery_program").first("id"),
    id,
  );
});

test("never issued deletion, new signup and missing issuance never synthesize replacements", async (t) => {
  const { db, user, signup, remove, count, controls, create } = await setup(t);
  assert.equal((await remove()).status, 204);
  assert.equal(await count("gallery_issue"), 0);
  assert.equal(await count("gallery_reservation"), 0);
  const again = await signup();
  assert.notEqual(user.ownerId, again.ownerId);
  assert.equal(await count("gallery_issue"), 1);
  await db.prepare("DELETE FROM gallery_issue").run();
  await apply(db, migration);
  controls.draw = () => assert.fail("unknown history");
  await assert.rejects(create("again", again), /UNAVAILABLE/);
  assert.equal(await count("gallery_issue"), 0);
  assert.equal(await count("gallery_reservation"), 0);
});

test("account deletion during upload cannot restore any association, version or receipt", async (t) => {
  const { env, create, draft, remove, count } = await setup(t);
  await create();
  const bucket = env.PROGRAMS;
  env.PROGRAMS = {
    async put(...args) {
      const stored = await bucket.put(...args);
      assert.equal((await remove()).status, 204);
      return stored;
    },
  };
  await assert.rejects(draft(), /SESSION/);
  for (const table of [
    "gallery_receipt",
    "gallery_program",
    "gallery_version",
    "gallery_issue",
    "gallery_binding",
  ])
    assert.equal(await count(table), 0);
  assert.equal(await count("gallery_reservation"), 1);
});

test("independent recipients racing for the same candidate keep distinct names and ownership", async (t) => {
  const { user, signup, controls, create, count, db } = await setup(t);
  const other = await signup(second);
  let attempts = 0;
  controls.draw = () => (++attempts <= 2 ? P : Q);
  const result = await Promise.all([
    create("first", user),
    create("second", other),
  ]);
  const names = result.map((r) => r.id.split("/")[1]);
  assert.deepEqual(new Set(names), new Set([P, Q]));
  assert.equal(attempts, 3);
  for (const [i, who] of [user, other].entries())
    assert.equal(
      await db
        .prepare("SELECT name FROM gallery_binding WHERE owner=?")
        .bind(who.ownerId)
        .first("name"),
      names[i],
    );
  assert.equal(await count("gallery_receipt"), 2);
});

test("exact version, program and namespace stops override every projected surface", async (t) => {
  const { create, draft, change, db, service, remove } = await setup(t);
  await create();
  const a = await draft();
  await change(a);
  const b = await draft("1.0.1");
  await change(b);
  const surfaces = [
    "detail",
    "listing",
    "search",
    "thumbnail",
    "source",
    "bytes",
    "set",
  ];
  for (const row of [a, b])
    for (const s of surfaces) await evidence(db, row, s);
  assert.equal((await remove()).status, 204);
  const read = (row, surface) =>
    service().read(request(), { ...row, surface, bytes: surface === "bytes" });
  for (const surface of surfaces)
    assert.equal((await read(a, surface)).status, 200);
  await db
    .prepare("INSERT INTO gallery_stop VALUES(?,?)")
    .bind(a.id, a.version)
    .run();
  for (const surface of surfaces) {
    assert.equal((await read(a, surface)).status, 404);
    assert.equal((await read(b, surface)).status, 200);
  }
  await db
    .prepare("INSERT INTO gallery_stop(scope) VALUES(?)")
    .bind(a.id)
    .run();
  for (const surface of surfaces)
    assert.equal((await read(b, surface)).status, 404);
});

test("non-owner upload checks program visibility, transitions check the exact version", async (t) => {
  const { service, signup, create, draft, change, count } = await setup(t);
  const other = await signup(second);
  const { id } = await create();
  const input = await upload({ id, version: "1.0.2" });
  const post = () => service().write(request(other), "upload", { id, input });
  await assert.rejects(post(), /NOT_FOUND/);
  const row = await draft("1.0.1");
  await assert.rejects(post(), /NOT_FOUND/);
  await change(row);
  await assert.rejects(post(), /FORBIDDEN/);
  const hidden = await draft();
  await assert.rejects(
    service().write(request(other), "publish", hidden),
    /NOT_FOUND/,
  );
  await assert.rejects(
    service().write(request(other), "withdraw", row),
    /FORBIDDEN/,
  );
  await change(row, "withdraw");
  await assert.rejects(post(), /NOT_FOUND/);
  assert.equal(await count("gallery_receipt"), 5);
});

for (const [action, table] of [
  ["INSERT", "gallery_program"],
  ["INSERT", "gallery_source"],
  ["INSERT", "gallery_stop"],
  ["DELETE", "gallery_evidence"],
]) {
  test("dependent write rollback and retry: " + table, async (t) => {
    const { db, user, create, service, draft, change, call, count } =
      await setup(t);
    const key = crypto.randomUUID();
    let run;
    if (table === "gallery_program") {
      run = () => create("monitor", user, key);
    } else {
      const { id } = await create();
      if (table === "gallery_source") {
        const input = await upload({ id });
        run = () =>
          service().write(request(user, key), "upload", { id, input });
      } else {
        const row = await draft();
        await change(row);
        if (table === "gallery_stop") {
          run = () => change(row, "withdraw", key);
        } else {
          await evidence(db, row, "detail", { decision: "denied" });
          run = async () =>
            (
              await call("account", null, {
                method: "DELETE",
                cookie: user.cookie,
                key,
              })
            ).status;
        }
      }
    }
    const tables = [
      "gallery_program",
      "gallery_source",
      "gallery_version",
      "gallery_receipt",
      "gallery_stop",
      "gallery_evidence",
      "gallery_frozen",
      "gallery_issue",
      "gallery_binding",
      "gallery_reservation",
      "identity_owner",
    ];
    const snapshot = async () =>
      (
        await db.batch(
          tables.map((name) => db.prepare("SELECT * FROM " + name)),
        )
      ).map((result) => result.results);
    const before = await snapshot();
    for (const fault of ["ABORT,'fault'", "IGNORE"]) {
      await db
        .prepare(
          `CREATE TRIGGER fault BEFORE ${action} ON ${table} BEGIN SELECT RAISE(${fault}); END`,
        )
        .run();
      if (action === "DELETE") assert.equal(await run(), 503);
      else await assert.rejects(run(), /fault|incomplete/);
      assert.deepEqual(await snapshot(), before);
      await db.prepare("DROP TRIGGER fault").run();
    }
    const result = await run();
    if (action === "DELETE") {
      assert.equal(result, 204);
      assert.equal(await count(table), 0);
      assert.equal(await count("gallery_binding"), 0);
    } else {
      assert.equal(result.id, "user/" + P + "/monitor");
      assert.equal(await count(table), 1);
      const committed = await snapshot();
      assert.deepEqual(await run(), result);
      assert.deepEqual(await snapshot(), committed);
    }
  });
}
