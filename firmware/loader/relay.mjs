import { canonical } from "../../sdk/index.mjs";
import { spiControl, readSpiControl } from "../../packages/contract/wire.mjs";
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
  command(type, data, offset = 0) {
    const seq = this.inner++ >>> 0;
    let packet = {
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
      requireOk(reply.epoch === this.epoch && reply.seq === outer, "SEQUENCE");
      if (reply.type === 9) continue;
      requireOk(i > 0 && reply.type === 8 && reply.packet.seq === seq, "STATE");
      const ack = reply.packet;
      if (ack.type === 16) throw Error(decode(ack.payload).code);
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
        if (retry) {
          this.epoch = (this.epoch + 1) >>> 0;
          this.seq = this.inner = 0;
          const peer = decode(this.command(1).payload);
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
            start = this.command(8, claim).offset;
            requireOk(start <= image.length, "RANGE");
            if (
              peer.pending.state === "verifiedPaused" &&
              start === image.length
            )
              return;
          } else
            requireOk(
              this.command(pair ? 13 : 3, p.request).offset === 0,
              "STALE",
            );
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
        if (!["TIMEOUT", "CRC", "SEQUENCE"].includes(e.message)) throw e;
        failure = e;
      }
    }
    throw failure;
  }
}
