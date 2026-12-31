import {
  frame,
  readFrame,
  crc,
  resumeOffset,
  step,
} from "../contract/wire.mjs";
import { digest } from "../contract/index.mjs";
import { inspect, version } from "../../sdk/index.mjs";
import { encode, decode, requireState as check, receiver } from "./cdc.mjs";

const hash = async (bytes) => (await digest(bytes)).toHex();
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
function record(data) {
  return { data, sum: crc(encode(data)) };
}
function valid(entry) {
  return entry && crc(encode(entry.data)) === entry.sum;
}

async function intact(item) {
  if (!item || item.file.length !== item.size) return false;
  const copy = item.file.slice();
  return (await hash(copy)) === item.digest && same(copy, item.file);
}

// Local test target. Empty slot encoding and health responses stay in this harness.
export class VirtualDevice {
  #slots = Array(128).fill(null);
  #originals = new Map();
  #active = null;
  #generation = 0;
  #epoch = 0;
  #connection;
  #tx;
  #spare;
  #progress;
  #emptyRollback;
  #deadline;
  #now = 0;
  #state = "idle";
  constructor({
    boardId = "testboard",
    capacity = 128 * 65536,
    model = "MADO",
    capabilities = 255,
  } = {}) {
    this.info = {
      boardId,
      model,
      capabilities,
      protocol: 1,
      engine: version,
      rpVersion: "1.0.0",
      seedVersion: "1.0.0",
    };
    this.capacity = capacity;
    this.transcript = [];
  }
  get state() {
    return this.#state;
  }
  get generation() {
    return this.#generation;
  }
  get pending() {
    return this.#tx
      ? {
          ...this.#tx,
          state: this.state,
          nextOffset: this.#progress.data.nextOffset,
        }
      : undefined;
  }
  get free() {
    return (
      this.capacity -
      this.#slots.reduce((sum, s) => sum + (s?.size ?? 0), 0) -
      (this.#tx?.size ?? 0)
    );
  }
  #move(event) {
    this.#state = step(this.state, event);
  }
  #pristine() {
    return (
      this.generation === 0 &&
      this.#active === null &&
      this.#originals.size === 0 &&
      this.#slots.every((item) => item === null)
    );
  }
  #clear() {
    // On the first failed install there is no previous slot to address.
    // Retain only the failed identity, never the candidate bytes. Repeated
    // POWER in rollback must preserve this record until explicit RESTORE.
    if (this.state === "rollback" && this.#tx && this.#pristine()) {
      const { boardId, slot, digest } = this.#tx;
      this.#emptyRollback = record({ boardId, slot, digest });
    }
    this.#tx = this.#progress = this.#spare = undefined;
  }
  row(index) {
    const item = this.#slots[index];
    return {
      index,
      name: item?.name ?? "",
      id: item?.id ?? null,
      version: item?.version ?? null,
      digest: item?.digest ?? null,
      size: item?.size ?? 0,
      active: index === this.#active,
      factory: index < 100,
    };
  }
  async seedFactory(slot, bytes) {
    check(
      this.state === "idle" &&
        !this.#connection &&
        !this.#tx &&
        this.generation === 0 &&
        !this.#slots[slot],
    );
    check(Number.isInteger(slot) && slot >= 0 && slot < 100, "RANGE");
    const {
      file,
      digest,
      graph: { meta },
    } = await inspect(bytes, { factory: true });
    check(meta.id === String(slot + 1).padStart(3, "0"), "OWNER");
    const item = {
      file,
      digest,
      id: meta.id,
      version: meta.version,
      name: meta.title,
      size: file.length,
    };
    this.#originals.set(slot, item);
    this.#slots[slot] = structuredClone(item);
    this.#active ??= slot;
  }
  disconnect() {
    this.#connection = undefined;
    this.#move("DISCONNECT");
  }
  power() {
    this.#connection = undefined;
    this.#epoch++;
    this.#move("POWER");
    if (this.state === "rollback") this.#clear();
    if (this.state === "paused") {
      check(valid(this.#progress), "DIGEST");
      this.#spare.file.fill(0, this.#progress.data.nextOffset);
    }
  }
  advance(ms) {
    check(Number.isSafeInteger(ms) && ms >= 0, "RANGE");
    this.#now += ms;
    if (this.state === "trial" && this.#now >= this.#deadline) {
      this.#move("TIMEOUT");
      this.#clear();
    }
  }
  async health({ loaded = true, validSlice = true, torn = false } = {}) {
    check(this.state === "trial");
    const spare = this.#spare,
      tx = this.#tx;
    const actual = await hash(spare.file);
    check(this.state === "trial" && this.#tx === tx);
    if (!loaded || !validSlice || actual !== tx.digest) {
      this.#move("FAULT");
      this.#clear();
      return;
    }
    const marker = record({
      generation: this.generation + 1,
      slot: tx.slot,
      digest: actual,
    });
    if (torn) marker.sum ^= 1;
    if (!valid(marker)) {
      this.power();
      return;
    }
    this.#move("HEALTH");
    this.#slots[tx.slot] = spare;
    this.#active = tx.slot;
    this.#generation = marker.data.generation;
    this.#clear();
  }
  // Simulate loss after bytes reached the spare but before a complete journal record.
  tearNextExtent = false;
  corruptFactoryMirror(slot) {
    check(this.#originals.has(slot));
    this.#slots[slot].file[0] ^= 1;
  }
  corruptSpare() {
    check(this.state === "staging");
    this.#spare.file[0] ^= 1;
  }
  open({ split = 16, drop = () => false } = {}) {
    check(!this.#connection, "BUSY");
    const token = (this.#connection = {});
    const input = receiver(),
      output = receiver();
    const live = () => check(this.#connection === token, "DISCONNECT");
    let seq = 0,
      last,
      busy = false;
    function deliver(stream, bytes) {
      stream.push(bytes.slice(0, split));
      stream.push(bytes.slice(split));
      const packets = stream.drain();
      check(packets.length === 1, "FORMAT");
      return packets[0];
    }
    return async (bytes) => {
      live();
      check(!busy, "BUSY");
      busy = true;
      try {
        const raw = deliver(input, bytes),
          q = readFrame(raw);
        const nack = (code) =>
          frame({
            type: 16,
            seq: q.seq,
            offset: this.pending?.nextOffset ?? 0,
            payload: encode({ code }),
          });
        let reply;
        if (last && same(last.raw, raw)) reply = last.reply;
        else if (q.seq !== seq || (!last && q.type !== 1))
          reply = nack("STALE");
        else {
          try {
            reply = await this.#handle(q, live);
          } catch (error) {
            live();
            reply = nack(error.message);
          }
          live();
          last = { raw, reply };
          seq = (seq + 1) >>> 0;
        }
        const lost = drop(q);
        this.transcript.push({
          request: raw.toHex(),
          reply: reply.toHex(),
          lost,
          state: this.state,
          generation: this.generation,
        });
        if (lost) return new Promise(() => {});
        return deliver(output, reply);
      } catch (e) {
        if (this.#connection === token) this.disconnect();
        throw e;
      } finally {
        busy = false;
      }
    };
  }
  async #handle({ type, seq, offset, payload }, live) {
    const ack = (value, end = this.pending?.nextOffset ?? 0) =>
      frame({
        type: 15,
        seq,
        offset: end,
        payload: value === undefined ? undefined : encode(value),
      });
    if ([1, 2, 5, 14].includes(type)) check(!payload.length, "FORMAT");
    const p = type === 4 || !payload.length ? {} : decode(payload);
    if ([3, 6, 7, 8, 9, 10, 11, 12].includes(type))
      check(p.boardId === this.info.boardId, "BOARD");
    const tx = this.#tx;
    switch (type) {
      case 1:
        return ack({
          ...this.info,
          epoch: this.#epoch,
          freeBytes: this.free,
          generation: this.generation,
          ...(tx ? { pending: this.pending } : {}),
        });
      case 2: {
        check(offset < 128, "RANGE");
        const slots = [];
        for (let i = offset; i < 128; i++) {
          const row = this.row(i);
          if (encode({ slots: [...slots, row], next: 128 }).length > 1024)
            break;
          slots.push(row);
        }
        check(slots.length, "SIZE");
        const next = offset + slots.length;
        return ack({ slots, next: next === 128 ? null : next });
      }
      case 3: {
        const {
          generation,
          boardId,
          slot,
          transferId,
          digest,
          size,
          id,
          version,
          replace,
        } = p;
        step(this.state, "BEGIN");
        check(generation === this.generation, "STALE");
        check(Number.isInteger(slot) && slot >= 100 && slot < 128, "RANGE");
        check(Number.isInteger(size) && size > 0 && size <= 65536, "SIZE");
        check(size <= this.free, "STORAGE");
        check(typeof replace === "boolean" && (!this.#slots[slot] || replace));
        check(
          typeof transferId === "string" &&
            transferId &&
            typeof id === "string" &&
            typeof version === "string" &&
            typeof digest === "string" &&
            /^[0-9a-f]{64}$/.test(digest),
          "FORMAT",
        );
        const identity = {
          target: "program",
          generation,
          boardId,
          slot,
          transferId,
          digest,
          size,
        };
        check(
          encode({
            ...this.info,
            epoch: this.#epoch,
            generation,
            freeBytes: this.free,
            pending: { ...identity, state: "verifiedPaused", nextOffset: size },
          }).length <= 1024,
          "SIZE",
        );
        this.#tx = identity;
        this.#spare = { id, version, digest, size, file: new Uint8Array(size) };
        this.#progress = record({ ...identity, nextOffset: 0 });
        this.#move("BEGIN");
        return ack();
      }
      case 4: {
        step(this.state, "DATA");
        check(offset === this.pending.nextOffset, "STALE");
        const nextOffset = offset + payload.length;
        check(payload.length > 0 && nextOffset <= tx.size, "RANGE");
        this.#spare.file.set(payload, offset);
        const extent = record({ ...tx, nextOffset });
        if (this.tearNextExtent) {
          this.tearNextExtent = false;
          extent.sum ^= 1;
        }
        if (!valid(extent)) {
          this.power();
          live();
        }
        this.#progress = extent;
        this.#move("DATA");
        return ack();
      }
      case 5: {
        step(this.state, "VERIFY");
        check(this.pending.nextOffset === tx.size, "RANGE");
        const spare = this.#spare;
        try {
          check((await hash(spare.file)) === tx.digest, "DIGEST");
          const {
            graph: { meta },
          } = await inspect(spare.file, { available: this.info.capabilities });
          live();
          check(
            meta.id === spare.id && meta.version === spare.version,
            "STALE",
          );
          spare.name = meta.title;
        } catch (error) {
          live();
          this.#move("DIGEST");
          this.#clear();
          throw error;
        }
        this.#move("VERIFY");
        return ack();
      }
      case 6:
      case 7: {
        const event = type === 6 ? "ACTIVATE" : "CANCEL";
        step(this.state, event);
        check(p.transferId === tx.transferId, "STALE");
        this.#move(event);
        if (type === 7) this.#clear();
        else this.#deadline = this.#now + 5000;
        return ack();
      }
      case 8: {
        check(tx);
        const end = resumeOffset(this.pending, p);
        this.#move("MATCH");
        return ack(undefined, end);
      }
      case 9:
      case 10:
      case 11:
      case 12: {
        const { slot, digest } = p;
        check(Number.isInteger(slot) && slot >= 0 && slot < 128, "RANGE");
        if (type === 12 && this.state === "rollback" && this.#emptyRollback) {
          check(!tx && !this.#spare && !this.#progress && this.#pristine());
          check(valid(this.#emptyRollback), "DIGEST");
          const saved = this.#emptyRollback.data;
          check(
            saved.boardId === p.boardId &&
              saved.slot === slot &&
              saved.digest === digest,
            "STALE",
          );
          this.#move("RESTORE");
          this.#emptyRollback = undefined;
          return ack();
        }
        const item = this.#slots[slot];
        check(item && digest === item.digest, "STALE");
        if (type === 11) {
          check(offset % 1024 === 0 && offset < item.size, "RANGE");
          return frame({
            type: 4,
            seq,
            offset,
            payload: item.file.slice(offset, offset + 1024),
          });
        }
        check(!tx);
        if (type === 12) {
          const rollback = this.state === "rollback";
          if (rollback) check(slot === this.#active);
          const original = this.#originals.get(slot);
          // Recovery of a factory slot always uses its protected original,
          // including when its active mirror caused a failed trial.
          const source = original ?? item;
          check(rollback || original, "DIGEST");
          check(source.digest === digest && (await intact(source)), "DIGEST");
          live();
          if (original) this.#slots[slot] = structuredClone(original);
          if (rollback) this.#move("RESTORE");
        } else {
          check(["idle", "active"].includes(this.state));
          if (type === 9) {
            check(await intact(item), "DIGEST");
            live();
            this.#active = slot;
          } else {
            check(slot >= 100 && slot !== this.#active);
            this.#slots[slot] = null;
          }
          this.#generation++;
        }
        return ack();
      }
      case 14: {
        const ok =
          ["idle", "active"].includes(this.state) &&
          this.#active !== null &&
          (await intact(this.#slots[this.#active]));
        live();
        return ack({
          generation: this.generation,
          rpVersion: this.info.rpVersion,
          seedVersion: this.info.seedVersion,
          rpHealthy: ok,
          seedHealthy: ok,
        });
      }
      default:
        throw Error("STATE");
    }
  }
}
