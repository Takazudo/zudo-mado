import { original } from "./authorization.mjs";
import { generateRandomString, makeSignature } from "better-auth/crypto";
import { body, display, fail, reply } from "./http.mjs";
import { cookieHeaders, current, lifetime, member, view } from "./session.mjs";

export function fingerprint(env, ...values) {
  return makeSignature(
    JSON.stringify(["mado-v1", env.MADO_ORIGIN, ...values]),
    env.MADO_AUTH_SECRET,
  );
}

function address(value) {
  if (typeof value !== "string") fail(400);
  const email = value.trim().toLowerCase();
  if (
    email.length > 254 ||
    !/^[a-z0-9_+.-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email) ||
    email.startsWith(".") ||
    email.includes("..") ||
    email.includes(".@")
  )
    fail(400);
  return email;
}

function accepted(row, hash) {
  if (row.fingerprint !== hash) fail(409);
  if (row.status === "sending" || row.status === "failed") fail(503);
  return reply(
    { challengeId: row.id, expiresAt: new Date(row.expires).toISOString() },
    202,
  );
}

export async function start(request, env, action, key) {
  const input = await body(
    request,
    action === "register"
      ? ["email", "displayName"]
      : action === "resend"
        ? ["email", "challengeId"]
        : ["email"],
  );
  const email = address(input.email);
  const local = env.MADO_MAIL_MODE === "fixture";
  if (!env.MAIL?.send || (!local && env.MADO_MAIL_MODE !== "production"))
    fail(503);
  if (
    local &&
    (!new URL(env.MADO_ORIGIN).hostname.endsWith(".test") ||
      !email.endsWith("@example.test"))
  )
    fail(503);
  if (!local && email.endsWith(".test")) fail(503);
  const db = env.DB;
  const requestKey = await fingerprint(env, action, email, key);
  const hash = await fingerprint(
    env,
    action,
    email,
    input.displayName ?? null,
    input.challengeId ?? null,
  );
  const lookup = () =>
    db
      .prepare("SELECT * FROM identity_challenge WHERE requestKey=?")
      .bind(requestKey)
      .first();
  const previous = await lookup();
  if (previous) return accepted(previous, hash);
  let registration = action === "register" ? display(input.displayName) : null;
  if (action === "resend" && input.challengeId !== undefined) {
    if (typeof input.challengeId !== "string") fail(400);
    const old = await db
      .prepare(
        "SELECT registration FROM identity_challenge WHERE id=? AND email=? AND status='ready'",
      )
      .bind(input.challengeId, email)
      .first();
    if (!old) fail(400);
    registration = old.registration;
  }
  const now = Date.now(),
    expires = now + 600000;
  const id = crypto.randomUUID(),
    code = generateRandomString(6, "0-9");
  const digest = await fingerprint(env, "code", id, code);
  const client = await fingerprint(
    env,
    "client",
    request.headers.get("CF-Connecting-IP") || "unknown",
  );
  const result = await db.batch([
    db
      .prepare("DELETE FROM identity_challenge WHERE expires<?")
      .bind(now - 3600000),
    db.prepare("DELETE FROM identity_quota WHERE expires<=?").bind(now),
    db
      .prepare("DELETE FROM identity_session WHERE expiresAt<=?")
      .bind(new Date(now).toISOString()),
    db
      .prepare(
        `INSERT INTO identity_quota(client,count,expires) VALUES(?,1,?)
      ON CONFLICT(client) DO UPDATE SET count=count+1`,
      )
      .bind(client, now + 3600000),
    db
      .prepare(
        `INSERT INTO identity_challenge(id,email,registration,digest,requestKey,fingerprint,created,expires)
      SELECT ?,?,?,?,?,?,?,?
      WHERE (SELECT count FROM identity_quota WHERE client=?)<=30
      AND NOT EXISTS(SELECT 1 FROM identity_challenge WHERE email=? AND created>?)
      AND (SELECT count(*) FROM identity_challenge WHERE email=? AND created>?)<5
      ON CONFLICT(requestKey) DO NOTHING RETURNING *`,
      )
      .bind(
        id,
        email,
        registration,
        digest,
        requestKey,
        hash,
        now,
        expires,
        client,
        email,
        now - 60000,
        email,
        now - 3600000,
      ),
  ]);
  if (!result.at(-1).results.length) {
    const existing = await lookup();
    if (existing) return accepted(existing, hash);
    fail(429);
  }
  try {
    await env.MAIL.send(email, code);
  } catch {
    await db
      .prepare("UPDATE identity_challenge SET status='failed' WHERE id=?")
      .bind(id)
      .run();
    fail(503);
  }
  const [, ready] = await db.batch([
    db
      .prepare(
        "UPDATE identity_challenge SET status='replaced' WHERE email=? AND id<>? AND created<=? AND status IN ('ready','sending')",
      )
      .bind(email, id, now),
    db
      .prepare(
        "UPDATE identity_challenge SET status='ready' WHERE id=? AND status='sending' RETURNING *",
      )
      .bind(id),
  ]);
  if (!ready.results.length) fail(503);
  return accepted(ready.results[0], hash);
}

export async function verify(request, env, key) {
  const { challengeId: id, code } = await body(request, [
    "challengeId",
    "code",
  ]);
  if (
    typeof id !== "string" ||
    id.length !== 36 ||
    typeof code !== "string" ||
    !/^\d{6}$/.test(code)
  )
    fail(400);
  const db = env.DB;
  const digest = await fingerprint(env, "code", id, code);
  const redemption = await fingerprint(env, "verify", id, key);
  const now = Date.now(),
    time = new Date(now).toISOString();
  const sessionId = crypto.randomUUID();
  const expiry = new Date(now + lifetime * 1000).toISOString();
  const results = await db.batch([
    db
      .prepare(
        `UPDATE identity_challenge SET attempts=attempts+1
        WHERE id=? AND status='ready' AND expires>? AND attempts<5 AND digest<>?`,
      )
      .bind(id, now, digest),
    db
      .prepare(
        `UPDATE identity_challenge SET status='used',redemption=?,sessionId=?
        WHERE id=? AND status='ready' AND expires>? AND attempts<5 AND digest=?`,
      )
      .bind(redemption, sessionId, id, now, digest),
    db
      .prepare(
        `INSERT INTO identity_user(id,email,emailVerified,name,createdAt,updatedAt)
        SELECT ?,email,1,registration,?,? FROM identity_challenge
        WHERE id=? AND sessionId=? AND registration IS NOT NULL
        ON CONFLICT(email) DO NOTHING`,
      )
      .bind(crypto.randomUUID(), time, time, id, sessionId),
    db
      .prepare(
        `INSERT INTO identity_session(id,userId,token,createdAt,updatedAt,expiresAt)
        SELECT ?,u.id,?,?,?,? FROM identity_challenge c JOIN identity_user u ON u.email=c.email
        JOIN identity_owner o ON o.id=u.id WHERE c.id=? AND c.sessionId=? AND u.emailVerified=1 AND o.state='active'`,
      )
      .bind(
        sessionId,
        generateRandomString(40),
        time,
        time,
        expiry,
        id,
        sessionId,
      ),
    db
      .prepare(
        "SELECT sessionId FROM identity_challenge WHERE id=? AND redemption=? AND expires>?",
      )
      .bind(id, redemption, now),
  ]);
  const receipt = results.at(-1).results[0];
  if (!receipt) fail(400);
  const fresh = receipt.sessionId === sessionId;
  const account = fresh
    ? await member(db, sessionId)
    : await current(request, env);
  if (!account || account.sessionId !== receipt.sessionId) fail(400);
  const proof = original(account);
  const result = await db
    .prepare(
      `SELECT c.digest=? AS matches,v.displayName,v.moderator,v.expiresAt
    FROM identity_challenge c LEFT JOIN identity_verify_result v
      ON v.challengeId=c.id AND v.sessionId=c.sessionId
    WHERE c.id=? AND c.redemption=? AND c.sessionId=? AND c.status='used'
      AND c.expires>unixepoch('subsec')*1000 AND EXISTS(${proof.sql})`,
    )
    .bind(digest, id, redemption, account.sessionId, ...proof.args)
    .first();
  if (!result) fail(400);
  if (!result.matches) fail(409);
  if (result.displayName == null) fail(503);
  return reply(
    view({ ...result, subject: account.subject }),
    200,
    fresh ? await cookieHeaders(env, account.token) : undefined,
  );
}
