import schema from "../../contracts/graph.schema.json" with { type: "json" };
import operators from "../../contracts/operators.json" with { type: "json" };
export { operators };
const utf8 = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
function check(ok, code = "FORMAT") {
  if (!ok) throw new Error(code);
}
export function canonical(x) {
  if (Array.isArray(x)) return "[" + x.map(canonical).join(",") + "]";
  if (x && typeof x === "object")
    return (
      "{" +
      Object.keys(x)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canonical(x[k]))
        .join(",") +
      "}"
    );
  if (typeof x === "string") check(x.isWellFormed());
  if (typeof x === "number") check(Number.isFinite(x));
  return JSON.stringify(x);
}
// Evaluate only the closed ZM1 schema vocabulary. No runtime code generation in Workers.
function shape(s, x) {
  if (s.enum) return check(s.enum.includes(x));
  switch (s.type) {
    case "object":
      check(
        x !== null &&
          typeof x === "object" &&
          !Array.isArray(x) &&
          Object.keys(x).length === s.required.length,
      );
      for (const key of s.required) {
        check(Object.hasOwn(x, key));
        shape(s.properties[key], x[key]);
      }
      break;
    case "array":
      check(
        Array.isArray(x) &&
          x.length >= (s.minItems ?? 0) &&
          x.length <= s.maxItems,
      );
      for (const item of x) shape(s.items, item);
      break;
    case "string":
      check(
        typeof x === "string" &&
          x.isWellFormed() &&
          [...x].length >= s.minLength &&
          [...x].length <= s.maxLength &&
          (!s.pattern || new RegExp(s.pattern).test(x)),
      );
      break;
    case "integer":
    case "number":
      check(
        Number.isFinite(x) &&
          (s.type === "number" || Number.isInteger(x)) &&
          x >= s.minimum &&
          x <= s.maximum,
      );
      break;
    default:
      throw Error("SCHEMA");
  }
}
const rank = (v) => v.split(".").reduce((n, a) => 10000 * n + Number(a), 0);
const engineVersion = new RegExp(
  schema.properties.meta.properties.version.pattern,
);
export const maxDrawCommands = 4096;
export function validate(program, version = "1.0.0", available = 255) {
  shape(schema, program);
  const { meta, nodes } = program;
  check(
    typeof version === "string" &&
      version.length <= 14 &&
      engineVersion.test(version),
    "VERSION",
  );
  check(
    Number.isInteger(available) && available >= 0 && available <= 255,
    "CAPABILITY",
  );
  check(
    44 + 16 * nodes.length + utf8.encode(canonical(meta)).length <= 65536,
    "SIZE",
  );
  check(
    rank(meta.engine.min) <= rank(version) &&
      rank(version) < rank(meta.engine.before),
    "VERSION",
  );
  check(!(meta.capabilities & ~available), "CAPABILITY");
  const { parameters, slots, presets } = meta;
  for (const [items, key] of [
    [parameters, "id"],
    [slots, "name"],
    [presets, "name"],
  ])
    check(new Set(items.map((x) => x[key])).size === items.length);
  for (const values of [
    parameters.map((x) => x.default),
    ...presets.map((p) => p.values),
  ]) {
    check(
      values.length === parameters.length &&
        parameters.every(
          ({ min, max }, i) => min <= values[i] && values[i] <= max,
        ),
      "PARAM",
    );
  }
  let memory = 0,
    cost = 0,
    required = 0;
  const draw = new Uint16Array(nodes.length);
  let drawCommands = 0;
  const types = nodes.map((n) => operators.find((t) => t.name === n.op));
  nodes.forEach(({ op, inputs, value, mode }, i) => {
    const t = types[i];
    check(mode < t.modes.length && inputs.length === t.inputs.length, "PORT");
    inputs.forEach(({ node, port }, j) => {
      check(types[node]?.outputs[port] === t.inputs[j], "PORT");
      check(
        node < i || ((op === "delay" || op === "previous") && j === 0),
        "CYCLE",
      );
    });
    if (op === "display" || t.outputs === "v") {
      // A shared layer saves storage, but each operand still executes.
      const expanded = inputs.reduce(
        (sum, input, j) => sum + (t.inputs[j] === "v" ? draw[input.node] : 0),
        1,
      );
      check(expanded <= maxDrawCommands, "BUDGET");
      draw[i] = expanded;
      if (op === "display") drawCommands = expanded;
    }
    const role =
      t.valueModes && !t.valueModes.includes(t.modes[mode])
        ? "zero"
        : t.valueRole;
    const limit = {
      lane: 16,
      parameter: parameters.length,
      slot: slots.length,
      voice: 16,
      channel: 16,
      stereoChannel: 2,
      controller: 128,
      band: 8,
    }[role];
    if (limit !== undefined) {
      check(Number.isInteger(value) && value >= 0 && value < limit, "PARAM");
    } else if (role === "frames") {
      check(Number.isInteger(value) && value >= 16 && value <= 192000, "PARAM");
      memory += 4 * value;
    } else if (role === "zero") {
      check(value === 0, "PARAM");
    } else {
      // The graph schema already bounds these two scalar roles.
      check(role === "literal" || role === "coefficient", "SCHEMA");
    }
    required |=
      {
        cv: 1,
        stereo: 2,
        midi: 4,
        send: 8,
        asset: 16,
        display: 32,
        encoder: 64,
        fft: 128,
      }[op] ?? 0;
    cost +=
      { fft: 32, field: 16, particle: 8, grain: 8, filter: 4, osc: 4, drum: 8 }[
        op
      ] ?? 1;
  });
  check(!(required & ~meta.capabilities), "CAPABILITY");
  check(cost <= 512 && memory <= 4194304, "BUDGET");
  for (const op of ["out", "display"])
    check(nodes.filter((n) => n.op === op).length === 1, "OUTPUT");
  return { cost, memory, drawCommands };
}
export async function digest(bytes) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}
export async function pack(program) {
  validate(program);
  const json = utf8.encode(canonical(program.meta));
  const length = 12 + json.length + 16 * program.nodes.length;
  check(length + 32 <= 65536, "SIZE");
  const bytes = new Uint8Array(length + 32),
    view = new DataView(bytes.buffer);
  bytes.set([77, 65, 68, 79, 1, 0]);
  view.setUint16(6, program.nodes.length, true);
  view.setUint32(8, json.length, true);
  bytes.set(json, 12);
  program.nodes.forEach(({ op, mode, value, inputs }, i) => {
    const p = 12 + json.length + i * 16;
    bytes[p] = operators.find((t) => t.name === op).opcode;
    bytes[p + 1] = mode;
    view.setFloat32(p + 2, Math.fround(value) || 0, true);
    bytes.fill(255, p + 6, p + 16);
    inputs.forEach(({ node, port }, j) =>
      bytes.set([node, port], p + 6 + 2 * j),
    );
  });
  bytes.set(await digest(bytes.subarray(0, length)), length);
  return bytes;
}
export async function unpack(bytes, version = "1.0.0", capabilities = 255) {
  check(bytes instanceof Uint8Array);
  check(bytes.length <= 65536, "SIZE");
  check(bytes.length >= 44, "TRUNCATED");
  check([77, 65, 68, 79].every((v, i) => bytes[i] === v));
  check(bytes[4] === 1 && bytes[5] === 0, "VERSION");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const count = view.getUint16(6, true),
    start = 12 + view.getUint32(8, true);
  check(start + count * 16 + 32 === bytes.length, "TRUNCATED");
  check(count >= 1 && count <= 128, "BUDGET");
  check(
    (await digest(bytes.subarray(0, -32))).every(
      (v, i) => v === bytes.at(i - 32),
    ),
    "DIGEST",
  );
  let meta;
  try {
    meta = JSON.parse(decoder.decode(bytes.subarray(12, start)));
  } catch {
    throw Error("FORMAT");
  }
  shape(schema.properties.meta, meta);
  const encoded = utf8.encode(canonical(meta));
  check(
    encoded.length === start - 12 &&
      encoded.every((b, i) => b === bytes[12 + i]),
    "CANONICAL",
  );
  const nodes = Array.from({ length: count }, (_, i) => {
    const p = start + 16 * i,
      t = operators[bytes[p] - 1];
    check(t, "OPCODE");
    for (let j = 6 + t.inputs.length * 2; j < 16; j++)
      check(bytes[p + j] === 255, "CANONICAL");
    const value = view.getFloat32(p + 2, true);
    check(!Object.is(value, -0), "CANONICAL");
    return {
      op: t.name,
      mode: bytes[p + 1],
      value,
      inputs: Array.from(t.inputs, (_, j) => ({
        node: bytes[p + 6 + 2 * j],
        port: bytes[p + 7 + 2 * j],
      })),
    };
  });
  validate({ meta, nodes }, version, capabilities);
  return { meta, nodes };
}
