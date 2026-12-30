function requireWire(ok, reason) {
  if (!ok) throw Error(reason);
}
export function crc(bytes) {
  let n = 0xffffffff;
  for (const byte of bytes) {
    n ^= byte;
    for (let bit = 0; bit < 8; bit++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  }
  return ~n >>> 0;
}
export function frame({ type, seq, offset = 0, payload = new Uint8Array() }) {
  requireWire(payload instanceof Uint8Array && payload.length <= 1024, "SIZE");
  for (const n of [seq, offset])
    requireWire(Number.isInteger(n) && n >= 0 && n <= 0xffffffff, "RANGE");
  requireWire(Number.isInteger(type) && type >= 1 && type <= 17, "OPCODE");
  const bytes = new Uint8Array(20 + payload.length),
    view = new DataView(bytes.buffer);
  bytes.set([90, 77, 1, type]);
  view.setUint32(4, seq, true);
  view.setUint32(8, offset, true);
  view.setUint16(12, payload.length, true);
  bytes.set(payload, 16);
  view.setUint32(bytes.length - 4, crc(bytes.subarray(0, -4)), true);
  return bytes;
}
export function readFrame(bytes) {
  requireWire(bytes.length >= 20, "TRUNCATED");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  requireWire(bytes[0] === 90 && bytes[1] === 77 && bytes[2] === 1, "VERSION");
  requireWire(bytes[3] > 0 && bytes[3] <= 17, "OPCODE");
  requireWire(!bytes[14] && !bytes[15], "FORMAT");
  requireWire(bytes.length <= 1044, "SIZE");
  requireWire(bytes.length === 20 + view.getUint16(12, true), "TRUNCATED");
  requireWire(
    crc(bytes.subarray(0, -4)) === view.getUint32(bytes.length - 4, true),
    "CRC",
  );
  return {
    type: bytes[3],
    seq: view.getUint32(4, true),
    offset: view.getUint32(8, true),
    payload: bytes.slice(16, -4),
  };
}

// A decoder belongs to one connection. A framing error poisons that connection.
export function streamDecoder(accept) {
  const bytes = new Uint8Array(1044);
  let count = 0,
    length = 16,
    closed = false;
  return {
    push(chunk) {
      requireWire(!closed, "STATE");
      try {
        for (const byte of chunk) {
          bytes[count++] = byte;
          if (count === 16) {
            length = 20 + bytes[12] + 256 * bytes[13];
            requireWire(length <= bytes.length, "SIZE");
          }
          if (count === length) {
            const packet = readFrame(bytes.subarray(0, length));
            count = 0;
            length = 16;
            accept(packet);
          }
        }
      } catch (error) {
        closed = true;
        throw error;
      }
    },
    finish() {
      closed = true;
      requireWire(!count, "TRUNCATED");
    },
  };
}

export async function readExport({ size, digest }, seq, request) {
  requireWire(Number.isInteger(size) && size >= 1 && size <= 65536, "SIZE");
  const bytes = new Uint8Array(size);
  for (let offset = 0; offset < size; offset += 1024) {
    const reply = readFrame(await request({ type: 11, seq, offset }));
    requireWire(
      reply.type === 4 && reply.seq === seq && reply.offset === offset,
      "STALE",
    );
    requireWire(reply.payload.length === Math.min(1024, size - offset), "SIZE");
    bytes.set(reply.payload, offset);
    seq = (seq + 1) >>> 0;
  }
  const actual = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  requireWire(actual.toHex() === digest, "DIGEST");
  return bytes;
}

export const nackCodes = [
  "",
  "CRC",
  "SEQUENCE",
  "EPOCH",
  "FORMAT",
  "BUSY",
  "STATE",
];
// SPI types 6–9 share a zero-filled control header, even on NACK.
export function spiControl({ type, seq, epoch, code, expected, packet }) {
  const bytes = new Uint8Array(1024),
    v = new DataView(bytes.buffer);
  requireWire([6, 7, 8, 9].includes(type), "OPCODE");
  for (const n of type === 6 ? [seq, epoch, expected] : [seq, epoch])
    requireWire(Number.isInteger(n) && n >= 0 && n <= 0xffffffff, "RANGE");
  bytes.set([90, 77, 1, type]);
  v.setUint32(4, seq, true);
  v.setUint32(16, epoch, true);
  bytes[20] = 1;
  if (type === 6) {
    const reason = nackCodes.indexOf(code);
    requireWire(reason > 0, "FORMAT");
    bytes[32] = reason;
    v.setUint32(36, expected, true);
  } else if (type === 7 || type === 8) {
    const inner = frame(packet);
    requireWire(inner.length <= 988, "SIZE");
    requireWire((type === 8) === [15, 16].includes(packet.type), "OPCODE");
    bytes.set(inner, 32);
  }
  v.setUint32(1020, crc(bytes.subarray(0, 1020)), true);
  return bytes;
}
export function readSpiControl(bytes) {
  requireWire(bytes.length === 1024, "SIZE");
  const v = new DataView(bytes.buffer, bytes.byteOffset, 1024);
  requireWire(crc(bytes.subarray(0, 1020)) === v.getUint32(1020, true), "CRC");
  const out = {
    type: bytes[3],
    seq: v.getUint32(4, true),
    epoch: v.getUint32(16, true),
  };
  if (out.type === 6) {
    out.code = nackCodes[bytes[32]];
    out.expected = v.getUint32(36, true);
  } else if (out.type === 7 || out.type === 8) {
    const length = v.getUint16(44, true);
    requireWire(length <= 968, "SIZE");
    out.packet = readFrame(bytes.subarray(32, 52 + length));
  }
  const canonical = spiControl(out);
  requireWire(
    bytes.every((b, i) => b === canonical[i]),
    "FORMAT",
  );
  return out;
}

export function resumeOffset(pending, claim, slotCount = 128) {
  requireWire(
    pending && claim && pending.boardId && pending.boardId === claim.boardId,
    "BOARD",
  );
  requireWire(["program", "pair"].includes(pending.target), "STATE");
  for (const name of [
    "generation",
    "transferId",
    "digest",
    "size",
    "target",
    "slot",
  ])
    requireWire(
      pending[name] !== undefined && pending[name] === claim[name],
      "STALE",
    );
  requireWire(["paused", "verifiedPaused"].includes(pending.state), "STATE");
  // The two records can agree on an invalid destination. Capacity comes
  // from the device inventory, never from either record.
  requireWire(
    pending.target === "pair"
      ? pending.slot === null
      : Number.isInteger(slotCount) &&
          slotCount >= 128 &&
          slotCount <= 0x100000000 &&
          Number.isInteger(pending.slot) &&
          pending.slot >= 0 &&
          pending.slot < slotCount,
    "RANGE",
  );
  requireWire(
    Number.isInteger(pending.size) &&
      pending.size > 0 &&
      pending.size <= (pending.target === "program" ? 65536 : 0xffffffff) &&
      Number.isInteger(pending.nextOffset) &&
      pending.nextOffset >= 0 &&
      pending.nextOffset <= pending.size &&
      (pending.state !== "verifiedPaused" ||
        pending.nextOffset === pending.size),
    "RANGE",
  );
  return pending.nextOffset;
}

const begin = { BEGIN: "staging", PAIR: "staging" };
export const transitions = {
  idle: { ...begin, DISCONNECT: "idle", POWER: "idle" },
  staging: {
    DATA: "staging",
    VERIFY: "verified",
    CANCEL: "idle",
    DISCONNECT: "paused",
    DIGEST: "rollback",
    POWER: "paused",
  },
  paused: {
    MATCH: "staging",
    MISMATCH: "paused",
    CANCEL: "idle",
    POWER: "paused",
    DISCONNECT: "paused",
  },
  verified: {
    ACTIVATE: "trial",
    POWER: "rollback",
    CANCEL: "idle",
    DISCONNECT: "verifiedPaused",
  },
  verifiedPaused: {
    MATCH: "verified",
    MISMATCH: "verifiedPaused",
    CANCEL: "idle",
    POWER: "rollback",
    DISCONNECT: "verifiedPaused",
  },
  trial: {
    HEALTH: "active",
    TIMEOUT: "rollback",
    POWER: "rollback",
    FAULT: "rollback",
    DISCONNECT: "trial",
  },
  rollback: {
    RESTORE: "idle",
    FAULT: "recovery",
    POWER: "rollback",
    DISCONNECT: "rollback",
  },
  recovery: { FACTORY: "idle", POWER: "recovery", DISCONNECT: "recovery" },
  active: { ...begin, POWER: "active", DISCONNECT: "active" },
};
export function step(state, event) {
  const next =
    Object.hasOwn(transitions, state) &&
    Object.hasOwn(transitions[state], event) &&
    transitions[state][event];
  requireWire(next, "STATE");
  return next;
}
