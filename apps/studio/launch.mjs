import { inspect } from "../../sdk/index.mjs";
export async function checked(bytes, factory = false) {
  const { file, digest, graph } = await inspect(bytes, { factory });
  return {
    id: graph.meta.id,
    version: graph.meta.version,
    digest,
    bytes: file,
    meta: graph.meta,
    factory,
  };
}

// W resolves the source. S never fetches a program or infers trust from the URL.
export async function snapshot(url, launch) {
  const ids = url.searchParams.getAll("id"),
    versions = url.searchParams.getAll("v");
  if (!ids.length && !versions.length && launch === undefined) return;
  if (!launch || ids.length !== 1 || versions.length !== 1)
    throw Error("FORMAT");
  const { id, version, digest, bytes } = launch;
  if (
    id !== ids[0] ||
    version !== versions[0] ||
    !(bytes instanceof Uint8Array) ||
    bytes.length > 65536
  )
    throw Error("FORMAT");
  // inspect copies the complete byte range synchronously before its first await.
  const entry = await checked(bytes, /^(00[1-9]|010)$/.test(id));
  if (entry.id !== id || entry.version !== version || entry.digest !== digest)
    throw Error("DIGEST");
  return entry;
}
