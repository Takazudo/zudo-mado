import assert from "node:assert/strict";
import test from "node:test";
import {
  fixture,
  apply,
  sql,
  base,
  forward,
  rollback,
  first,
  second,
  origin,
} from "./fixtures.mjs";
import {
  readSession,
  mayManage,
  authorize,
  authority,
} from "../../services/identity/index.mjs";

test("fresh, repeat and roll back local D1", async (t) => {
  const { db, signup } = await fixture(t);
  await signup();
  await apply(db, sql);
  assert.equal(
    await db.prepare("SELECT count(*) n FROM identity_user").first("n"),
    1,
  );
  await apply(db, rollback);
  assert.equal(
    await db
      .prepare(
        "SELECT count(*) n FROM sqlite_master WHERE name LIKE 'identity_%'",
      )
      .first("n"),
    0,
  );
  await apply(db, sql);
  await signup();
});
test("verified session, renewal and logout", async (t) => {
  const { call, signup } = await fixture(t);
  const { cookie, session } = await signup();
  const r = await call("session", null, { cookie });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), session);
  const renew = await call("session/renew", {}, { cookie });
  assert.equal(renew.status, 200);
  assert.ok((await renew.json()).expiresAt > session.expiresAt);
  assert.equal(
    (await call("session", null, { cookie, method: "DELETE" })).status,
    204,
  );
  assert.equal((await call("session", null, { cookie })).status, 401);
});

test("same-origin, private replies, bounded JSON, no public Better Auth endpoints", async (t) => {
  const { call, challenge } = await fixture(t);
  const data = { email: first, displayName: "アオ" };
  for (const opts of [
    { noOrigin: true },
    { headers: { Origin: "https://foreign.example.test" } },
    { host: "https://foreign.example.test" },
  ])
    assert.equal((await call("auth/register", data, opts)).status, 403);
  assert.equal(
    (await call("auth/register", { ...data, moderator: true })).status,
    400,
  );
  assert.equal(
    (await call("auth/register", { ...data, displayName: "x".repeat(4097) }))
      .status,
    413,
  );
  assert.equal((await call("auth/register", data, { key: "" })).status, 400);
  assert.equal((await call("auth/mado-session", {})).status, 404);
  const verified = await call("auth/verify", await challenge());
  assert.equal(verified.status, 200);
  assert.equal(verified.headers.get("cache-control"), "no-store");
  const cookie = verified.headers.get("set-cookie");
  for (const attr of [
    /^__Host-mado\.session_token=/,
    /HttpOnly/i,
    /Secure/i,
    /SameSite=Strict/i,
    /Path=\//,
  ])
    assert.ok(attr.test(cookie));
  assert.ok(!/domain=/i.test(cookie));
  assert.deepEqual(Object.keys(await verified.json()).sort(), [
    "displayName",
    "expiresAt",
    "id",
    "moderator",
  ]);
});

test("one challenge, one atomic registration and one session even with concurrent submissions", async (t) => {
  const { db, call, challenge } = await fixture(t);
  const input = await challenge();
  const count = async (table) =>
    db.prepare("SELECT count(*) n FROM " + table).first("n");
  assert.equal(await count("identity_user"), 0);
  assert.ok(
    (await db
      .prepare("SELECT digest FROM identity_challenge")
      .first("digest")) !== input.code,
  );
  await db
    .prepare(
      "CREATE TRIGGER reject_session BEFORE INSERT ON identity_session BEGIN SELECT RAISE(ABORT,'failure'); END",
    )
    .run();
  assert.equal((await call("auth/verify", input)).status, 503);
  for (const table of ["identity_user", "identity_owner", "identity_audit"])
    assert.equal(await count(table), 0);
  await db.prepare("DROP TRIGGER reject_session").run();
  const results = await Promise.all([
    call("auth/verify", input),
    call("auth/verify", input),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 400]);
  assert.equal(await count("identity_session"), 1);
  assert.equal(await count("identity_subject"), 1);
  assert.equal(await count("identity_generation"), 1);
  assert.equal(await count("identity_owner"), 1);
  assert.equal((await call("auth/verify", input)).status, 400);
});

test("wrong, exhausted and expired challenges cannot enroll", async (t) => {
  const { challenge, call, db } = await fixture(t);
  const a = await challenge();
  for (let i = 0; i < 5; i++) {
    const wrong = { ...a, code: a.code === "000000" ? "999999" : "000000" };
    assert.equal((await call("auth/verify", wrong)).status, 400);
  }
  assert.equal((await call("auth/verify", a)).status, 400);
  const b = await challenge(second);
  await db
    .prepare("UPDATE identity_challenge SET expires=0 WHERE id=?")
    .bind(b.challengeId)
    .run();
  assert.equal((await call("auth/verify", b)).status, 400);
  assert.equal(
    await db.prepare("SELECT count(*) n FROM identity_user").first("n"),
    0,
  );
});

test("registration resend replaces the old code, retries are idempotent and bounded", async (t) => {
  const { db, call, mail } = await fixture(t);
  const key = crypto.randomUUID();
  const data = { email: first, displayName: "ミドリ" };
  const issued = await call("auth/register", data, { key });
  assert.equal(issued.status, 202);
  const initial = await issued.json();
  const code = mail.take(first);
  assert.deepEqual(
    await (await call("auth/register", data, { key })).json(),
    initial,
  );
  assert.ok(mail.take(first) === undefined);
  assert.equal(
    (await call("auth/register", { ...data, displayName: "変更" }, { key }))
      .status,
    409,
  );
  const resend = { email: first, challengeId: initial.challengeId };
  const limited = await call("auth/resend", resend);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) > 0);
  await db.prepare("UPDATE identity_challenge SET created=created-61000").run();
  const next = await call("auth/resend", resend);
  assert.equal(next.status, 202);
  assert.equal(
    (await call("auth/verify", { challengeId: initial.challengeId, code }))
      .status,
    400,
  );
  const newInput = {
    challengeId: (await next.json()).challengeId,
    code: mail.take(first),
  };
  const verified = await call("auth/verify", newInput, { key });
  assert.equal((await verified.json()).displayName, data.displayName);
  await db.prepare("UPDATE identity_quota SET count=30").run();
  assert.equal((await call("auth/login", { email: second })).status, 429);
});

test("unknown login cannot register, returning member keeps profile, suspension revokes all sessions", async (t) => {
  const { call, db, mail, signup } = await fixture(t);
  const a = await signup();
  await db.prepare("UPDATE identity_challenge SET created=created-61000").run();
  const login = async (email) => {
    const r = await call("auth/login", { email });
    assert.equal(r.status, 202);
    const input = await r.json();
    assert.deepEqual(Object.keys(input).sort(), ["challengeId", "expiresAt"]);
    return call("auth/verify", {
      challengeId: input.challengeId,
      code: mail.take(email),
    });
  };
  assert.equal((await login(second)).status, 400);
  const b = await login(first);
  assert.equal((await b.json()).id, a.session.id);
  const cookie = b.headers.get("set-cookie").split(";")[0];
  assert.ok(cookie !== a.cookie);
  await db
    .prepare("UPDATE identity_owner SET state='suspended' WHERE id=?")
    .bind(a.ownerId)
    .run();
  for (const c of [cookie, a.cookie])
    assert.equal((await call("session", null, { cookie: c })).status, 401);
  await db.prepare("UPDATE identity_challenge SET created=created-61000").run();
  assert.equal((await login(first)).status, 400);
  assert.equal(
    await db.prepare("SELECT count(*) n FROM identity_user").first("n"),
    1,
  );
});

test("disabled mail and transport failure stay private and fail closed", async (t) => {
  const { call, env, db } = await fixture(t);
  const login = (email) => call("auth/login", { email });
  assert.equal((await login("other@invalid.test")).status, 503);
  env.MADO_MAIL_MODE = "production";
  assert.equal((await login(first)).status, 503);
  env.MADO_MAIL_MODE = "disabled";
  assert.equal((await login(first)).status, 503);
  env.MADO_MAIL_MODE = "fixture";
  env.MAIL = undefined;
  assert.equal((await login(first)).status, 503);
  env.MAIL = {
    send: async () => {
      throw Error("private failure");
    },
  };
  const r = await login(first);
  assert.equal(r.status, 503);
  assert.ok(!(await r.text()).includes("private"));
  assert.equal(
    await db.prepare("SELECT status FROM identity_challenge").first("status"),
    "failed",
  );
});

test("two owners, capabilities, independent archives, immutable history and deletion policy", async (t) => {
  const { db, env, call, signup } = await fixture(t, {
    archive: async (env, id) =>
      (
        await env.DB.prepare("SELECT name FROM test_items WHERE owner=?")
          .bind(id)
          .all()
      ).results,
  });
  const [a, b] = await Promise.all([signup(), signup(second, "ミドリ")]);
  assert.notEqual(a.session.id, b.session.id);
  assert.equal(mayManage(a.session, b.session.id), false);
  assert.equal(mayManage(null, a.session.id), false);
  assert.equal(mayManage(a.session, a.session.id), false);
  assert.equal(mayManage({ id: a.ownerId }, a.ownerId), false);
  const principal = await authorize(requestFor(a), env);
  assert.equal(mayManage(principal, a.ownerId), true);
  assert.equal(mayManage(principal, b.ownerId), false);
  await db
    .prepare("UPDATE identity_owner SET moderator=1 WHERE id=?")
    .bind(b.ownerId)
    .run();
  const get = (who) =>
    readSession(
      new Request(origin + "/api/v1/programs", {
        headers: { Cookie: who.cookie },
      }),
      env,
    );
  assert.equal((await get(a)).moderator, false);
  assert.equal((await get(b)).moderator, true);
  assert.equal(mayManage(await get(b), a.session.id), false);
  assert.equal(
    (
      await call(
        "account",
        { displayName: "x", moderator: true },
        { method: "PATCH", cookie: a.cookie },
      )
    ).status,
    400,
  );
  const edit = await call(
    "account",
    { displayName: "新しい名前" },
    { method: "PATCH", cookie: a.cookie },
  );
  const edited = await edit.json();
  assert.equal(edited.displayName, "新しい名前");
  assert.equal(edited.id, a.session.id);
  assert.equal((await get(b)).displayName, "ミドリ");
  await db
    .prepare(
      "CREATE TABLE test_items(name TEXT, owner TEXT REFERENCES identity_owner(id), published INTEGER)",
    )
    .run();
  await db
    .prepare(
      "CREATE TRIGGER delete_private AFTER UPDATE OF state ON identity_owner WHEN NEW.state='deleted' BEGIN DELETE FROM test_items WHERE owner=NEW.id AND published=0; UPDATE test_items SET owner=NULL WHERE owner=NEW.id; END",
    )
    .run();
  await db
    .prepare(
      "INSERT INTO test_items VALUES('draft',?,0),('public',?,1),('other',?,0)",
    )
    .bind(a.ownerId, a.ownerId, b.ownerId)
    .run();
  const archive = await (
    await call("account/export", null, { cookie: a.cookie })
  ).json();
  assert.equal(archive.profile.email, first);
  assert.equal(archive.profile.id, a.session.id);
  assert.ok(!JSON.stringify(archive).includes(a.ownerId));
  assert.deepEqual(archive.gallery.map((i) => i.name).sort(), [
    "draft",
    "public",
  ]);
  assert.ok(!JSON.stringify(archive).includes(second));
  const deleted = await call("account", null, {
    method: "DELETE",
    cookie: a.cookie,
  });
  assert.equal(deleted.status, 204);
  assert.equal(await get(a), null);
  assert.equal((await get(b)).id, b.session.id);
  assert.equal(
    await db
      .prepare("SELECT state FROM identity_owner WHERE id=?")
      .bind(a.ownerId)
      .first("state"),
    "deleted",
  );
  assert.equal(
    await db
      .prepare("SELECT count(*) n FROM identity_challenge WHERE email=?")
      .bind(first)
      .first("n"),
    0,
  );
  assert.deepEqual(
    (await db.prepare("SELECT name FROM test_items ORDER BY name").all())
      .results,
    [{ name: "other" }, { name: "public" }],
  );
  assert.equal(
    await db
      .prepare("SELECT owner FROM test_items WHERE published=1")
      .first("owner"),
    null,
  );
  for (const command of [
    "DELETE FROM identity_audit",
    "UPDATE identity_audit SET event='profile'",
    "INSERT OR REPLACE INTO identity_audit SELECT * FROM identity_audit WHERE seq=1",
  ])
    await assert.rejects(db.prepare(command).run(), /immutable/);
  assert.ok(
    (
      await db
        .prepare("SELECT event FROM identity_audit WHERE ownerId=?")
        .bind(a.ownerId)
        .all()
    ).results.some((x) => x.event === "deleted"),
  );
  assert.notEqual((await signup()).session.id, a.session.id);
});

test("expiry, malformed cookies and unauthenticated account access", async (t) => {
  const { signup, call, db } = await fixture(t);
  const { cookie } = await signup();
  assert.equal(
    (await call("session", null, { cookie: cookie + "x" })).status,
    401,
  );
  await db
    .prepare("UPDATE identity_session SET expiresAt='2000-01-01T00:00:00.000Z'")
    .run();
  for (const [path, method] of [
    ["session", "GET"],
    ["session/renew", "POST"],
    ["account/export", "GET"],
    ["account", "DELETE"],
  ])
    assert.equal((await call(path, null, { cookie, method })).status, 401);
});

test("a verification retry cannot recover a cookie and renewal replays only once", async (t) => {
  const { call, challenge, db } = await fixture(t);
  const input = await challenge();
  const key = crypto.randomUUID();
  const verified = await call("auth/verify", input, { key });
  assert.equal(verified.status, 200);
  const cookie = verified.headers.get("set-cookie").split(";")[0];
  const retry = await call("auth/verify", input, { key, cookie });
  assert.equal(retry.headers.has("set-cookie"), false);
  assert.deepEqual(await retry.json(), await verified.json());
  assert.equal((await call("auth/verify", input, { key })).status, 400);
  assert.equal(
    (
      await call(
        "auth/verify",
        { ...input, code: input.code === "000000" ? "111111" : "000000" },
        { cookie, key },
      )
    ).status,
    409,
  );
  const firstRenewal = await call("session/renew", null, {
    method: "POST",
    key,
    cookie,
  });
  const secondRenewal = await call("session/renew", null, {
    method: "POST",
    key,
    cookie,
  });
  assert.equal(firstRenewal.status, 200);
  assert.deepEqual(await firstRenewal.json(), await secondRenewal.json());
  assert.equal(
    await db
      .prepare("SELECT count(*) n FROM identity_audit WHERE event='renew'")
      .first("n"),
    1,
  );
});

test("existing addresses cannot be renamed by a registration request", async (t) => {
  const { call, signup, challenge, db } = await fixture(t);
  const { session } = await signup();
  await db.prepare("UPDATE identity_challenge SET created=created-61000").run();
  const r = await call("auth/verify", await challenge(first, "別名"));
  assert.equal(r.status, 200);
  const again = await r.json();
  assert.equal(again.id, session.id);
  assert.equal(again.displayName, session.displayName);
});

function requestFor({ cookie }) {
  return new Request(origin + "/api/v1/programs", {
    headers: { Cookie: cookie },
  });
}

test("pre-cutover accounts migrate once, active sessions survive, retired owners get no subject", async (t) => {
  const { db } = await fixture(t);
  await apply(db, rollback);
  await apply(db, base);
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  for (const [i, id] of ids.entries()) {
    await db
      .prepare(
        "INSERT INTO identity_user(id,email,emailVerified,name,createdAt,updatedAt) VALUES(?,?,1,'sample','t','t')",
      )
      .bind(id, i + "@example.test")
      .run();
  }
  await db.prepare("DELETE FROM identity_user WHERE id=?").bind(ids[2]).run();
  await db
    .prepare(
      "INSERT INTO identity_session(id,userId,token,createdAt,updatedAt,expiresAt) VALUES('s',?,'sample','t','t','2099-01-01T00:00:00.000Z')",
    )
    .bind(ids[0])
    .run();
  const rows = async () =>
    (await db.prepare("SELECT * FROM identity_subject ORDER BY ownerId").all())
      .results;
  await apply(db, forward);
  const before = await rows();
  assert.deepEqual(
    before.map((a) => a.ownerId),
    ids.slice(0, 2).sort(),
  );
  assert.equal(new Set(before.map((a) => a.subject)).size, 2);
  for (const a of before) {
    assert.match(
      a.subject,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    assert.ok(!ids.includes(a.subject));
  }
  assert.equal(
    await db
      .prepare("SELECT generation FROM identity_generation WHERE sessionId='s'")
      .first("generation"),
    0,
  );
  await apply(db, forward);
  assert.deepEqual(await rows(), before);
});

test("missing self alias blocks projections and repeated migration cannot issue a replacement", async (t) => {
  const { db, signup, call } = await fixture(t);
  const a = await signup();
  await db.prepare("DELETE FROM identity_subject").run();
  for (const [path, method] of [
    ["session", "GET"],
    ["account/export", "GET"],
    ["session/renew", "POST"],
    ["account", "DELETE"],
  ]) {
    const r = await call(path, null, { cookie: a.cookie, method });
    assert.equal(r.status, 503);
    assert.ok(!(await r.text()).includes(a.ownerId));
  }
  await assert.rejects(apply(db, forward), /incomplete identity migration/);
  assert.equal(
    await db.prepare("SELECT count(*) n FROM identity_subject").first("n"),
    0,
  );
  assert.equal(
    await db.prepare("SELECT count(*) n FROM identity_user").first("n"),
    1,
  );
});

test("private commit predicate rejects DTOs, stale generations and revoked roles despite a second session", async (t) => {
  const { db, env, signup, call } = await fixture(t);
  const a = await signup();
  const capture = (who) => authorize(requestFor(who), env);
  const original = await capture(a);
  assert.equal(JSON.stringify(original), "{}");
  assert.throws(
    () => authority(a.session),
    (e) => e.status === 401,
  );
  assert.throws(
    () => authority({ ...original }),
    (e) => e.status === 401,
  );
  assert.notEqual(a.session.id, a.ownerId);
  await db.prepare("CREATE TABLE test_actions(id INTEGER PRIMARY KEY)").run();
  const write = async (principal, role = 0) => {
    const { sql, args } = authority(principal);
    const result = await db
      .prepare(
        `INSERT INTO test_actions SELECT NULL FROM (${sql}) WHERE ownerId=? AND moderator>=? RETURNING id`,
      )
      .bind(...args, a.ownerId, role)
      .all();
    return result.results.length;
  };
  await db.prepare("UPDATE identity_challenge SET created=created-61000").run();
  const b = await signup();
  assert.equal(b.session.id, a.session.id);
  const other = await capture(b);
  assert.equal(await write(original), 1);
  const key = crypto.randomUUID();
  for (let i = 0; i < 2; i++) {
    const r = await call("session/renew", {}, { cookie: a.cookie, key });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).id, a.session.id);
  }
  assert.equal(
    await db
      .prepare("SELECT sum(generation) n FROM identity_generation")
      .first("n"),
    1,
  );
  assert.equal(await write(original), 0);
  assert.equal(await write(other), 1);
  await db.prepare("UPDATE identity_owner SET moderator=1").run();
  const renewed = await capture(a);
  assert.equal(await write(renewed, 1), 1);
  await db.prepare("UPDATE identity_owner SET moderator=0").run();
  assert.equal(await write(renewed, 1), 0);
  assert.equal(
    (await call("session", null, { cookie: a.cookie, method: "DELETE" }))
      .status,
    204,
  );
  assert.equal(await write(renewed), 0);
  assert.equal(await write(other), 1);
  await db.prepare("UPDATE identity_owner SET state='suspended'").run();
  assert.equal(await write(other), 0);
  assert.equal(
    await db.prepare("SELECT count(*) n FROM test_actions").first("n"),
    4,
  );
});

test("revocation during archive preparation leaves no export event or payload", async (t) => {
  const { call, signup, db } = await fixture(t, {
    archive: async (env) => {
      await env.DB.prepare("DELETE FROM identity_session").run();
      return ["private"];
    },
  });
  const a = await signup();
  const r = await call("account/export", null, { cookie: a.cookie });
  assert.equal(r.status, 401);
  assert.ok(!(await r.text()).includes("private"));
  assert.equal(
    await db
      .prepare("SELECT count(*) n FROM identity_audit WHERE event='export'")
      .first("n"),
    0,
  );
});

test("failed retirement rolls back all identity effects before retry", async (t) => {
  const { call, signup, db } = await fixture(t);
  const a = await signup();
  const erase = () =>
    call("account", null, { cookie: a.cookie, method: "DELETE" });
  await call("session/renew", {}, { cookie: a.cookie });
  await db
    .prepare(
      "CREATE TRIGGER reject_retirement BEFORE UPDATE OF state ON identity_owner WHEN NEW.state='deleted' BEGIN SELECT RAISE(IGNORE); END",
    )
    .run();
  assert.equal((await erase()).status, 503);
  assert.equal((await call("session", null, { cookie: a.cookie })).status, 200);
  await db.prepare("DROP TRIGGER reject_retirement").run();
  assert.equal((await erase()).status, 204);
  for (const table of [
    "user",
    "subject",
    "session",
    "generation",
    "renewal",
    "verify_result",
    "renew_result",
    "challenge",
  ]) {
    assert.equal(
      await db.prepare("SELECT count(*) n FROM identity_" + table).first("n"),
      0,
    );
  }
});

async function identitySnapshot(db) {
  const tables = [
    "user",
    "session",
    "subject",
    "generation",
    "challenge",
    "renewal",
    "verify_result",
    "renew_result",
    "owner",
    "audit",
    "quota",
    "cutover",
  ];
  return Promise.all(
    tables.map(
      async (table) =>
        (
          await db
            .prepare("SELECT * FROM identity_" + table + " ORDER BY rowid")
            .all()
        ).results,
    ),
  );
}

test("silently skipped challenge deletion aborts retirement and preserves the other account", async (t) => {
  const { db, call, signup, challenge } = await fixture(t);
  const a = await signup();
  const b = await signup(second, "ミドリ");
  const erase = () =>
    call("account", null, { method: "DELETE", cookie: a.cookie });
  assert.equal(
    (await call("session/renew", {}, { cookie: a.cookie })).status,
    200,
  );
  await db.prepare("UPDATE identity_challenge SET created=created-61000").run();
  await challenge(first);
  const snapshot = () => identitySnapshot(db);
  const before = await snapshot();
  await db
    .prepare(
      "CREATE TRIGGER retain_pending BEFORE DELETE ON identity_challenge WHEN OLD.status='ready' BEGIN SELECT RAISE(IGNORE); END",
    )
    .run();
  const failed = await erase();
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.has("set-cookie"), false);
  // Do not print even synthetic credentials in assertion output.
  assert.ok(JSON.stringify(await snapshot()) === JSON.stringify(before));
  assert.equal((await call("session", null, { cookie: a.cookie })).status, 200);
  await db.prepare("DROP TRIGGER retain_pending").run();
  await db
    .prepare(
      "CREATE TRIGGER abort_cleanup BEFORE DELETE ON identity_challenge BEGIN SELECT RAISE(ABORT,'cleanup failed'); END",
    )
    .run();
  assert.equal((await erase()).status, 503);
  assert.ok(JSON.stringify(await snapshot()) === JSON.stringify(before));
  await db.prepare("DROP TRIGGER abort_cleanup").run();
  assert.equal((await erase()).status, 204);
  assert.equal((await call("session", null, { cookie: a.cookie })).status, 401);
  assert.deepEqual(
    await (await call("session", null, { cookie: b.cookie })).json(),
    b.session,
  );
  assert.equal(
    await db
      .prepare("SELECT count(*) n FROM identity_challenge WHERE email=?")
      .bind(first)
      .first("n"),
    0,
  );
  assert.equal(
    await db
      .prepare("SELECT count(*) n FROM identity_challenge WHERE email=?")
      .bind(second)
      .first("n"),
    1,
  );
});

for (const route of ["auth/verify", "session/renew"]) {
  test(
    route +
      " replays the first authorized response after a profile change without a cookie",
    async (t) => {
      const { db, call, challenge } = await fixture(t);
      const input = await challenge();
      const key = crypto.randomUUID();
      const verified = await call("auth/verify", input, { key });
      const cookie = verified.headers.get("set-cookie").split(";")[0];
      const session = await verified.json();
      const renew = await call("session/renew", {}, { cookie, key });
      assert.equal(renew.status, 200);
      assert.ok(renew.headers.has("set-cookie"));
      const renewed = await renew.json();
      const edit = await call(
        "account",
        { displayName: "changed" },
        { method: "PATCH", cookie },
      );
      assert.equal((await edit.json()).displayName, "changed");
      const repeat = () =>
        call(route, route === "auth/verify" ? input : {}, { cookie, key });
      await apply(db, forward);
      const retry = await repeat();
      assert.equal(retry.status, 200);
      assert.deepEqual(
        await retry.json(),
        route === "auth/verify" ? session : renewed,
      );
      assert.equal(retry.headers.has("set-cookie"), false);
      assert.equal(
        await db
          .prepare("SELECT generation FROM identity_generation")
          .first("generation"),
        1,
      );
      assert.equal(
        (await (await call("session", null, { cookie })).json()).displayName,
        "changed",
      );
      const table =
        route === "auth/verify"
          ? "identity_verify_result"
          : "identity_renew_result";
      await db.prepare("DELETE FROM " + table).run();
      const missing = await repeat();
      assert.equal(missing.status, 503);
      assert.equal(missing.headers.has("set-cookie"), false);
      assert.equal(
        (await call("session", null, { cookie, method: "DELETE" })).status,
        204,
      );
      for (const name of ["identity_verify_result", "identity_renew_result"]) {
        assert.equal(
          await db.prepare("SELECT count(*) n FROM " + name).first("n"),
          0,
        );
      }
      const revoked = await repeat();
      assert.equal(revoked.status, route === "auth/verify" ? 400 : 401);
      assert.equal(revoked.headers.has("set-cookie"), false);
    },
  );
}

for (const [mode, fault] of [
  ["silently skipped", "RAISE(IGNORE)"],
  ["aborted", "RAISE(ABORT,'expiry rejected')"],
]) {
  test(
    mode + " expiry update rolls back the renewal and permits same-key retry",
    async (t) => {
      const { db, signup, call } = await fixture(t);
      const a = await signup();
      const b = await signup(second, "ミドリ");
      const key = crypto.randomUUID();
      const renew = () => call("session/renew", {}, { cookie: a.cookie, key });
      const get = async (who) =>
        (await call("session", null, { cookie: who.cookie })).json();
      const effects = () =>
        db
          .prepare(
            `SELECT
      (SELECT count(*) FROM identity_renewal) AS receipts,
      (SELECT count(*) FROM identity_renew_result) AS snapshots,
      (SELECT count(*) FROM identity_audit WHERE event='renew') AS audits,
      (SELECT sum(generation) FROM identity_generation) AS generations`,
          )
          .first();
      await db
        .prepare(
          `CREATE TRIGGER reject_expiry BEFORE UPDATE OF expiresAt ON identity_session
        BEGIN SELECT ${fault}; END`,
        )
        .run();
      const before = await identitySnapshot(db);
      assert.equal(before.length, 12);
      const failed = await renew();
      const failureEffects = await effects();
      assert.deepEqual(
        { status: failed.status, ...failureEffects },
        { status: 503, receipts: 0, snapshots: 0, audits: 0, generations: 0 },
      );
      assert.equal(failed.headers.has("set-cookie"), false);
      assert.ok(
        JSON.stringify(await identitySnapshot(db)) === JSON.stringify(before),
      );
      assert.deepEqual(await get(a), a.session);
      assert.deepEqual(await get(b), b.session);
      await db.prepare("DROP TRIGGER reject_expiry").run();
      const retry = await renew();
      assert.equal(retry.status, 200);
      assert.ok(retry.headers.has("set-cookie"));
      const renewed = await retry.json();
      assert.equal(renewed.id, a.session.id);
      assert.ok(renewed.expiresAt > a.session.expiresAt);
      assert.deepEqual(await get(a), renewed);
      assert.deepEqual(await effects(), {
        receipts: 1,
        snapshots: 1,
        audits: 1,
        generations: 1,
      });
      const committed = await identitySnapshot(db);
      assert.ok(JSON.stringify(committed) !== JSON.stringify(before));
      const replay = await renew();
      assert.equal(replay.status, 200);
      assert.equal(replay.headers.has("set-cookie"), false);
      assert.deepEqual(await replay.json(), renewed);
      assert.ok(
        JSON.stringify(await identitySnapshot(db)) ===
          JSON.stringify(committed),
      );
      assert.deepEqual(await get(b), b.session);
    },
  );
}
