import assert from "node:assert/strict";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { createHash } from "node:crypto";
import { writeFileSync, readFileSync } from "node:fs";

export const sha = (data) => createHash("sha256").update(data).digest("hex");
export const delta = (a, b) => a.reduce((n, v, i) => n + (v !== b[i]), 0);
function u32(value) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(value);
  return b;
}
function chunk(name, ...parts) {
  const data = Buffer.concat([Buffer.from(name), ...parts]);
  return Buffer.concat([u32(data.length - 4), data, u32(crc32(data))]);
}
function rgb(v) {
  return [
    ((v >> 11) * 255) / 31,
    (((v >> 5) & 63) * 255) / 63,
    ((v & 31) * 255) / 31,
  ].map(Math.round);
}
function pixels(rows, scale, gap) {
  const w = (64 * scale + gap) * rows[0].length - gap,
    h = (32 * scale + gap) * rows.length - gap;
  const stride = w * 3 + 1;
  const raw = Buffer.alloc(stride * h);
  for (const [row, frames] of rows.entries())
    for (const [column, frame] of frames.entries()) {
      frame.forEach((v, i) => {
        const x = column * (64 * scale + gap) + (i % 64) * scale,
          y = row * (32 * scale + gap) + (i >> 6) * scale;
        const bytes = rgb(v);
        for (let dy = 0; dy < scale; dy++)
          for (let dx = 0; dx < scale; dx++)
            raw.set(bytes, (y + dy) * stride + 1 + 3 * (x + dx));
      });
    }
  return { raw, w, h };
}
function png({ raw, w, h }) {
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", u32(w), u32(h), Buffer.from([8, 2, 0, 0, 0])),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND"),
  ]);
}
export function preview(file, frame) {
  const buf = readFileSync(file);
  assert.equal(buf.readUInt32BE(16), 64);
  assert.equal(buf.readUInt32BE(20), 32);
  assert.equal(buf.toString("ascii", 37, 41), "IDAT");
  assert.deepEqual(
    inflateSync(buf.subarray(41, 41 + buf.readUInt32BE(33))),
    pixels([[frame]], 1, 0).raw,
  );
}
export function sheets(dir, rows) {
  for (const scale of [1, 2, 5])
    writeFileSync(
      dir + "/scenes-" + scale + "x.png",
      png(pixels(rows, scale, scale + 1)),
    );
}
