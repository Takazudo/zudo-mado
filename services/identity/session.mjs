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
  return member(env.DB, pair.session.id);
}

export async function member(db, id) {
  return db
    .prepare(
      `SELECT u.id,u.name AS displayName,o.moderator,s.expiresAt,s.id AS sessionId,s.token
    FROM identity_session s JOIN identity_user u ON s.userId=u.id
    JOIN identity_owner o ON o.id=u.id WHERE s.id=? AND o.state='active'
    AND s.expiresAt>? AND u.emailVerified=1`,
    )
    .bind(id, new Date().toISOString())
    .first();
}

export function view({ id, displayName, moderator, expiresAt }) {
  return { id, displayName, moderator: Boolean(moderator), expiresAt };
}
