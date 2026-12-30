# Local API and application adapters

The base is /api/v1. [Types](../packages/contract/routes.ts) and [dispatch](../packages/contract/routes.mjs) bind identity to A and gallery-api to G.

## Browser page lifetime

W owns history, visibility and navigation, including direct visits, reload and back/forward. Match only `route(url.pathname)`. W mounts / and /account, G mounts /programs, /programs/:id?v=version and /publish, S mounts /studio and U mounts /device. Show unavailable for a missing adapter. A page receives a dedicated root, a URL snapshot, a Launch or explicit undefined, and a required AbortSignal. W owns the controller.

1. On every replacement, advance the navigation generation and synchronously revoke the previous one, including pending resolution or mount. Abort its signal and detach its root from interaction. Only the latest generation may publish UI, change history or start work. Recheck after each await and before side effects, including in queued callbacks. Cleanup may still release resources owned by the retired page.
2. Serialize handoff. Await any pending mount and call its returned disposer exactly once, even if it resolved after cancellation. If mount fails before returning a disposer, the page itself must settle pending acquisitions and release every acquired resource before rejecting, even on cancellation. A cancelled mount can return a disposer for pending cleanup. On uncertain release, keep the resource blocked.
3. W must `await dispose()`. A synchronous return completes cleanup immediately. An asynchronous disposer must return the promise covering all cleanup, including pending acquisitions and exclusive resource release. Abort only revokes authority. While disposal is pending, block all subsequent mounts. On timeout, W shows a shell-owned recovery state and keeps waiting for the original promise. Only its fulfillment proves asynchronous release. If disposal throws or rejects, keep the shell in recovery and the resource unavailable. Never retry disposal or infer release from a timeout, another navigation or a user retry. This contract defines no idempotent retry or independent release proof. Any such recovery mechanism requires a separate explicit contract.
4. Recheck the generation before mounting the latest target. Skip superseded requests. For A → B → C during A's disposal, C waits for A and B never mounts. W must also guard its own delayed results and errors.

## Direct links and Launch

W resolves `/studio?id=…&v=…` and `/device?id=…&v=…` identically on all navigation paths. If both fields are absent, open an empty page. Otherwise require exactly one nonempty value each, a valid [ZM1](ZM1.md) ID and an exact stable version. Reject incomplete, duplicate or malformed pairs. SPA detail accepts /programs/user/owner/slug. Decode query values once and percent-encode each API segment once, including embedded slashes in the ID.

The current URL selects the requested ID and version. On every navigation, including reload and history traversal, W must resolve that pair again under current authorization. History state cannot supply or override the pair, digest, authorization or Launch. Only shareable IDs and versions belong in launch links. Never put credentials, private data, local slots or program bytes into a URL (including its fragment) or history state.

W selects the source by ID namespace. Bind every read to this navigation. Neither URL options nor history can choose a provider or a file path. Never fall back between sources.

- **Bundled first ten.** Anonymous offline Launch is limited to factory IDs `001`–`010` in an approved build. Look up the exact pair in its fixed, trusted catalog. Each unique entry pins the ID, version, byte count, whole-file digest and static reference to the reviewed local `program.mado`. Verify the inventory against the actual approved artifacts before inclusion. Never rebind a pair to new bytes. Drafts, test fixtures, uploads and mutable caches cannot establish catalog trust. Missing entries or unavailable bytes fail locally. No network, G, session or account is needed. This grants no account, audio, install or device permission.
- **Gallery.** G provides authorized version metadata and bytes through the same-origin API below. Require the quoted ETag on the bytes response to match the metadata digest. The local catalog has no HTTP response or ETag. Other factory IDs are outside this offline grant.

For both sources Launch identity is the exact tuple `(id, version, digest)`. Require the actual byte count to equal the metadata size and be at most 65536. Snapshot the bytes before asynchronous verification. Compute lowercase SHA-256 over the entire snapshot, including its trailing checksum, and require equality with the pinned metadata digest. Use ZM1 `unpack` to verify the internal checksum, format, engine range and capabilities. The requested ID and canonical version must match both the metadata and decoded package. Give each mount an independent copy of the verified snapshot without recompiling or rereading it. Apply the generation and disposal rules above throughout resolution. Discard stale successes and errors. On current failure show a recoverable error without substituting another version or a previous Launch. Never forward cookies, local slots or uploaded files to other origins.

## API bindings and endpoints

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
