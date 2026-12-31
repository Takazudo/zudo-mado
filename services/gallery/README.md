# Gallery ownership and distribution

This is an isolated service boundary under [the API contract](../../contracts/api.md). It has no registered routes, production inventory or default authorization provider. Only synthetic tests instantiate it. The storage commands are private operations, not HTTP request formats.

## Verification

Run `corepack pnpm install --frozen-lockfile` and `node tools/check.mjs G` from the root. The extra cross-owner suite requires the reviewed identity implementation, migrations and test fixtures. Until those land, run it against a disposable assembly with the pinned identity commit already fetched. From the committed G checkout with the pinned Node on PATH:

```sh
set -eu
a=b63f5627d3542114be068c90bb713953b6b96970
test "$(git rev-parse "$a^{tree}")" = 3e34e20558b94293b0a078476369d1845d64fbad
mkdir -p .build
dir=$(mktemp -d .build/gallery-XXXXXXXX)
git archive HEAD tools/local.mjs packages/contract contracts sdk/index.mjs services/gallery db/gallery tests/gallery | tar -x -C "$dir"
git archive "$a" services/identity db/identity tests/identity | tar -x -C "$dir"
(cd "$dir" && node --test tests/gallery/identity.integration.mjs)
```

The second suite uses isolated Miniflare D1, private R2 and the identity fixture mailbox. It applies identity migrations 0001 and 0002 first, then the gallery batch. Repetition must never backfill an unknown issuance history. The standalone G suite cannot certify this assembly. Include the integration suite in the normal owner entry when identity is present on the shared base.

## Trust boundaries

- Inject A's server-only authorize and authority functions. Every mutation uses A's parameterized actor query at the conditional receipt insertion. Its triggers are in the same statement. The actor, self-facing Session and public author are distinct. The response contains only a public reference. The private owner and source stay out of Version and delivery metadata.
- Install the enrollment trigger before new members are created. Existing members with unknown history cannot issue. A trusted recovery check is mandatory before service use. It must establish ledger completeness, unlinking and current stops independently of the restored database. No production recovery authority is included. Test fixtures simulate this gate. Never use a request flag for it.
- One successful initial create consumes N and establishes I, the reservation and the private binding. Only a collision with an allocated or retired name may draw again. Deletion validates the live state, freezes decisions, clears private rows and retires an issued name before unlinking. Missing evidence stops distribution. Inconsistent issuance aborts deletion. Public versions have no owner foreign key. Retirement gives no account or distribution authority.
- The evidence table is a private trust input for independent, verified, non-identifying assessments only. There is no evidence-submission operation. Each assessment must cover the exact immutable version, license, terms and consent revisions, distribution surface, attribution, sources and assets. A required surface must itself be independently authorized. Aggregate multiple mandatory obligations into the reviewed source assessment. Tests provision only synthetic assessments. Do not populate this table from an upload, a license string or a checkbox. Evidence review, provenance verification, expiry rules, backup erasure and recovery require separately approved operational controls. No retention duration is assigned.
- A stop can cover a namespace, a full program ID or its exact version. The immutable stop ledger wins over frozen grants. Current rights and the required surface are rechecked after R2 reads. Known digests, a past successful publication and late evidence cannot reinstate access. Restrict normal readers to the server-selected surface and use private preview only on an authorized owner path.
- K validates the declared graph against an exact program snapshot and publication repeats this check. The provisional source envelope bounds notes to 8192 UTF-16 units and attribution to 1024. The 011 test vector stays in a separate test-only inventory. Community operations cannot select it.

## Remaining boundaries

The migration covers the tables in this candidate. Private reactions, sets, installations, search, moderation, quotas, profile and other future data require their own deletion and access checks. A failed conditional commit may leave an inaccessible R2 object. Physical collection needs shared-reference and in-progress write checks before deletion. No live processing, recovery, automatic collection, browser binding or device integration is enabled.
