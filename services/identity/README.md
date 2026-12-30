# Identity adapter for /api/v1

Mount `dispatch({identity})` using the named export from `services/identity/index.mjs`. Only the routes below are exposed. The Worker needs `nodejs_compat`, the common DB and PROGRAMS bindings, a canonical HTTPS origin without trailing slash in `MADO_ORIGIN`, and a separate random Worker secret `MADO_AUTH_SECRET` (at least 32 characters per environment). Never derive the origin from request headers. Never mount the internal Better Auth handler. Use the root lock and its Better Auth 1.7.32 D1 adapter. Only the verified email user and session models are used. There are no passwords, linked OAuth accounts or generic verification endpoints.

## W uses the same origin

Send JSON, credentials on the same origin and a fresh random UUID as `Idempotency-Key` for each logical POST. Keep the key for retries. All mutations require a matching Origin. Keep cookies browser-managed. Do not persist emails or codes in URLs, analytics, logs or web storage. Render display names as text.

| Method and path under /api/v1 | Body | Response |
|---|---|---|
| POST /auth/register | email, displayName | 202 with challengeId, expiresAt |
| POST /auth/login | email | same 202 |
| POST /auth/resend | email, challengeId of previous request | same 202, replace the challenge ID |
| POST /auth/verify | challengeId, code as a six-digit string | Session and signed cookie |
| GET /session | none | Session or 401 |
| POST /session/renew | empty or {} | Session and refreshed cookie |
| DELETE /session | none | 204, current cookie cleared |
| PATCH /account | displayName | Session |
| GET /account/export | none | private JSON with profile, events and optional gallery |
| DELETE /account | none | 204, all sessions revoked |

Session contains only id (stable owner UUID), displayName, moderator and expiresAt in UTC. Display names have 1–50 code points after trimming. The first verified account has ordinary permissions. Registration with a known address logs the verified member in without overwriting their name. Login never enrolls. A resend without a challenge ID starts a login. For expired registration start again with a new key. Any successful new delivery replaces earlier pending codes. There is no public membership lookup.

Code lifetime is ten minutes with five attempts. A single D1 batch consumes a matching code, enrolls if requested, records audit events and creates exactly one session. Repeating a successful verify with the same key requires the resulting session cookie and never reissues credentials. If the cookie was lost start a new challenge. Issuance keys are scoped to route and normalized email and retained for the challenge lifetime plus an hour, subject to account removal. Conflicting reuse returns 409. Renewals are scoped to the session. Session expiry is 30 days, renewed explicitly. Reads do not refresh. Follow the shared error envelope and Retry-After. Keep the form recoverable and announce errors in the W Notice. Use standard density, native dialog and focus return, inherited theme, keyboard and coarse controls per design/README.md.

## Isolated mail

Without mail, leave MADO_MAIL_MODE unset or disabled. New challenges return 503. Session operations remain available. Production requires `MADO_MAIL_MODE=production` and an internal `MAIL.send(to, code): Promise<void>` service binding. Resolve only after acceptance. Reject on failure. The service must keep recipient and message private, use a fixed approved sender, support only the login template, and exclude test domains. Never pass provider credentials to this adapter. Bad or absent configuration and delivery failures return a generic error. Do not log request headers, bodies, secret bindings or mail errors.

The fixture mode requires a .test HTTPS host and @example.test recipients. Inject only the in-memory mailbox from tools/local.mjs. The bundled test uses a private service binding and denies all outbound fetches. Keep tests out of deployment. The edge must supply the trusted CF-Connecting-IP. Missing values share a single quota. Issuance is limited to one per minute and five per hour per address, and 30 requests per hour per client. Rotate the signing secret separately for each environment.

## G owns content and moderation

Call `await readSession(request, env)` in the gallery adapter. It returns a Session or null, and throws a rejection Response for invalid origin/configuration. Never accept an owner or moderator flag from a body. Use `mayManage(session, ownerId)` on committed content. Recheck active ownership inside write transactions. Moderator actions require the separate moderator flag and a G audit decision. Grant and revoke via trusted administrative changes to identity_owner.moderator only. Setting identity_owner.state to suspended invalidates all sessions and outstanding challenges. Reactivation requires a new sign-in.

Reference identity_owner(id) for published attribution. Join identity_user by id only to retrieve the public name of an active owner. Never expose its email. Deletion removes identity_user, cascades through sessions, clears challenges and changes the retained owner to deleted. Render deleted attribution as 退会済み. The old ID cannot be reused through re-registration. The append-only identity_audit retains only owner, event, sequence and time.

G migrations run after identity. For private-only tables reference identity_user(id) ON DELETE CASCADE. For mixed tables install a G-owned AFTER UPDATE OF state ON identity_owner trigger WHEN NEW.state='deleted' to purge drafts, private reactions, sets and install history in the deletion transaction. Preserve immutable published versions and visibility history, including withdrawals. Keep private R2 reads gated on live D1 authorization and collect unreferenced blobs separately. Inject `createIdentity({archive})` where `archive(env, ownerId)` returns only that owner's gallery export. The default identity adapter exports identity data alone. The synthetic integration test exercises both this callback and a deletion trigger with two owners.

## Local verification

Apply db/identity/0001_identity.sql before gallery migrations. Future changes belong in numbered forward files. Rehearse rollback only against fresh disposable local D1 with tests/identity/rollback.sql. It erases the identity schema including audit history and must never be run against persistent data. For a deployed upgrade keep a private pre-migration backup and use a reviewed forward repair.

From the repository root after the frozen install run `node tools/check.mjs A`. Each test starts an isolated database. The suite repeats the migration on populated data, rehearses rollback and reapplication, exercises failure rollback and concurrent verification, then tests the bundled Worker. No provider changes, account credentials or live mail are needed.
