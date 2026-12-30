import {
  operators,
  pack,
  unpack,
  validate,
  canonical,
  digest,
} from "../packages/contract/index.mjs";
export { operators, canonical };
export const version = "1.0.0";
export const errors =
  "OK FORMAT VERSION CAPABILITY PARAM SIZE BUDGET TRUNCATED CANONICAL DIGEST OPCODE PORT CYCLE OUTPUT TIME QUEUE ASSET".split(
    " ",
  );
export function check(result) {
  if (result) throw Error(errors[result] ?? "FORMAT");
}
export function parseSource(source) {
  if (typeof source !== "string" || source.length > 524288) throw Error("SIZE");
  const stack = [];
  for (const token of source.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}\[\]]/g)) {
    const s = token[0];
    if (s == "{" || s == "[") {
      if (stack.length >= 12) throw Error("FORMAT");
      stack.push(new Set());
    } else if (s == "}" || s == "]") stack.pop();
    else if (s.endsWith(":")) {
      const k = JSON.parse(s.slice(0, -1));
      if (!stack.length || stack.at(-1).has(k)) throw Error("CANONICAL");
      stack.at(-1).add(k);
    }
  }
  return JSON.parse(source);
}
export function builder(meta) {
  const nodes = [];
  const add = (op, mode, inputs = [], value = 0) => {
    const type = operators.find((t) => t.name === op);
    if (!type || nodes.length >= 128) throw Error("OPCODE");
    const code =
      typeof mode === "string" ? type.modes.indexOf(mode) : (mode ?? 0);
    if (
      !Number.isInteger(code) ||
      code < 0 ||
      code >= type.modes.length ||
      inputs.length !== type.inputs.length
    )
      throw Error("PORT");
    const node = nodes.length;
    nodes.push({
      op,
      mode: code,
      value,
      inputs: inputs.map((x) =>
        typeof x === "number"
          ? { node: x, port: 0 }
          : { node: x.node, port: x.port ?? 0 },
      ),
    });
    return Array.from(type.outputs, (_, port) => ({ node, port }));
  };
  return { add, graph: { meta, nodes } };
}
export function budget(graph, available = 255) {
  const limits = validate(graph, version, available);
  const count = (op) => graph.nodes.filter((n) => n.op === op).length;
  if (
    !(graph.meta.capabilities & 4) &&
    graph.nodes.some(
      (n) => n.op === "transport" || (n.op === "sequence" && n.mode === 3),
    )
  )
    throw Error("CAPABILITY");
  if (count("grain") > 16) throw Error("BUDGET");
  return {
    ...limits,
    grains: count("grain"),
    nodes: graph.nodes.length,
    queue: 256,
    perSlice: 29,
    generated: 64,
    stateLimit: 1048576,
  };
}
function ownership(meta, { factory = false, owner }) {
  const [, author] = meta.id.split("/");
  if ((!author && !factory) || (owner !== undefined && author !== owner))
    throw Error("OWNER");
}
export async function compile(graph, options = {}) {
  budget(graph, options.available);
  ownership(graph.meta, options);
  return pack(graph);
}
export async function inspect(bytes, options = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.length > 65536)
    throw Error("SIZE");
  const file = new Uint8Array(bytes);
  const graph = await unpack(file, version, options.available);
  ownership(graph.meta, options);
  const usage = budget(graph, options.available);
  return { graph, file, usage, digest: (await digest(file)).toHex() };
}
export async function validateUpload(bytes, graph, owner) {
  if (typeof owner !== "string" || !owner) throw Error("OWNER");
  const item = await inspect(bytes, { owner });
  const recompiled = await compile(graph, { owner });
  if (
    recompiled.length !== item.file.length ||
    !recompiled.every((b, i) => b === item.file[i])
  )
    throw Error("DIGEST");
  return item;
}
export function migrate(saved, prior, next, mapping = {}) {
  const a = prior.graph.meta,
    b = next.graph.meta;
  if (
    saved.digest !== prior.digest ||
    saved.version !== a.version ||
    saved.id !== a.id ||
    a.id !== b.id ||
    saved.values.length !== a.parameters.length
  )
    throw Error("VERSION");
  function valid(p, x) {
    if (!Number.isFinite(x) || x < p.min || x > p.max) throw Error("PARAM");
    return x;
  }
  const values = b.parameters.map((p) => {
    const i = a.parameters.findIndex(
      (q) => q.id === (Object.hasOwn(mapping, p.id) ? mapping[p.id] : p.id),
    );
    if (i < 0) throw Error("PARAM");
    return valid(p, valid(a.parameters[i], saved.values[i]));
  });
  return { id: b.id, version: b.version, digest: next.digest, values };
}
export function descriptor(meta) {
  const bytes = new Uint8Array(400),
    d = new DataView(bytes.buffer);
  d.setUint32(0, meta.seed, true);
  bytes.set(
    [meta.capabilities, meta.parameters.length, meta.slots.length, 0],
    4,
  );
  meta.slots.forEach(
    (s, i) => (bytes[8 + i] = ["impulse", "noise", "sine"].indexOf(s.fallback)),
  );
  meta.parameters.forEach((p, i) =>
    [p.min, p.max, p.default].forEach((x, j) =>
      d.setFloat32(16 + 12 * i + 4 * j, x, true),
    ),
  );
  return bytes;
}
export async function createEngine(module, bytes, options = {}) {
  const { graph, file, usage, digest } = await inspect(bytes, options);
  const wasm =
    module instanceof WebAssembly.Module
      ? module
      : await WebAssembly.compile(module);
  const x = (await WebAssembly.instantiate(wasm, {})).exports;
  x._initialize();
  const memory = new Uint8Array(x.memory.buffer);
  memory.set(file, x.zm_address(0));
  memory.set(descriptor(graph.meta), x.zm_address(1));
  check(x.zm_load(file.length));
  const input = memory.subarray(x.zm_address(2), x.zm_address(2) + 1136),
    output = memory.subarray(x.zm_address(3), x.zm_address(3) + 632);
  const header = new Uint8Array(416);
  header.set(memory.subarray(x.zm_address(1), x.zm_address(1) + 400));
  header.set(memory.subarray(x.zm_address(4), x.zm_address(4) + 16), 400);
  const fronts = new Map();
  const current = x.zm_front();
  fronts.set(current, new Uint16Array(x.memory.buffer, current, 2048));
  fronts.set(
    current + 4096,
    new Uint16Array(x.memory.buffer, current + 4096, 2048),
  );
  return {
    meta: graph.meta,
    usage,
    digest,
    header,
    input,
    output,
    step: x.zm_step,
    render: x.zm_render,
    attach(slot, wav) {
      if (
        !Number.isInteger(slot) ||
        slot < 0 ||
        slot >= graph.meta.slots.length
      )
        throw Error("PARAM");
      if (wav === null) return x.zm_attach(slot, 0, 0, 0);
      const { pcm, frames, rate, channels } = decodeWav(wav);
      memory.set(pcm, x.zm_pcm(slot));
      check(x.zm_attach(slot, frames, rate, channels));
    },
    front() {
      return fronts.get(x.zm_front());
    },
  };
}

export function decodeWav(wav) {
  if (!(wav instanceof Uint8Array) || wav.length < 44 || wav.length > 1048576)
    throw Error("ASSET");
  const view = new DataView(wav.buffer, wav.byteOffset, wav.length);
  const u16 = (i) => view.getUint16(i, true),
    u32 = (i) => view.getUint32(i, true);
  const tag = (i) => String.fromCharCode(...wav.subarray(i, i + 4));
  if (tag(0) !== "RIFF" || u32(4) !== wav.length - 8 || tag(8) !== "WAVE")
    throw Error("ASSET");
  let channels, rate, pcm;
  for (let i = 12; i < wav.length;) {
    if (i + 8 > wav.length) throw Error("ASSET");
    const n = u32(i + 4),
      p = i + 8;
    if (p + n + (n & 1) > wav.length) throw Error("ASSET");
    if (tag(i) === "fmt ") {
      if (rate || n < 16 || u16(p) !== 1 || u16(p + 14) !== 16)
        throw Error("ASSET");
      channels = u16(p + 2);
      rate = u32(p + 4);
      if (
        ![1, 2].includes(channels) ||
        ![44100, 48000].includes(rate) ||
        u16(p + 12) !== 2 * channels ||
        u32(p + 8) !== rate * 2 * channels
      )
        throw Error("ASSET");
    } else if (tag(i) === "data") {
      if (!rate || pcm || !n || n % (2 * channels) || n > 192000 * 2 * channels)
        throw Error("ASSET");
      pcm = wav.subarray(p, p + n);
    }
    i = p + n + (n & 1);
  }
  if (!pcm) throw Error("ASSET");
  return { pcm, frames: pcm.length / (2 * channels), rate, channels };
}
