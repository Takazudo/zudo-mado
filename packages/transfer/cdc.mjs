import { canonical } from "../contract/index.mjs";
import {
  frame,
  readFrame,
  streamDecoder,
  readExport,
  resumeOffset,
} from "../contract/wire.mjs";
import { inspect, version } from "../../sdk/index.mjs";

export const encode = (object) => new TextEncoder().encode(canonical(object));
export function requireState(ok, code = "STATE") {
  if (!ok) throw Error(code);
}
export function decode(bytes) {
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const object = JSON.parse(raw);
  requireState(
    object &&
      typeof object === "object" &&
      !Array.isArray(object) &&
      canonical(object) === raw,
    "FORMAT",
  );
  return object;
}

// Input is a complete exchange supplied by a local byte endpoint. No port discovery.
export class Client {
  #seq = 0;
  #busy = false;
  #paused = false;
  constructor(exchange, boardId, { model = "MADO", timeout = 1000 } = {}) {
    this.exchange = exchange;
    this.boardId = boardId;
    this.model = model;
    this.timeout = timeout;
  }
  async request(type, data, offset = 0) {
    requireState(!this.#busy, "BUSY");
    requireState(!this.#paused && (type === 1 || this.board));
    const seq = this.#seq;
    const bytes = frame({
      type,
      seq,
      offset,
      payload:
        data instanceof Uint8Array
          ? data
          : data === undefined
            ? undefined
            : encode(data),
    });
    this.#busy = true;
    try {
      for (let attempt = 0; ; attempt++) {
        let timer;
        try {
          const raw = await Promise.race([
            this.exchange(bytes.slice()),
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(Error("TIMEOUT")), this.timeout);
            }),
          ]);
          const reply = readFrame(raw);
          requireState(reply.seq === seq, "STALE");
          this.#seq = (seq + 1) >>> 0;
          if (reply.type === 16)
            throw Object.assign(Error(decode(reply.payload).code), {
              offset: reply.offset,
              nack: true,
            });
          requireState(reply.type === (type === 11 ? 4 : 15), "STALE");
          if (type === 11) return raw;
          if (type === 4)
            requireState(reply.offset === offset + data.length, "STALE");
          return {
            offset: reply.offset,
            value: reply.payload.length ? decode(reply.payload) : undefined,
          };
        } catch (error) {
          if (error.nack) throw error;
          if (error.message === "TIMEOUT" && attempt < 3 && type !== 6)
            continue;
          this.#paused = true;
          throw error;
        } finally {
          clearTimeout(timer);
        }
      }
    } finally {
      this.#busy = false;
    }
  }
  async hello() {
    const { value: b } = await this.request(1);
    this.board = undefined;
    requireState(b.boardId === this.boardId && b.model === this.model, "BOARD");
    requireState(b.protocol === 1 && b.engine === version, "VERSION");
    requireState(
      Number.isSafeInteger(b.generation) &&
        b.generation >= 0 &&
        Number.isInteger(b.capabilities) &&
        b.capabilities >= 0 &&
        b.capabilities <= 255,
      "FORMAT",
    );
    this.board = b;
    return b;
  }
  async inventory() {
    const start = await this.hello();
    const slots = [];
    for (let page = 0; page < 128; page++) {
      const {
        value: { slots: rows, next },
      } = await this.request(2, undefined, slots.length);
      requireState(Array.isArray(rows) && rows.length, "RANGE");
      for (const row of rows) {
        requireState(
          row.index === slots.length && row.factory === row.index < 100,
          "RANGE",
        );
        slots.push(row);
      }
      if (next === null) {
        requireState(slots.length >= 128, "RANGE");
        const end = await this.hello();
        requireState(
          end.generation === start.generation && end.epoch === start.epoch,
          "STALE",
        );
        return slots;
      }
      requireState(next === slots.length, "RANGE");
    }
    throw Error("RANGE");
  }
  async backup(record) {
    const { index: slot, digest, size } = record;
    const bytes = await readExport(
      { size, digest },
      this.#seq,
      ({ seq, offset }) => {
        requireState(this.#seq === seq, "STALE");
        return this.request(
          11,
          { boardId: this.boardId, slot, digest },
          offset,
        );
      },
    );
    const {
      graph: { meta },
    } = await inspect(bytes, { available: this.board.capabilities });
    requireState(
      meta.id === record.id && meta.version === record.version,
      "STALE",
    );
    return bytes;
  }
  async begin(
    input,
    slot,
    { replace = false, backup, transferId = crypto.randomUUID() } = {},
  ) {
    const bytes = new Uint8Array(input);
    requireState(Number.isInteger(slot), "RANGE");
    const row = (await this.inventory())[slot];
    const snapshot = this.board;
    requireState(row && !row.factory, "RANGE");
    const {
      graph: {
        meta: { id, version },
      },
      digest,
    } = await inspect(bytes, { available: this.board.capabilities });
    if (row.size) {
      requireState(replace === true && backup instanceof Uint8Array, "STATE");
      requireState((await inspect(backup)).digest === row.digest, "STALE");
    }
    const claim = {
      boardId: this.boardId,
      generation: snapshot.generation,
      slot,
      size: bytes.length,
      digest,
      transferId,
    };
    requireState(this.board === snapshot, "STALE");
    requireState(snapshot.freeBytes >= bytes.length, "STORAGE");
    await this.request(3, { ...claim, id, version, replace });
    return Object.freeze({ ...claim, target: "program" });
  }
  async resume(claim) {
    const { pending } = await this.hello();
    requireState(
      pending && pending.generation === this.board.generation,
      "STALE",
    );
    const offset = resumeOffset(pending, claim);
    const reply = await this.request(8, claim);
    requireState(reply.offset === offset, "STALE");
    return { offset, verified: pending.state === "verifiedPaused" };
  }
  async #checkPending(claim, phase, offset) {
    requireState(claim.boardId === this.boardId, "BOARD");
    const { generation, pending } = await this.hello();
    requireState(pending?.state === phase);
    requireState(
      generation === claim.generation &&
        pending.nextOffset === offset &&
        [
          "boardId",
          "target",
          "slot",
          "generation",
          "transferId",
          "size",
          "digest",
        ].every((key) => pending[key] === claim[key]),
      "STALE",
    );
  }
  async stage(claim, input, offset = 0) {
    const bytes = new Uint8Array(input);
    requireState((await inspect(bytes)).digest === claim.digest, "STALE");
    await this.#checkPending(claim, "staging", offset);
    while (offset < bytes.length) {
      const data = bytes.slice(offset, offset + 1024);
      offset = (await this.request(4, data, offset)).offset;
    }
    await this.request(5);
  }
  async activate(claim) {
    await this.#checkPending(claim, "verified", claim.size);
    await this.request(6, {
      boardId: claim.boardId,
      transferId: claim.transferId,
    });
  }
  async confirm(claim) {
    const { value: health } = await this.request(14);
    const row = (await this.inventory())[claim.slot];
    requireState(
      claim.boardId === this.boardId &&
        health.generation === this.board.generation &&
        health.generation === claim.generation + 1 &&
        health.rpHealthy &&
        health.seedHealthy &&
        row?.active &&
        row.digest === claim.digest &&
        row.size === claim.size,
      "STATE",
    );
    return row;
  }
}

// A decoder lives for one connection. Framing failure poisons it.
export function receiver() {
  const queue = [];
  const decoder = streamDecoder((packet) => queue.push(frame(packet)));
  return {
    push: decoder.push,
    finish: decoder.finish,
    drain: () => queue.splice(0),
  };
}
