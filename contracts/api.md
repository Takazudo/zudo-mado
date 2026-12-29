# Local API and application adapters

The base is /api/v1. [Types](../packages/contract/routes.ts) and [dispatch](../packages/contract/routes.mjs) bind identity to A and gallery-api to G. W owns the browser router and site, G gallery, U device, S studio. W resolves route(pathname), selects a Pages adapter, awaits its disposer before the next mount and handles history and visibility. Program links /programs/:id?v=version, /studio?id=…&v=…, /device?id=…&v=…, /publish and /account support direct visits. A missing adapter must show an unavailable state. Keep query parameters out of route matching. IDs in API segments are percent-encoded once including embedded slashes. SPA detail accepts /programs/user/owner/slug. A Launch holds the verified immutable bytes. Never forward cookies, local slots or uploaded files to other origins.

D1 binding DB stores transactional identity, ownership, versions, moderation and idempotency records. A and G own migrations in db/identity and db/gallery in that order. Private R2 PROGRAMS uses content-addressed objects. Authorize reads against committed D1 visibility even when R2 keys are known. MAIL.send is an injected service, tests take one-time codes from an in-memory @example.test mailbox only. Do not log addresses, codes or sessions. Use isolated Better Auth sessions, same-origin checked mutations, secure HTTP-only SameSite cookies and no-store responses for authenticated or private data. Keep production secrets outside this workspace.

|Method and suffix|Input → success|
|---|---|
|POST /auth/register, /auth/login, /auth/resend|email and registration displayName → generic 202 {challengeId,expiresAt}. Rate limit by address and client without enumeration|
|POST /auth/verify|challengeId, code → Session with fresh cookie, single-use before expiry|
|GET /session, POST /session/renew, DELETE /session|Session, renewed Session or 204 logout|
|PATCH /account, GET /account/export, DELETE /account|displayName → Session, private archive, or revocation and 204. Delete drafts, tombstone public attribution per policy and retain audit integrity|
|GET /programs, GET /authors/:owner|q, tag, author, io, version filters → Listing of visible Version or public profile|
|POST /programs, GET /programs/:id|slug, title, license and optional forkOf digest → 201 draft, or authorized detail with current version and attribution|
|POST /programs/:id/versions|Multipart program, graph, patch, notes and provenance. Validate exact package and immutable digest with K → 201 Version|
|GET /programs/:id/versions, GET /programs/:id/versions/:version|Listing or Version. Append /bytes for application/octet-stream and quoted digest ETag|
|POST /programs/:id/versions/:version/publish or /withdraw|Expected digest and owner → updated visibility. Never replace immutable bytes. Withdraw hides public reads|
|PUT or DELETE /programs/:id/reactions/favorite|Verified member → 204. A member may change only their own reaction|
|GET or POST /sets, PUT or DELETE /sets/:id|Owner's named ordered list of {id,version,digest}. POST returns 201, replace returns saved set, delete returns 204|
|GET or POST /installs, DELETE /installs/:id|Member opt-in history of {id,version,digest,status}. No board identifier. Guest install works locally without API writes|
|POST /reports, GET /moderation, POST /moderation/:id|Target, reason → 202 report. Moderator queue and {action,reason} for suspend, remove or dismiss, immutable audit and 204|

Unless specified, return 200 JSON and UTC ISO timestamps. POST writes carry Idempotency-Key scoped to account, method and resource. Replay with the same body returns the original result, conflicting reuse returns 409. Cursor pagination sorts descending createdAt then ID ascending. Opaque next binds filters and last tuple. limit defaults to 20, range 1…50. Terminal next is null. Failures return {error:{code,message,retryable,fields?}}. Use 400 INVALID, 401 SESSION, 403 FORBIDDEN, 404 NOT_FOUND including invisible content, 409 CONFLICT, 413 SIZE, 422 ZM1 error, 429 RATE_LIMIT with Retry-After or 503 UNAVAILABLE. Retry only transient failures. Preserve client draft on error. F supplies dispatch, types and local conventions. A and G supply the actual endpoints.
