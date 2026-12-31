import { readFileSync } from "node:fs";
import { local, mailbox } from "../../tools/local.mjs";
import { dispatch } from "../../packages/contract/routes.mjs";
import { createIdentity } from "../../services/identity/index.mjs";

export const origin = "https://community.example.test";
export const first = "one@example.test",
  second = "two@example.test";
export const base = readFileSync("db/identity/0001_identity.sql", "utf8");
export const forward = readFileSync(
  "db/identity/0002_authorization.sql",
  "utf8",
);
export const sql = base + "\n" + forward;
export const rollback = readFileSync("tests/identity/rollback.sql", "utf8");
export function apply(db, script) {
  return db.batch(
    script
      .trim()
      .split(/;\n(?=\n|$)|;\n(?=(?:CREATE|DROP) )/)
      .filter((s) => s.trim())
      .map((s) => db.prepare(s.trim())),
  );
}
export async function fixture(t, options) {
  const mf = local();
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  const mail = mailbox();
  const env = {
    DB: db,
    PROGRAMS: await mf.getR2Bucket("PROGRAMS"),
    MAIL: mail,
    MADO_MAIL_MODE: "fixture",
    MADO_ORIGIN: origin,
    MADO_AUTH_SECRET: crypto.randomUUID() + crypto.randomUUID(),
  };
  await apply(db, sql);
  const handler = dispatch({ identity: createIdentity(options) });
  function call(path, data, opts = {}) {
    const method = opts.method ?? (data ? "POST" : "GET");
    const headers = new Headers({
      "Content-Type": "application/json",
      Origin: origin,
      "Idempotency-Key": opts.key ?? crypto.randomUUID(),
      ...opts.headers,
    });
    if (opts.cookie) headers.set("Cookie", opts.cookie);
    if (opts.noOrigin) headers.delete("Origin");
    return handler(
      new Request((opts.host ?? origin) + "/api/v1/" + path, {
        method,
        headers,
        body: data ? JSON.stringify(data) : undefined,
      }),
      env,
      {},
    );
  }
  async function challenge(email = first, displayName = "アオ") {
    const r = await call("auth/register", { email, displayName });
    if (r.status !== 202) throw Error("registration request " + r.status);
    const { challengeId } = await r.json();
    return { challengeId, code: mail.take(email) };
  }
  async function signup(email, name) {
    const r = await call("auth/verify", await challenge(email, name));
    if (r.status !== 200) throw Error("verification " + r.status);
    return {
      session: await r.json(),
      ownerId: await db
        .prepare("SELECT id FROM identity_user WHERE email=?")
        .bind(email ?? first)
        .first("id"),
      cookie: r.headers.get("set-cookie").split(";")[0],
    };
  }
  return { call, challenge, signup, env, db, mail };
}
