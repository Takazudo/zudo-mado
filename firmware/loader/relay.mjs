import { canonical } from "../../sdk/index.mjs";
import {
  crc,
  spiControl,
  readSpiControl,
} from "../../packages/contract/wire.mjs";
import { requireOk } from "./storage.mjs";

export const json = (value) => Buffer.from(canonical(value));
export function decode(payload) {
  let value;
  try {
    value = JSON.parse(Buffer.from(payload).toString());
  } catch {
    throw Error("FORMAT");
  }
  requireOk(json(value).equals(payload), "CANONICAL");
  return value;
}

// exchange must return one DMA result or signal loss within the caller's deadline.
export class Relay {
  constructor(exchange, epoch = 1) {
    this.exchange = exchange;
    this.epoch = epoch;
    this.seq = 0;
    this.inner = 0;
  }
  open() {
    this.epoch = (this.epoch + 1) >>> 0;
    this.inner = this.seq = 0;
    const hello = Buffer.alloc(1024);
    hello.set([90, 77, 1, 1]);
    hello.writeUInt32LE(this.epoch, 16);
    hello[20] = hello[34] = 1;
    hello[30] = 255;
    hello.writeUInt32LE(crc(hello.subarray(0, 1020)), 1020);
    for (; this.seq < 3000; this.seq++) {
      const sent = this.seq
        ? spiControl({ type: 9, seq: this.seq, epoch: this.epoch })
        : hello;
      const raw = this.exchange(sent);
      requireOk(raw?.length === 1024, "TIMEOUT");
      const reply = Buffer.from(raw);
      requireOk(
        crc(reply.subarray(0, 1020)) === reply.readUInt32LE(1020),
        "CRC",
      );
      if (reply[3] === 9) {
        readSpiControl(reply);
        continue;
      }
      // Previously armed results may drain as we enter stopped mode.
      if (reply[3] === 3 && reply.readUInt32LE(16) !== this.epoch) continue;
      if (reply[3] === 6) throw Error("SEQUENCE");
      requireOk(this.seq > 0 && reply[3] === 1, "STATE");
      this.peer = (reply.readUInt32LE(4) + 1) >>> 0;
      reply.writeUInt32LE(0, 4);
      requireOk(
        reply.subarray(0, 1020).equals(hello.subarray(0, 1020)),
        "FORMAT",
      );
      ++this.seq;
      return decode(this.command(1).payload);
    }
    throw Error("TIMEOUT");
  }
  command(type, data, offset = 0) {
    const seq = this.inner++ >>> 0;
    const packet = {
      type,
      seq,
      offset,
      payload:
        data instanceof Uint8Array
          ? data
          : data
            ? json(data)
            : new Uint8Array(),
    };
    for (let i = 0; i < 3000; i++) {
      const outer = this.seq++ >>> 0;
      const bytes = this.exchange(
        spiControl({ type: i ? 9 : 7, epoch: this.epoch, seq: outer, packet }),
      );
      requireOk(bytes, "TIMEOUT");
      const reply = readSpiControl(bytes);
      requireOk(
        reply.epoch === this.epoch && reply.seq === this.peer,
        "SEQUENCE",
      );
      this.peer = (this.peer + 1) >>> 0;
      if (reply.type === 9) continue;
      if (reply.type === 6) throw Error("SEQUENCE");
      requireOk(i > 0 && reply.type === 8 && reply.packet.seq === seq, "STATE");
      const ack = reply.packet;
      if (ack.type === 16) {
        const reason = decode(ack.payload)?.code;
        requireOk(
          typeof reason === "string" && /^[A-Z_]{2,24}$/.test(reason),
          "FORMAT",
        );
        throw Object.assign(Error(reason), { rejected: true });
      }
      return ack;
    }
    throw Error("TIMEOUT");
  }
  stage(p, bytes) {
    const pair = p.target === "pair";
    const image = bytes.subarray(pair ? p.request.manifest.rpSize : 0);
    let failure;
    for (let retry = 0; retry < 4; retry++) {
      try {
        let start = 0;
        const peer = this.open();
        requireOk(peer.boardId === p.boardId, "BOARD");
        if (peer.pending) {
          const {
            target,
            boardId,
            slot,
            transferId,
            generation,
            digest,
            size,
          } = p;
          const claim = {
            target,
            boardId,
            slot,
            transferId,
            generation,
            digest,
            size,
          };
          for (const k in claim)
            requireOk(peer.pending[k] === claim[k], "STALE");
          requireOk(
            ["paused", "verifiedPaused"].includes(peer.pending.state),
            "STATE",
          );
          start = this.command(8, claim).offset;
          requireOk(start === peer.pending.nextOffset, "STALE");
          requireOk(start <= image.length, "RANGE");
          if (peer.pending.state === "verifiedPaused") {
            requireOk(start === image.length, "STALE");
            return;
          }
        } else
          requireOk(
            this.command(pair ? 13 : 3, p.request).offset === 0,
            "STALE",
          );
        while (start < image.length) {
          const chunk = image.subarray(start, start + 968);
          const ack = this.command(4, chunk, start);
          start += chunk.length;
          requireOk(ack.offset === start, "STALE");
        }
        requireOk(this.command(5).offset === image.length, "PAIR");
        return;
      } catch (e) {
        if (e.rejected || !["TIMEOUT", "CRC", "SEQUENCE"].includes(e.message))
          throw e;
        failure = e;
      }
    }
    throw failure;
  }
}
