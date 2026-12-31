import { createEngine } from "../../sdk/index.mjs";
import { Engine } from "./engine.mjs";
import { Converter } from "./adapter.mjs";
let engine,
  port,
  src,
  converter,
  failed = false,
  framePending = false;
function fail(e) {
  failed = true;
  port?.close();
  postMessage({ error: e.message });
}
function emit(data) {
  if (data.frame) {
    if (framePending) return;
    framePending = true;
  }
  postMessage(data);
}
let anchor;
function fill(p) {
  if (failed) return;
  try {
    for (let i = 0; i < 10; i++) engine.step(src, i * 32, emit);
    converter.convert(src, p.audio);
    port.postMessage(p, p.transfer);
  } catch (e) {
    fail(e);
  }
}
onmessage = async ({ data }) => {
  try {
    if (data.ack) {
      framePending = false;
      return;
    }
    if (data.init) {
      const k = await createEngine(data.module, data.init.bytes, {
        factory: data.init.factory,
      });
      if (
        k.digest !== data.init.digest ||
        k.meta.id !== data.init.id ||
        k.meta.version !== data.init.version
      )
        throw Error("DIGEST");
      engine = new Engine(k);
      converter = new Converter(data.rate);
      src = new Float32Array(320);
      postMessage({ ready: k.digest });
    } else if (data.port) {
      port = data.port;
      port.onmessage = (e) =>
        typeof e.data === "string" ? fail(Error(e.data)) : fill(e.data);
      for (let i = 0; i < 8; i++) {
        const audio = new Float32Array(converter.length * 2);
        fill({ audio, transfer: [audio.buffer] });
      }
    } else if (engine) {
      if (data.time !== undefined) {
        // Re-anchor on packet timing discontinuities without reversing simultaneous input.
        const now = performance.timeOrigin + performance.now();
        if (
          !anchor ||
          Math.abs((now - anchor.t) * 48 + anchor.s - engine.first) > 480
        )
          anchor = { t: now, s: engine.first };
        data.at = Math.max(
          engine.first,
          Math.ceil((data.time - anchor.t) * 48) + anchor.s + 320,
        );
      }
      const warning = engine.admit(data);
      if (warning) postMessage({ warning });
    }
  } catch (e) {
    fail(e);
  }
};
