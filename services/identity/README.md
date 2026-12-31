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

Session contains only id (independent self-only UUID, also profile.id in the private export), displayName, moderator and expiresAt in UTC. Display names have 1–50 code points after trimming. The first verified account has ordinary permissions. Registration with a known address logs the verified member in without overwriting their name. Login never enrolls. A resend without a challenge ID starts a login. For expired registration start again with a new key. Any successful new delivery replaces earlier pending codes. There is no public membership lookup.

Code lifetime is ten minutes with five attempts. A single D1 batch consumes a matching code, enrolls if requested, records audit events and creates exactly one session. Repeating a successful verify with the same key requires the resulting session cookie and never reissues credentials. If the cookie was lost start a new challenge. Issuance keys are scoped to route and normalized email and retained for the challenge lifetime plus an hour, subject to account removal. Conflicting reuse returns 409. Renewals are scoped to the session. Verification and renewal snapshot the original response fields that can change. A retry must still authenticate the same session. It returns the original Session body without a Set-Cookie header. Read GET /session for current values. A historical moderator flag never grants authority. A missing snapshot fails closed. Verification results cascade with either the challenge or session and renewal results cascade with the session's renewal record. These private records contain no cookies or codes. Session expiry is 30 days, renewed explicitly. Reads do not refresh. Follow the shared error envelope and Retry-After. Keep the form recoverable and announce errors in the W Notice. Use standard density, native dialog and focus return, inherited theme, keyboard and coarse controls per design/README.md.

## Isolated mail

Without mail, leave MADO_MAIL_MODE unset or disabled. New challenges return 503. Session operations remain available. Production requires `MADO_MAIL_MODE=production` and an internal `MAIL.send(to, code): Promise<void>` service binding. Resolve only after acceptance. Reject on failure. The service must keep recipient and message private, use a fixed approved sender, support only the login template, and exclude test domains. Never pass provider credentials to this adapter. Bad or absent configuration and delivery failures return a generic error. Do not log request headers, bodies, secret bindings or mail errors.

The fixture mode requires a .test HTTPS host and @example.test recipients. Inject only the in-memory mailbox from tools/local.mjs. The bundled test uses a private service binding and denies all outbound fetches. Keep tests out of deployment. The edge must supply the trusted CF-Connecting-IP. Missing values share a single quota. Issuance is limited to one per minute and five per hour per address, and 30 requests per hour per client. Rotate the signing secret separately for each environment.

## G owns content and moderation

Use `readSession(request, env)` only for the self-facing DTO. Drop old cached IDs at cutover. Never compare a Session, author name or request field to an internal owner. Check every consumer before enabling this change. The old `mayManage(session, ownerId)` comparison fails closed.

For each gallery request import `authorize` and `authority` from the identity index. Capture `const principal = await authorize(request, env)` once before asynchronous preparation. Missing sessions return null. Handle rejection Responses and fail closed on storage errors. The opaque handle is local to that request. Never log, serialize or cache it or its SQL bindings. `mayManage(principal, ownerId)` is a preliminary private comparison only.

Use `const {sql,args} = authority(principal)` to compose a parameterized `WITH actor AS (${sql})` in the final D1 statement, binding args first. The internal row contains ownerId and the current moderator flag. Join the active binding, committed object and required state in that same statement. Require an explicit moderator check and separate audit for moderation. Reauthorize replays and reads. Gate every dependent effect on the successful conditional mutation or abort the batch. A zero-row actor cannot authorize anything. Real renewals increment the session generation once. Suspension revokes sessions and challenges.

The identity deletion transaction clears challenges and checks for residual rows while the account address and session IDs are still available. A partial cleanup aborts the transaction.

G installs its issuance and retirement triggers after A. For existing owners require positive history. Missing or inconsistent issuance, binding or reservation must abort the operation without allocating a replacement. G must use the still-known binding on identity_owner.state transition to deleted to process private deletion, per-version decisions, retirement and direct unlinking atomically. G must reject partial cleanup in the same transaction. Never copy owner IDs into published records. Follow [account deletion and continued publication](../../contracts/api.md#account-deletion-and-continued-publication) including withdrawal precedence. Keep the identity tombstone and append-only event audit separate. Do not enable gallery processing without these integrations and approved purpose-specific retention and recovery controls.

Inject `createIdentity({archive})` for private gallery export. Only the server callback receives `archive(env, ownerId)`. Return the caller's permitted export without private linkage. The adapter revalidates the originating session after preparation.

## Local verification

Apply db/identity/0001_identity.sql then 0002_authorization.sql in order, each as one batch. The second backfills subjects and session generations once and checks completeness on repeat. Abort on missing aliases or collisions. Verify all consumers and existing data before any cutover. Never derive a replacement from an old ID. Rehearse rollback only on disposable synthetic D1 with tests/identity/rollback.sql. It erases the identity schema including audit history. Use reviewed forward migrations for further changes.

From the repository root after the frozen install run `node tools/check.mjs A`. Each test starts an isolated database. The suite repeats the migration on populated data, rehearses rollback and reapplication, exercises failure rollback and concurrent verification, then tests the bundled Worker. No provider changes, account credentials or live mail are needed.
