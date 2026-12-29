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
export const transitions = {
  idle: { BEGIN: "staging" },
  staging: {
    DATA: "staging",
    VERIFY: "verified",
    CANCEL: "idle",
    DISCONNECT: "paused",
    DIGEST: "rollback",
    POWER: "paused",
  },
  paused: { MATCH: "staging", MISMATCH: "paused", CANCEL: "idle" },
  verified: { ACTIVATE: "trial", POWER: "rollback", CANCEL: "idle" },
  trial: { HEALTH: "active", TIMEOUT: "rollback", POWER: "rollback" },
  rollback: { RESTORE: "idle", FAULT: "recovery" },
  recovery: { FACTORY: "idle" },
  active: { BEGIN: "staging", POWER: "active" },
};
export function step(state, event) {
  const next =
    Object.hasOwn(transitions, state) &&
    Object.hasOwn(transitions[state], event) &&
    transitions[state][event];
  requireWire(next, "STATE");
  return next;
}
