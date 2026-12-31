# Isolated gallery version checks

Run `node tools/check.mjs G` from the repository root. These modules have no route registration, session implementation, migration or default content provider. All callers are synthetic tests. They exercise the current [Version fields](../../packages/contract/routes.ts), [API](../../contracts/api.md) and [K SDK](../../sdk/README.md).

## Inputs and trust

- Supply an active principal and a committed program separately from the five upload fields. The principal carries the stable account `id` and a trusted ZM1 `namespace`. Both must match. The namespace must fit the graph schema's 32-character limit. A hyphenated UUID does not fit. Agree on a stable one-to-one mapping before wiring identity. Never take this mapping from user input.
- `prepareDraft` accepts program bytes, graph and patch JSON text, plain notes and a provenance declaration. The provisional test envelope bounds notes to 8192 UTF-16 units and attribution to 1024. It checks license equality and a positive redistribution declaration. These checks cannot establish legal rights. The SDK compares the declared graph with the exact file. The editable patch must match the graph's patches. Store the returned canonical source privately alongside the immutable version and independently content-addressed file.
- `transition` returns a proposed Version. Publishing revalidates the saved source and bytes. Withdrawal keeps the pinned digest. The storage transaction must independently compare active ownership, state, digest and version, and enforce uniqueness and replay rules.
- `versionReader` receives separate community and inventory lookups. They return no result for unavailable visibility, or a committed row and optional current active viewer. They must enforce account and moderation decisions on each call. The object reader receives only the authorized digest and cancellation signal. Cap the stream at the pinned size before materializing it. Recheck visibility after verification. Project only Version fields and use a quoted whole-file SHA-256 ETag for bytes.
- The only numeric read fixture is a synthetic 011 vector with an independently pinned length and digest in the test. No product inventory is included. This reader neither serves the bundled first ten nor grants offline, publication, audio or install authority. Product use of 011–100 needs reviewed inventory and the shared provenance agreement.

## Pending integration

After the identity, shell and SDK prerequisites land, add migrations after identity, private object storage, same-origin handlers, error mapping, quota, moderation, idempotency and interrupted-write cleanup. Recheck against the accepted session contract and actual gallery pages, Studio and device consumers. Synthetic tests provide no evidence for those integrations.
