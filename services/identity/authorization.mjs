// Server-only. Only the exact object minted for this request is a principal.
// Neither a Session nor an object reconstructed from a receipt is accepted.
import { current } from "./session.mjs";
import { guard, fail } from "./http.mjs";

const origins = new WeakMap();

export async function authorize(request, env) {
  guard(request, env);
  const account = await current(request, env);
  if (!account) return null;
  const principal = Object.freeze(Object.create(null));
  const { id, sessionId, epoch, generation, subject } = account;
  origins.set(principal, { id, sessionId, epoch, generation, subject });
  return principal;
}

export function mayManage(principal, ownerId) {
  return origins.has(principal) && origins.get(principal).id === ownerId;
}

// Compose this SELECT as a CTE in G's conditional mutation. Its result is
// internal. G must additionally join the binding, target and preconditions.
export function authority(principal) {
  const account = origins.get(principal);
  if (!account) fail(401);
  return original(account);
}

export function original(account) {
  return {
    sql: `SELECT o.id AS ownerId,o.moderator FROM identity_owner o
      JOIN identity_user u ON u.id=o.id
      JOIN identity_session s ON s.userId=u.id
      JOIN identity_generation g ON g.sessionId=s.id
      JOIN identity_subject a ON a.ownerId=u.id
      WHERE o.id=? AND s.id=? AND g.epoch=? AND g.generation=? AND a.subject=?
      AND o.state='active' AND u.emailVerified=1
      AND julianday(s.expiresAt)>julianday('now')
      AND EXISTS(SELECT 1 FROM identity_cutover WHERE version=2)`,
    args: [
      account.id,
      account.sessionId,
      account.epoch,
      account.generation,
      account.subject,
    ],
  };
}
