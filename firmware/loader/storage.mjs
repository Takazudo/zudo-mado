import { createHash } from "node:crypto";
import { crc } from "../../packages/contract/wire.mjs";
import { canonical } from "../../packages/contract/index.mjs";

export const programLimit = 65536,
  imageLimit = 2 ** 21,
  pairLimit = 2 * imageLimit;
export const factoryEnd = 100 * programLimit,
  pairBase = 0xa00000;
const snapshots = 0x1200000,
  progress = 0x1400000,
  end = 0x2000000;
const indexSize = 32768,
  sector = 4096,
  page = 256;
const marker = Buffer.from("OKAY");

export function requireOk(ok, code = "FORMAT") {
  if (!ok) throw Error(code);
}
export const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
export function address(slot, bank) {
  requireOk(bank === 0 || bank === 1, "RANGE");
  if (slot === null) return pairBase + bank * pairLimit;
  requireOk(Number.isInteger(slot) && slot >= 0 && slot < 128, "RANGE");
  if (slot < 100) {
    requireOk(!bank, "RANGE");
    return slot * programLimit;
  }
  return factoryEnd + ((slot - 100) * 2 + bank) * programLimit;
}

// NOR fault model. The protected prefix is provisioned once, outside CDC.
export class Flash {
  #data = Buffer.alloc(end, 255);
  #locked = false;
  constructor() {
    this.wear = new Uint32Array(end / sector);
  }
  provision(index, bytes) {
    requireOk(
      !this.#locked &&
        index >= 0 &&
        index < 100 &&
        bytes.length <= programLimit,
    );
    this.#data.set(bytes, address(index, 0));
  }
  seal() {
    this.#locked = true;
  }
  read(start, n) {
    requireOk(start >= 0 && n >= 0 && start + n <= end, "RANGE");
    return Buffer.from(this.#data.subarray(start, start + n));
  }
  erase(start, n) {
    requireOk(
      start >= factoryEnd &&
        !(start % sector) &&
        n > 0 &&
        !(n % sector) &&
        start + n <= end,
      "STORAGE",
    );
    for (let i = start; i < start + n; i += sector) {
      this.wear[i / sector]++;
      this.#data.fill(255, i, i + sector);
    }
  }
  program(start, bytes) {
    requireOk(start >= factoryEnd && start + bytes.length <= end, "STORAGE");
    for (let i = 0; i < bytes.length; i++) {
      requireOk((this.#data[start + i] & bytes[i]) === bytes[i], "STORAGE");
      this.#data[start + i] = bytes[i];
    }
  }
}

function readRecord(bytes) {
  if (!bytes.subarray(-4).equals(marker)) return null;
  const len = bytes.readUInt32LE();
  if (
    len > bytes.length - 12 ||
    crc(bytes.subarray(0, 4 + len)) !== bytes.readUInt32LE(4 + len)
  )
    return null;
  try {
    return JSON.parse(bytes.subarray(4, 4 + len).toString());
  } catch {
    return null;
  }
}

function append(flash, at, size, obj) {
  const data = Buffer.from(canonical(obj));
  requireOk(data.length <= size - 12, "STORAGE");
  const bytes = Buffer.alloc(8 + data.length);
  bytes.writeUInt32LE(data.length);
  bytes.set(data, 4);
  bytes.writeUInt32LE(crc(bytes.subarray(0, -4)), bytes.length - 4);
  if (size >= sector || !(at % sector)) flash.erase(at, Math.max(sector, size));
  flash.program(at, bytes);
  requireOk(flash.read(at, bytes.length).equals(bytes), "STORAGE");
  flash.program(at + size - 4, marker);
  requireOk(readRecord(flash.read(at, size)), "STORAGE");
}

// Rotate full inventory snapshots separately from the high-rate DATA log.
export class Journal {
  constructor(flash) {
    this.flash = flash;
    this.serial = 0;
    this.cursor = 0;
    for (let a = snapshots; a < progress; a += indexSize) {
      const record = readRecord(flash.read(a, indexSize));
      if (record?.serial > this.serial) {
        this.serial = record.serial;
        this.state = record.state;
      }
    }

    let last = -1;
    for (let a = progress; a < end; a += page) {
      const bytes = flash.read(a, page);
      const extent = readRecord(bytes);
      if (extent?.counter > this.cursor) {
        this.cursor = extent.counter;
        last = a;
        if (!this.state) this.serial = Math.max(this.serial, extent.serial);
        if (extent.serial === this.serial && this.state?.pending)
          this.state.pending.nextOffset = extent.nextOffset;
      }
    }
    // A torn page must be skipped. Reuse only after a full sector erase.
    if (last >= 0) {
      while (
        (this.cursor * page) % sector &&
        !flash
          .read(progress + ((this.cursor * page) % (end - progress)), page)
          .every((x) => x === 255)
      )
        this.cursor++;
    }
  }
  save(state) {
    const serial = this.serial + 1;
    append(
      this.flash,
      snapshots + ((serial * indexSize) % (progress - snapshots)),
      indexSize,
      { serial, state },
    );
    this.state = structuredClone(state);
    this.serial = serial;
  }
  extent(nextOffset) {
    const counter = this.cursor + 1;
    append(
      this.flash,
      progress + ((this.cursor * page) % (end - progress)),
      page,
      { counter, serial: this.serial, nextOffset },
    );
    this.cursor = counter;
    this.state.pending.nextOffset = nextOffset;
  }
}
