# U virtual Page handoff

Private author-local exercise based on Draft #47 at
`00f6d2b8a697ea6e45a7af68dd65c7431d08820b`. No route registration, PR update,
deployment entry, production component, external connection or permissions.

## Local binding

`apps/device/page.mjs` exports `createDevicePage({device, boardId})`.
Supply one isolated instance of the reviewed VirtualDevice and its expected
boardId. Keep the returned Page for the lifetime of that synthetic target.
Its signature follows F's Page in packages/contract/routes.ts. The supplied
device belongs exclusively to this local fixture. Never use it for hardware.

A mount receives a dedicated root, a URL snapshot, Launch or explicit
undefined, and W's AbortSignal. The author-local Japanese renderer uses only
that root. It renders a simulation label and requires explicit connection.
A local backup and an incomplete transfer receipt live in this factory's
memory across mounts. They disappear when the factory is discarded.

W remains responsible for route selection, navigation generation, history,
source and authorization checks, catalog provenance, byte-count and ETag
checks at resolution, presentation of the install queue and final product
components. W must revoke the previous generation, await the pending mount,
and await its returned disposer exactly once before any replacement.
Timeout retains the original pending promise. Rejection leaves release
unproved. The local mount lock is only a second line of defense.

The adapter snapshots Launch bytes, checks identity against the URL, verifies
the whole-file digest and unpacks the package. Numeric first-ten Launch
metadata is display-only. It cannot establish factory authority. User
replacement requires a verified full backup and explicit review of both
versions. Activation requires another foreground action. Confirmation
checks HEALTH, inventory and byte-for-byte EXPORT. Restoration of a protected
mirror reads the entire file back from the virtual target. An interrupted
transaction can resume only against its matching saved claim. A candidate
from another session stays untouched.

## Lost replies and operation end

The frozen Client owns one pending request, a one-second deadline and up to
three identical retries. ACTIVATE is never retried. Each Page delivery belongs
to one attempt and sequence. A retry or release settles the superseded delivery
and ignores its late success or failure, including after remount. After the
fourth lost reply the Page reports TIMEOUT once release completes. Abort
revokes callbacks immediately. Operation end and disposal wait for acquisition,
the bounded exchange and the actual disconnect. If disconnect stalls or fails
the original disposal remains authoritative and reuse stays blocked. Neither
end nor navigation sends CANCEL or ACTIVATE.

Stop before the first BEGIN dispatch prevents both BEGIN and CANCEL, including
during the second LIST inside Client.begin. A veto at dispatch closes the
paused Client. After dispatch, Stop waits for the in-flight step and cancels
the candidate when its identity can be confirmed. If connection is lost,
reconnect explicitly before choosing resume or cancel.

Immediately before sending BEGIN the Page saves the checked outgoing identity,
firmware versions and private source snapshot. An ambiguous response leaves a
provisional receipt. A definitive BEGIN NACK or reconnect with no pending
candidate clears that provisional receipt. HELLO and LIST must agree with the
saved board, generation, versions, target, transfer ID, slot, size and digest
before recovery. A missing BEGIN acknowledgement can match only a paused
transfer at byte zero. A different Page factory or different Launch cannot adopt the
candidate. An empty remount of the same factory can use its own receipt.
Explicitly choosing a backup on this mount binds that backup as the source.
No new transfer is synthesized from a device report. Reconnect never sends
RESUME, CANCEL or ACTIVATE automatically.

## Reproduction and evidence

Use the repository's pinned Node 26.15.0. From the local checkpoint root run
`node --test tests/transfer/page.test.mjs` or `node tools/check.mjs U` for
all transfer tests. The Page tests use a minimal nonbrowser element tree to
retain and exercise the renderer's event handlers. The actual Client and
VirtualDevice process F frames and K's synthetic Lantern bytes. Fault cases
delay real exchanges and inject virtual outcomes. Each run writes a fresh
test-results/device-page-* directory with complete synthetic CDC hex,
inventory and selected readbacks. No private records or production material
belong in these files.

Health is the target's simulated load outcome. There is no DSP, approved
factory-bank installation, browser visual/accessibility pass, hardware
evidence or product acceptance. Independent RA and later W binding remain
separate. Keep this checkpoint local.
