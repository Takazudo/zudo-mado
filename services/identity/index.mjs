import { original } from "./authorization.mjs";
export { authorize, authority, mayManage } from "./authorization.mjs";
import { start, verify, fingerprint } from "./challenge.mjs";
import { body, display, errorReply, fail, guard, reply } from "./http.mjs";
import { cookieHeaders, current, lifetime, view } from "./session.mjs";

export async function readSession(request, env) {
  guard(request, env);
  const account = await current(request, env);
  return account && view(account);
}

async function renew(env, account, key) {
  const db = env.DB;
  const now = Date.now(),
    time = new Date(now).toISOString();
  const expiry = new Date(now + lifetime * 1000).toISOString();
  const hash = await fingerprint(env, "renew", account.sessionId, key);
  const id = account.sessionId;
  const proof = original(account);
  const [, mutation] = await db.batch([
    db
      .prepare(
        `INSERT INTO identity_renewal(sessionId,requestKey,expiresAt)
      SELECT ?,?,? WHERE EXISTS(${proof.sql})
      ON CONFLICT DO NOTHING`,
      )
      .bind(id, hash, expiry, ...proof.args),
    db
      .prepare(
        `UPDATE identity_session SET expiresAt=?,updatedAt=? WHERE id=? AND changes()=1 RETURNING 1`,
      )
      .bind(expiry, time, id),
  ]);
  // A real renewal advances generation once. Replays must still match
  // the generation presented at entry and never refresh the cookie.
  const changed = mutation.results.length;
  const final = original({
    ...account,
    generation: account.generation + changed,
  });
  const result = await db
    .prepare(
      `SELECT r.expiresAt,v.displayName,v.moderator
    FROM identity_renewal r LEFT JOIN identity_renew_result v USING(sessionId,requestKey)
    WHERE r.sessionId=? AND r.requestKey=? AND EXISTS(${final.sql})`,
    )
    .bind(id, hash, ...final.args)
    .first();
  if (!result) fail(401);
  if (result.displayName == null) fail(503);
  return reply(
    view({ ...result, subject: account.subject }),
    200,
    changed ? await cookieHeaders(env, account.token) : undefined,
  );
}

async function route(request, env, archive) {
  guard(request, env);
  const db = env.DB;
  const path = new URL(request.url).pathname;
  const action = request.method + " " + path;
  if (request.method === "POST") {
    const key = request.headers.get("Idempotency-Key");
    if (!key || !/^[\x21-\x7e]{1,128}$/.test(key)) fail(400);
    if (/^\/api\/v1\/auth\/(register|login|resend)$/.test(path))
      return start(request, env, path.split("/").pop(), key);
    if (path === "/api/v1/auth/verify") return verify(request, env, key);
    if (path === "/api/v1/session/renew") {
      const account = await current(request, env);
      if (!account) fail(401);
      if (request.body) await body(request, []);
      return renew(env, account, key);
    }
  }
  if (
    ![
      "GET /api/v1/session",
      "DELETE /api/v1/session",
      "PATCH /api/v1/account",
      "GET /api/v1/account/export",
      "DELETE /api/v1/account",
    ].includes(action)
  )
    fail(404);
  const account = await current(request, env);
  if (action === "DELETE /api/v1/session") {
    if (account) {
      const proof = original(account);
      const [, removed] = await db.batch([
        db
          .prepare(
            `INSERT INTO identity_audit(ownerId,event) SELECT ownerId,'logout' FROM (${proof.sql})`,
          )
          .bind(...proof.args),
        db
          .prepare(
            "DELETE FROM identity_session WHERE id=? AND changes()=1 RETURNING 1",
          )
          .bind(account.sessionId),
      ]);
      if (!removed.results.length) fail(401);
    }
    return reply(null, 204, await cookieHeaders(env));
  }
  if (!account) fail(401);
  const { id } = account;
  const proof = original(account);
  switch (action) {
    case "GET /api/v1/session":
      return reply(view(account));
    case "PATCH /api/v1/account": {
      const name = display((await body(request, ["displayName"])).displayName);
      const result = await db
        .prepare(
          `UPDATE identity_user SET name=?,updatedAt=? WHERE id=?
        AND EXISTS(${proof.sql}) RETURNING id`,
        )
        .bind(name, new Date().toISOString(), id, ...proof.args)
        .first();
      if (!result) fail(401);
      return reply({ ...view(account), displayName: name });
    }
    case "GET /api/v1/account/export": {
      const gallery = archive ? await archive(env, id) : undefined;
      const [profile, events] = await db.batch([
        db
          .prepare(
            `SELECT a.subject AS id,u.name AS displayName,u.email,u.createdAt
          FROM identity_user u JOIN identity_subject a ON a.ownerId=u.id
          WHERE u.id IN (SELECT ownerId FROM (${proof.sql}))`,
          )
          .bind(...proof.args),
        db
          .prepare(
            `SELECT event,at FROM identity_audit WHERE ownerId=? AND EXISTS(${proof.sql}) ORDER BY seq`,
          )
          .bind(id, ...proof.args),
        db
          .prepare(
            `INSERT INTO identity_audit(ownerId,event) SELECT ownerId,'export' FROM (${proof.sql})`,
          )
          .bind(...proof.args),
      ]);
      if (!profile.results[0]) fail(401);
      return reply({
        profile: profile.results[0],
        events: events.results,
        gallery,
      });
    }
    case "DELETE /api/v1/account": {
      // The cutover CHECK rejects a failed postcondition inside the same
      // batch. G performs its own assertions in the retirement trigger.
      const [deleted] = await db.batch([
        db
          .prepare(
            `DELETE FROM identity_user WHERE id=?
        AND EXISTS(${proof.sql}) RETURNING 1`,
          )
          .bind(id, ...proof.args),
        db
          .prepare(
            `INSERT INTO identity_cutover(version)
          SELECT 0 WHERE changes()=1 AND (
            NOT EXISTS(SELECT 1 FROM identity_owner WHERE id=? AND state='deleted' AND moderator=0)
            OR NOT EXISTS(SELECT 1 FROM identity_audit WHERE ownerId=? AND event='deleted')
            OR EXISTS(SELECT 1 FROM identity_subject WHERE ownerId=?)
            OR EXISTS(SELECT 1 FROM identity_session WHERE userId=?)
          )`,
          )
          .bind(id, id, id, id),
      ]);
      if (!deleted.results.length) fail(401);
      return reply(null, 204, await cookieHeaders(env));
    }
  }
}

export function createIdentity({ archive } = {}) {
  return async (request, env) => {
    try {
      return await route(request, env, archive);
    } catch (error) {
      if (error instanceof Response) return error;
      return errorReply(503);
    }
  };
}

export const identity = createIdentity();
export default { fetch: identity };
