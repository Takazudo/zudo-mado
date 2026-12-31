import sample from "../../contracts/example.json" with { type: "json" };
import { pack } from "../../packages/contract/index.mjs";
import { createHash } from "node:crypto";

export const owner = Object.freeze({
  ownerId: "member-a",
  namespace: "example",
});
export const other = Object.freeze({
  ownerId: "member-b",
  namespace: "second",
});
export const target = Object.freeze({
  id: sample.meta.id,
  ownerId: owner.ownerId,
  authorId: owner.namespace,
  license: sample.meta.license,
});

export async function upload(meta = {}) {
  const graph = structuredClone(sample);
  Object.assign(graph.meta, meta);
  return {
    program: await pack(graph),
    graph: JSON.stringify(graph),
    patch: JSON.stringify(graph.meta.patches),
    notes: "合成データの試験",
    provenance: {
      attribution: "Synthetic monitor",
      license: graph.meta.license,
      redistributable: true,
    },
  };
}

export const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
