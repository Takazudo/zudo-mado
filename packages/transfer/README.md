# Local CDC program transfer (U #11)

This stage runs entirely in memory. It has no Web Serial, Web MIDI, UI, network,
production trust roots or firmware endpoint. Run `node tools/check.mjs U` from
the root. The check writes independent transfer-* and pair-* directories under
test-results/. Keep these synthetic byte traces local.

## For X

Create a VirtualDevice, then a Client with its open() exchange and the explicitly
selected board ID (testboard by default). Use inventory() to inspect the selected
board. The target reserves indexes 0–99 and 100–127. Empty rows have null
identity, zero size and empty name in this harness only. They are not programs.
The seedFactory method is solely for isolated fixture setup before connection.
Ordinary BEGIN refuses factory slots and K rejects factory IDs from uploads.
F #44 bundled Launch authorization grants no installation rights.

For an empty user slot call begin(bytes, slot), retain its claim, then
stage(claim, bytes). For replacement first backup(row), confirm the old and new
versions and supply {replace: true, backup} to begin. Store the exported bytes
separately. Stage never activates. After explicit confirmation call
activate(claim). The synthetic target's health() injects the program-load and
valid-slice outcome. It does not execute audio. Call confirm(claim) for HEALTH
and inventory reconciliation. The test suite also exports the result and
compares the entire immutable file. Low-level request uses F's numeric command
codes for slot operations and cancellation.

After disconnect() or power(), use a new explicitly bound Client. For paused
transactions use resume(claim) and continue stage at the returned offset.
A verified resume skips DATA and awaits explicit activation. During trial
advance the virtual clock with advance(ms) or deliver health independently.
Reconcile an uncertain activation through hello() and confirm(), never a second
activation. For a rolled-back installation verify the prior active row before
RESTORE. If the first installation failed on a completely empty target,
issue RESTORE with the failed claim's boardId, slot and digest. This local
generation-zero convention checks a retained checksummed identity and all
128 empty slots. It consumes the record once and returns to idle without
creating an active program or a healthy report. A factory mirror is repaired
from its verified original. SELECT and HEALTH check actual stored bytes.

Save the whole begin result across reconnects. It pins the expected program
ID and version and both firmware versions for confirmation. These additional
host expectations are excluded from RESUME. A mismatched VERIFY offset
requires reconnect and reconciliation before activation. After exhausting the retry
budget, reconnect with a new client.

## Evidence boundary

Each transfer JSON includes whole-file digests, inventory, durable phase,
generation and CDC request/reply hex. Lost responses are identified separately.
The roundtrip trace includes both SDK files. Power faults discard incomplete
journal extents or a torn marker while retaining the previous in-memory bank.
The local empty-slot, model, health and generation conventions do not extend
F's contract. The example is K's synthetic Lantern, not F's 1,500-byte record.

The separate pair test models only the published state and image boundary
vectors with patterned bytes and an exact synthetic manifest pin. Its records
show outer DATA bytes and independent inner progress. It performs no signature
verification, key operation, real SPI exchange, reboot or flash. No signature
or production update acceptance is claimed. Official firmware, real hardware,
O/E interoperability, W page integration and visuals remain separate gates.
