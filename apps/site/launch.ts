import { digest, unpack } from "../../packages/contract/index.mjs";
import schema from "../../contracts/graph.schema.json" with { type: "json" };
import type { Launch, Version } from "../../packages/contract/routes";

export type Entry = Readonly<
  Pick<Version, "id" | "version" | "digest" | "bytes"> & {
    read: () => Uint8Array;
  }
>;
const patterns = schema.properties.meta.properties;
const local = /^(00[1-9]|010)$/;
function requireValid(condition: unknown): asserts condition {
  if (!condition) throw Error("作品の版または内容を確認できません。");
}
function match(entry: Entry | Version, id: string, version: string) {
  requireValid(
    entry.id === id &&
      entry.version === version &&
      Number.isInteger(entry.bytes) &&
      entry.bytes > 0 &&
      entry.bytes <= 65536 &&
      /^[a-f0-9]{64}$/.test(entry.digest),
  );
}
async function verify(
  entry: Entry | Version,
  source: Uint8Array,
  signal: AbortSignal,
): Promise<Launch> {
  const { id, version, digest: hash } = entry;
  requireValid(source.byteLength === entry.bytes);
  const bytes = new Uint8Array(source);
  requireValid((await digest(bytes)).toHex() === hash);
  signal.throwIfAborted();
  const { meta } = await unpack(bytes);
  signal.throwIfAborted();
  requireValid(meta.id === id && meta.version === version);
  if (!local.test(id))
    requireValid("license" in entry && meta.license === entry.license);
  return { id, version, digest: hash, bytes };
}
export async function resolveLaunch(
  url: URL,
  signal: AbortSignal,
  catalog: readonly Entry[] = [],
) {
  signal.throwIfAborted();
  const ids = url.searchParams.getAll("id"),
    versions = url.searchParams.getAll("v");
  if (!ids.length && !versions.length) return;
  const [id] = ids,
    [version] = versions;
  requireValid(
    ids.length === 1 &&
      versions.length === 1 &&
      new RegExp(patterns.id.pattern).test(id) &&
      new RegExp(patterns.version.pattern).test(version),
  );
  if (local.test(id)) {
    const found = catalog.filter((x) => x.id === id && x.version === version);
    requireValid(found.length === 1);
    const entry = found[0];
    match(entry, id, version);
    return verify(entry, entry.read(), signal);
  }
  const base =
    "/api/v1/programs/" +
    encodeURIComponent(id) +
    "/versions/" +
    encodeURIComponent(version);
  async function get(path: string) {
    const result = await fetch(path, {
      signal,
      mode: "same-origin",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    });
    signal.throwIfAborted();
    requireValid(result.status === 200);
    return result;
  }
  const response = await get(base);
  signal.throwIfAborted();
  const entry: Version = await response.json();
  signal.throwIfAborted();
  // Public gallery launch only. Never infer owner access from a 200.
  requireValid(entry?.state === "published");
  match(entry, id, version);
  if (id.startsWith("user/")) requireValid(entry.authorId === id.split("/")[1]);
  const data = await get(base + "/bytes");
  signal.throwIfAborted();
  requireValid(
    data.headers.get("content-type")?.trim().toLowerCase() ===
      "application/octet-stream" &&
      data.headers.get("etag") === '"' + entry.digest + '"' &&
      data.body,
  );
  const reader = data.body.getReader(),
    bytes = new Uint8Array(entry.bytes);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      requireValid(offset + value.length <= entry.bytes);
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel();
  }
  signal.throwIfAborted();
  requireValid(offset === entry.bytes);
  return verify(entry, bytes, signal);
}
