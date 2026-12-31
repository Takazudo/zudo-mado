import schema from "../../contracts/graph.schema.json" with { type: "json" };
import { canonical, parseSource, validateUpload } from "../../sdk/index.mjs";

const meta = schema.properties.meta.properties;
const idPattern = new RegExp(meta.id.pattern);
const versionPattern = new RegExp(meta.version.pattern);
const states = ["draft", "published", "withdrawn", "removed"];

export function requireValue(condition, code = "INVALID") {
  if (!condition) throw Error(code);
}

export function checkId(id) {
  requireValue(typeof id === "string" && idPattern.test(id));
}

export function checkPair(id, version) {
  checkId(id);
  requireValue(typeof version === "string" && versionPattern.test(version));
}

function text(value, max) {
  return (
    typeof value === "string" &&
    value.length <= max &&
    value.isWellFormed() &&
    value.trim().length > 0
  );
}

function fields(value, names) {
  requireValue(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === names.length &&
      names.every((name) => Object.hasOwn(value, name)),
  );
}

// Only these fields cross the Version boundary. Never spread a storage row.
export function serializeVersion(row) {
  const { id, version, authorId, license, digest, bytes, state } = row;
  checkPair(id, version);
  if (id.startsWith("user/")) requireValue(authorId === id.split("/")[1]);
  requireValue(text(authorId, 128) && text(license, 128));
  requireValue(typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest));
  requireValue(Number.isInteger(bytes) && bytes > 0 && bytes <= 65536);
  requireValue(states.includes(state));
  return Object.freeze({
    id,
    version,
    authorId,
    license,
    digest,
    bytes,
    state,
  });
}

// The caller supplies the active principal and the existing program separately.
// Its namespace must come from a trusted mapping, never from multipart fields.
function checkOwner(principal, program) {
  requireValue(principal, "SESSION");
  requireValue(
    text(principal.ownerId, 128) &&
      principal.ownerId === program.ownerId &&
      principal.namespace === program.authorId &&
      typeof principal.namespace === "string" &&
      typeof program.id === "string" &&
      idPattern.test(program.id) &&
      program.id.startsWith("user/") &&
      program.id.split("/")[1] === principal.namespace,
    "FORBIDDEN",
  );
}

export async function prepareDraft(principal, program, input) {
  checkOwner(principal, program);
  fields(input, ["program", "graph", "patch", "notes", "provenance"]);
  const { id, authorId, license } = program;
  const { notes, provenance } = input;
  requireValue(
    input.program instanceof Uint8Array && input.program.length <= 65536,
    "SIZE",
  );
  requireValue(text(notes, 8192));
  fields(provenance, ["attribution", "license", "redistributable"]);
  const attribution = provenance.attribution;
  requireValue(
    text(attribution, 1024) &&
      provenance.license === license &&
      provenance.redistributable === true,
  );
  const graph = parseSource(input.graph);
  const patch = parseSource(input.patch);
  // K snapshots bytes before awaiting, checks owner, validates the file and
  // recompiles the declared graph. No uploaded code or runtime is invoked.
  const {
    file,
    digest,
    graph: decoded,
  } = await validateUpload(input.program, graph, principal.namespace);
  requireValue(
    decoded.meta.id === id && decoded.meta.license === license,
    "CONFLICT",
  );
  requireValue(canonical(patch) === canonical(decoded.meta.patches));
  const version = serializeVersion({
    id,
    authorId,
    license,
    version: decoded.meta.version,
    bytes: file.length,
    digest,
    state: "draft",
  });
  return {
    version,
    file,
    source: canonical({
      graph,
      patch,
      notes,
      provenance: { attribution, license, redistributable: true },
    }),
  };
}

// Pure compare-and-set preconditions. Persistence must also check ownership,
// state and digest in its transaction. The last argument is the saved draft.
export async function transition(
  principal,
  row,
  expectedDigest,
  action,
  saved,
) {
  checkOwner(principal, row);
  const version = serializeVersion(row);
  requireValue(version.digest === expectedDigest, "CONFLICT");
  if (action === "publish" && version.state === "draft") {
    requireValue(saved, "UNAVAILABLE");
    const source = parseSource(saved.source);
    fields(source, ["graph", "patch", "notes", "provenance"]);
    const checked = await prepareDraft(principal, row, {
      program: saved.file,
      graph: canonical(source.graph),
      patch: canonical(source.patch),
      notes: source.notes,
      provenance: source.provenance,
    });
    requireValue(
      checked.version.digest === version.digest &&
        checked.version.version === version.version &&
        checked.version.bytes === version.bytes,
      "CONFLICT",
    );
    return serializeVersion({ ...version, state: "published" });
  }
  if (action === "withdraw" && version.state === "published")
    return serializeVersion({ ...version, state: "withdrawn" });
  throw Error("CONFLICT");
}
