import schema from "../../contracts/graph.schema.json" with { type: "json" };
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

const fields = schema.properties.meta.properties;
const idPattern = new RegExp(fields.id.pattern);
const versionPattern = new RegExp(fields.version.pattern);
const isVersion = (value) =>
  typeof value === "string" && versionPattern.test(value);
const resumeFields = [
  "boardId",
  "target",
  "slot",
  "generation",
  "transferId",
  "size",
  "digest",
];

function validateRow(row, index) {
  const factory = index < 100;
  requireState(row?.index === index && row.factory === factory, "RANGE");
  requireState(
    typeof row.active === "boolean" && typeof row.name === "string",
    "FORMAT",
  );
  if (row.size === 0) {
    requireState(
      row.name === "" &&
        row.id === null &&
        row.version === null &&
        row.digest === null &&
        !row.active,
      "FORMAT",
    );
    return;
  }
  requireState(
    Number.isInteger(row.size) &&
      row.size > 0 &&
      row.size <= 65536 &&
      row.name.length > 0 &&
      typeof row.id === "string" &&
      idPattern.test(row.id) &&
      isVersion(row.version) &&
      typeof row.digest === "string" &&
      /^[0-9a-f]{64}$/.test(row.digest),
    "FORMAT",
  );
}

// Input is a complete exchange supplied by a local byte endpoint. No port discovery.
export class Client {
  #seq = 0;
  #busy = false;
  #paused = false;
  #verifySize;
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
    // A saved host claim also contains local confirmation expectations.
    if ((type === 6 || type === 7) && data?.target === "program")
      data = { boardId: data.boardId, transferId: data.transferId };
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
          if (type === 5)
            requireState(reply.offset === this.#verifySize, "STALE");
          if (type === 3 || type === 8) this.#verifySize = data.size;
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
    requireState(
      b.protocol === 1 &&
        b.engine === version &&
        isVersion(b.rpVersion) &&
        isVersion(b.seedVersion),
      "VERSION",
    );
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
        validateRow(row, slots.length);
        slots.push(row);
      }
      if (next === null) {
        requireState(slots.length >= 128, "RANGE");
        const activeCount = slots.filter((row) => row.active).length;
        requireState(
          activeCount === (slots.some((row) => row.size > 0) ? 1 : 0),
          "STATE",
        );
        const end = await this.hello();
        requireState(
          end.generation === start.generation &&
            end.epoch === start.epoch &&
            end.rpVersion === start.rpVersion &&
            end.seedVersion === start.seedVersion,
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
    // Never send replace:true based on an empty row, even if the whole
    // previous identity was stripped from the response.
    if (row.size === 0) requireState(replace === false, "STATE");
    else {
      requireState(replace === true && backup instanceof Uint8Array, "STATE");
      const prior = await inspect(backup);
      requireState(
        prior.file.length === row.size &&
          prior.digest === row.digest &&
          prior.graph.meta.id === row.id &&
          prior.graph.meta.version === row.version,
        "STALE",
      );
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
    // Keep the expected work and firmware on the host across reconnects.
    return Object.freeze({
      ...claim,
      target: "program",
      id,
      version,
      rpVersion: snapshot.rpVersion,
      seedVersion: snapshot.seedVersion,
    });
  }
  async resume(claim) {
    const { pending } = await this.hello();
    requireState(
      pending && pending.generation === this.board.generation,
      "STALE",
    );
    const offset = resumeOffset(pending, claim);
    const identity = Object.fromEntries(
      resumeFields.map((key) => [key, claim[key]]),
    );
    const reply = await this.request(8, identity);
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
        resumeFields.every((key) => pending[key] === claim[key]),
      "STALE",
    );
  }
  async stage(claim, input, offset = 0) {
    const bytes = new Uint8Array(input);
    requireState(
      bytes.length === claim.size &&
        (await inspect(bytes)).digest === claim.digest,
      "STALE",
    );
    await this.#checkPending(claim, "staging", offset);
    requireState(
      offset <= bytes.length && this.#verifySize === bytes.length,
      "STALE",
    );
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
    const initial = this.board;
    const { value: health } = await this.request(14);
    const row = (await this.inventory())[claim.slot];
    requireState(
      claim.boardId === this.boardId &&
        claim.target === "program" &&
        Number.isInteger(claim.slot) &&
        claim.slot >= 100 &&
        health?.generation === this.board.generation &&
        health.generation === claim.generation + 1 &&
        health.rpHealthy === true &&
        health.seedHealthy === true &&
        ["rpVersion", "seedVersion"].every(
          (key) =>
            health[key] === claim[key] &&
            health[key] === initial[key] &&
            health[key] === this.board[key],
        ) &&
        row?.active === true &&
        row.id === claim.id &&
        row.version === claim.version &&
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
