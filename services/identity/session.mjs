import { betterAuth } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { deleteSessionCookie, setSessionCookie } from "better-auth/cookies";

export const lifetime = 30 * 86400;

function auth(env, token) {
  return betterAuth({
    database: env.DB,
    secret: env.MADO_AUTH_SECRET,
    baseURL: env.MADO_ORIGIN,
    telemetry: { enabled: false },
    logger: { disabled: true },
    user: { modelName: "identity_user" },
    account: { modelName: "identity_account" },
    verification: { modelName: "identity_verification" },
    session: {
      modelName: "identity_session",
      expiresIn: lifetime,
      disableSessionRefresh: true,
      cookieCache: { enabled: false },
    },
    advanced: {
      database: { validateSchema: false },
      useSecureCookies: false,
      cookiePrefix: "__Host-mado",
      defaultCookieAttributes: {
        secure: true,
        sameSite: "strict",
        path: "/",
        httpOnly: true,
      },
    },
    plugins: [
      {
        id: "mado-session",
        endpoints: {
          writeCookie: createAuthEndpoint(
            "/mado-session",
            { method: "POST" },
            async (ctx) => {
              if (!token) {
                deleteSessionCookie(ctx);
              } else {
                const pair =
                  await ctx.context.internalAdapter.findSession(token);
                if (
                  !pair?.user.emailVerified ||
                  pair.session.expiresAt <= new Date()
                )
                  throw Error("expired");
                const maxAge = Math.floor(
                  (pair.session.expiresAt.getTime() - Date.now()) / 1000,
                );
                await setSessionCookie(ctx, pair, false, { maxAge });
              }
              return ctx.json({ success: true });
            },
          ),
        },
      },
    ],
  });
}

export async function cookieHeaders(env, token) {
  const { headers } = await auth(env, token).api.writeCookie({
    returnHeaders: true,
  });
  return headers;
}
export async function current(request, env) {
  const pair = await auth(env).api.getSession({
    headers: request.headers,
    query: { disableRefresh: true },
  });
  if (!pair?.user.emailVerified || pair.session.expiresAt <= new Date())
    return null;
  const account = await member(env.DB, pair.session.id);
  if (
    !account ||
    account.id !== pair.user.id ||
    account.token !== pair.session.token
  )
    return null;
  return account;
}

export async function member(db, id) {
  const account = await db
    .prepare(
      `SELECT (SELECT version FROM identity_cutover WHERE version=2) AS ready,u.id,a.subject,g.epoch,g.generation,u.name AS displayName,o.moderator,s.expiresAt,s.id AS sessionId,s.token
    FROM identity_session s JOIN identity_user u ON s.userId=u.id
    JOIN identity_owner o ON o.id=u.id
    LEFT JOIN identity_subject a ON a.ownerId=u.id
    LEFT JOIN identity_generation g ON g.sessionId=s.id
    WHERE s.id=? AND o.state='active'
    AND julianday(s.expiresAt)>julianday('now') AND u.emailVerified=1`,
    )
    .bind(id)
    .first();
  if (
    account &&
    (!account.ready ||
      !account.subject ||
      !account.epoch ||
      account.generation == null)
  )
    throw Error("incomplete identity");
  return account;
}

export function view({ subject, displayName, moderator, expiresAt }) {
  return { id: subject, displayName, moderator: Boolean(moderator), expiresAt };
}
