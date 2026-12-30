import { start, verify, fingerprint } from "./challenge.mjs";
import { body, display, errorReply, fail, guard, reply } from "./http.mjs";
import { cookieHeaders, current, lifetime, member, view } from "./session.mjs";

export async function readSession(request, env) {
  guard(request, env);
  const account = await current(request, env);
  return account && view(account);
}

export function mayManage(session, ownerId) {
  return Boolean(session?.id && session.id === ownerId);
}

async function renew(env, account, key) {
  const db = env.DB;
  const now = Date.now(),
    time = new Date(now).toISOString();
  const expiry = new Date(now + lifetime * 1000).toISOString();
  const hash = await fingerprint(env, "renew", account.sessionId, key);
  const id = account.sessionId;
  const [, , receipt] = await db.batch([
    db
      .prepare(
        `INSERT INTO identity_renewal(sessionId,requestKey,expiresAt)
      SELECT id,?,? FROM identity_session WHERE id=? AND expiresAt>?
      ON CONFLICT DO NOTHING`,
      )
      .bind(hash, expiry, id, time),
    db
      .prepare(
        `UPDATE identity_session SET expiresAt=?,updatedAt=? WHERE id=? AND changes()=1`,
      )
      .bind(expiry, time, id),
    db
      .prepare(
        "SELECT expiresAt FROM identity_renewal WHERE sessionId=? AND requestKey=?",
      )
      .bind(id, hash),
  ]);
  const updated = await member(db, id);
  if (!updated || !receipt.results.length) fail(401);
  return reply(
    { ...view(updated), expiresAt: receipt.results[0].expiresAt },
    200,
    await cookieHeaders(env, updated.token),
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
      if (request.body) await body(request, []);
      const account = await current(request, env);
      if (!account) fail(401);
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
    if (account)
      await db.batch([
        db
          .prepare(
            "INSERT INTO identity_audit(ownerId,event) SELECT userId,'logout' FROM identity_session WHERE id=?",
          )
          .bind(account.sessionId),
        db
          .prepare("DELETE FROM identity_session WHERE id=?")
          .bind(account.sessionId),
      ]);
    return reply(null, 204, await cookieHeaders(env));
  }
  if (!account) fail(401);
  const { id, sessionId } = account;
  switch (action) {
    case "GET /api/v1/session":
      return reply(view(account));
    case "PATCH /api/v1/account": {
      const name = display((await body(request, ["displayName"])).displayName);
      const result = await db
        .prepare(
          `UPDATE identity_user SET name=?,updatedAt=? WHERE id=?
        AND EXISTS(SELECT 1 FROM identity_session WHERE id=? AND userId=? AND expiresAt>?) RETURNING id`,
        )
        .bind(
          name,
          new Date().toISOString(),
          id,
          sessionId,
          id,
          new Date().toISOString(),
        )
        .first();
      if (!result) fail(401);
      return reply({ ...view(account), displayName: name });
    }
    case "GET /api/v1/account/export": {
      const [profile, events] = await db.batch([
        db
          .prepare(
            "SELECT id,name AS displayName,email,createdAt FROM identity_user WHERE id=?",
          )
          .bind(id),
        db
          .prepare(
            "SELECT event,at FROM identity_audit WHERE ownerId=? ORDER BY seq",
          )
          .bind(id),
        db
          .prepare(
            "INSERT INTO identity_audit(ownerId,event) VALUES(?,'export')",
          )
          .bind(id),
      ]);
      if (!profile.results[0]) fail(401);
      const gallery = archive ? await archive(env, id) : undefined;
      return reply({
        profile: profile.results[0],
        events: events.results,
        gallery,
      });
    }
    case "DELETE /api/v1/account": {
      const deleted = await db
        .prepare(
          `DELETE FROM identity_user WHERE id=?
        AND EXISTS(SELECT 1 FROM identity_session WHERE id=? AND userId=? AND expiresAt>?) RETURNING id`,
        )
        .bind(id, sessionId, id, new Date().toISOString())
        .first();
      if (!deleted) fail(401);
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
