import { digest, unpack } from "../../packages/contract/index.mjs";
import { budget } from "../../sdk/index.mjs";
import { checkPair, requireValue, serializeVersion } from "./version.mjs";

const headers = { "Cache-Control": "no-store" };
const hidden = () =>
  Response.json(
    {
      error: { code: "NOT_FOUND", message: "見つかりません", retryable: false },
    },
    { status: 404, headers },
  );

// No HTTP handler or default provider. Each lookup must retrieve current
// visibility and the active viewer together. Only the inventory reader may
// supply an immutable platform record. Neither reader can publish.
export function versionReader({ community, inventory, object }) {
  return async function read({ id, version, bytes = false, signal }) {
    checkPair(id, version);
    const platform = !id.startsWith("user/");
    if (platform && Number(id) <= 10) return hidden();
    const lookup = platform ? inventory : community;
    async function current() {
      signal?.throwIfAborted();
      requireValue(typeof lookup === "function", "UNAVAILABLE");
      const result = await lookup(id, version, signal);
      signal?.throwIfAborted();
      if (!result) return;
      const row = serializeVersion(result.row);
      requireValue(row.id === id && row.version === version, "CONFLICT");
      if (row.state === "published" && (platform || result.basis))
        return { row, basis: platform ? "inventory" : result.basis };
      if (
        !platform &&
        row.state === "draft" &&
        result.ownerId &&
        result.viewer?.ownerId === result.ownerId &&
        result.viewer.namespace === id.split("/")[1]
      )
        return { row, basis: result.ownerId };
    }

    const initial = await current();
    signal?.throwIfAborted();
    if (!initial) return hidden();
    const { row } = initial;
    if (!bytes) return Response.json(row, { headers });

    requireValue(typeof object === "function", "UNAVAILABLE");
    const data = await object(row.digest, signal);
    signal?.throwIfAborted();
    requireValue(
      data instanceof Uint8Array && data.length === row.bytes,
      "SIZE",
    );
    // A read needs no factory compilation or ownership grant.
    const file = new Uint8Array(data);
    requireValue((await digest(file)).toHex() === row.digest, "DIGEST");
    signal?.throwIfAborted();
    const graph = await unpack(file);
    signal?.throwIfAborted();
    budget(graph);
    const { meta } = graph;
    requireValue(
      meta.id === id &&
        meta.version === version &&
        meta.license === row.license,
      "CONFLICT",
    );
    const latest = await current();
    signal?.throwIfAborted();
    if (!latest) return hidden();
    requireValue(
      JSON.stringify(latest) === JSON.stringify(initial),
      "CONFLICT",
    );
    return new Response(file, {
      headers: {
        ...headers,
        "Content-Type": "application/octet-stream",
        ETag: '"' + row.digest + '"',
      },
    });
  };
}
