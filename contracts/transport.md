# ZM1 links and recovery

All integers little-endian. CRC-32/ISO-HDLC covers everything before the trailing u32. Reject bad CRC before using the payload. Payloads contain no native pointers or executable program images. Program identity always includes its version, full-file SHA-256, size and slot.

## RP to Seed

Target RP master, Seed slave, SPI mode 0 MSB first, DMA, one chip-select pulse per 1024-byte full-duplex exchange at 3000 exchanges/s. 24.576 Mbit/s per direction required. At 40 MHz transfer time is 204.8 μs within 333.33 μs. Lines, timing and clocks await H/O/E bench validation. Seed codec sample counter is authoritative. RP synchronizes on HELLO epoch, compares returned sample counts every block, estimates drift over 128 blocks, re-aligns at block boundaries with fixed 2-slice lead. Never move accepted events back. If skew exceeds a slice or two blocks are missed, stop and renegotiate in THRU.

Offset 0 ASCII ZM, 2 u8 major 1, 3 u8 type (1 HELLO, 2 sensor, 3 result, 4 panic, 5 fault), 4 u32 sequence, 8 u64 first sample, 16 u32 epoch, 20 u16 flags (bit 0 THRU, 1 MIX, 2 ENGINE, 3 fault, 4 frame-ready, others zero), 22 u16 event count, 24 u32 frame ID, 28 u16 tile number, 30 u16 capabilities. Bytes 32…543 carry 16×16 signed ADC mV in sample-major order or the reply's 512-byte RGB565 tile. Bytes 544…1007 carry 0…29 [events](ZM1.md) in either direction. Bytes 1008…1019 reserved zero. CRC at 1020. HELLO uses bytes 32…39 for u16 protocol minor and three u16 engine semver components instead of data. Zero all unused bytes. Sequence increments modulo 2³². Ignore duplicate blocks. On CRC or sequence gap drop incomplete frame and signal NACK, never reuse stale gates. No partial frame swaps. Tiles 0…7 each represent four adjacent rows, delivered over eight replies with matching frame ID per 100 slices. Frame-ready distinguishes valid tiles from idle traffic. Full display consumes 0.98304 Mbit/s and ADC data 12.288 Mbit/s.

## Front USB-C CDC

[Codec](../packages/contract/wire.mjs) and [independent frames](frames.json). Magic 5a4d, u8 version 1, u8 command, u32 seq, u32 byte offset, u16 payload length 0…1024, u16 zero, payload, CRC. Commands use canonical UTF-8 JSON except DATA (raw bytes) and empty requests. Reject invalid lengths before allocation. One pending request, seq increments from 0, reply echoes seq, ACK offset is next durable byte. Timeout 1 s, retry identical request at most three times then pause. Identical retries return prior ACK without reapplying. Changed replay, out-of-order offset and stale generation fail STALE. HELLO resets request numbering on reconnect.

|Code and operation|Required fields or reply|
|---|---|
|1 HELLO|Empty → boardId, model, epoch, protocol, capabilities, rpVersion, seedVersion, engine, freeBytes, generation and optional pending transfer|
|2 LIST|Offset is first slot. ACK returns slots with index, name, id, version, digest, size, active, factory and next index or null|
|3 BEGIN|boardId, generation, transferId, slot, id, version, size, digest, replace. Require explicit replacement and preflight limits|
|4 DATA, 5 VERIFY|Sequential bytes then empty request. Re-read from inactive bank, check size, digest, resources and engine before ACK|
|6 ACTIVATE, 7 CANCEL, 8 RESUME|transferId and boardId. RESUME additionally matches digest, generation and size, returns durable offset. Never auto-switch boards|
|9 SELECT, 10 REMOVE, 11 EXPORT, 12 RESTORE|boardId, slot and expected digest. Export returns DATA, restore immutable factory copy, never erase factory|
|13 PAIR, 14 HEALTH|Official signed pair manifest, then boot report with generation, rpVersion, seedVersion and both health flags|
|15 ACK, 16 NACK, 17 RENAME|ACK optional response. NACK code and expected offset. Rename uses boardId, slot, name (1…32 printable characters)|

Reserve slot indexes 0…99 for factory 001…100, 100…127 minimum for users. Do not conflate a slot with an ID. Back up bytes before replacing. Export/reinstall uses identical program format. Paired firmware only uses PAIR on a separate privileged path. Verify Ed25519 signature with an established library over canonical JSON {model,protocol,generation,rpVersion,seedVersion,rpSize,seedSize,rpDigest,seedDigest,engineMin,engineBefore,keyId}. Signature stored separately. Require trusted release key, exact board model and protocol, increasing generation, both compatible versions, installed program range and both SHA-256 values. No trusted production keys here. Isolated test keys are never release roots. Reject unsigned, downgraded or mixed pairs with SIGNATURE, VERSION or PAIR. Staged DATA covers RP then Seed contiguous ranges, no arbitrary address commands. Stop transport and select THRU throughout update.

[State vectors](transport.json) use the [transition table](../packages/contract/wire.mjs). Append checksummed progress records {generation,boardId,transferId,digest,slot,bank,nextOffset,state}. After power loss ignore torn records, select highest fully committed healthy generation. Keep last good A while writing B. Verify both images before trial, reboot once, require both health reports within 5 s, write the final commit marker last. Failed trial or timeout reverts both banks together, invalid journal enters immutable recovery and THRU. Program slot updates use the same protocol with a program-load health check. No downgrade restriction on booting the journal's previous good bank. Other named errors include CRC, RANGE, STATE, BOARD, STORAGE, TIMEOUT and BUSY. Preserve independent boot recovery. Reread LIST and compare digest after activation.
