import { crc } from "../../packages/contract/wire.mjs";
import { compile, inspect, descriptor } from "../../sdk/index.mjs";
import { writeFileSync } from "node:fs";
import monitor from "../../contracts/example.json" with { type: "json" };

// Catalog entries are immutable SDK outputs, never files from the USB drive.
export async function generate(dir) {
  const graph = structuredClone(monitor);
  graph.meta.slots = [{ name: "marker.wav", fallback: "impulse" }];
  graph.meta.capabilities |= 16 | 1 | 4 | 8;
  const add = (op, mode, value, ...refs) =>
    graph.nodes.push({
      op,
      mode,
      value,
      inputs: refs.map(([node, port = 0]) => ({ node, port })),
    }) - 1;
  const cv = add("cv", 0, 2),
    asset = add("asset", 0, 0),
    one = add("const", 0, 1);
  const left = add("sample", 1, 0, [asset], [cv, 1], [5], [one]);
  const right = add("sample", 1, 1, [asset], [cv, 1], [5], [one]);
  graph.nodes[4].inputs = [
    { node: left, port: 0 },
    { node: right, port: 0 },
  ];
  const midi = add("midi", 0, 0);
  add("send", 0, 0, [midi]);
  graph.nodes.push(graph.nodes.splice(4, 1)[0]);
  for (const n of graph.nodes)
    for (const r of n.inputs) if (r.node > 4) --r.node;
  graph.meta.id = "user/example/marker";
  const entries = [];
  let code = '#pragma once\n#include "engine.hpp"\nnamespace engine {\n';
  for (const [name, g] of [
    ["monitor", monitor],
    ["marker", graph],
  ]) {
    const file = await compile(g);
    const {
      digest,
      graph: { meta },
    } = await inspect(file);
    entries.push({ meta, digest, file });
    code +=
      "inline constexpr uint8_t " +
      name +
      "Bytes[]={" +
      file.join(",") +
      "};\n";
    code +=
      "inline constexpr uint8_t " +
      name +
      "Meta[]={" +
      descriptor(meta).join(",") +
      "};\n";
    code +=
      "inline constexpr Catalog " +
      name +
      "Image={" +
      name +
      "Bytes,sizeof " +
      name +
      "Bytes," +
      name +
      "Meta," +
      [meta.id, meta.version, digest].map((s) => JSON.stringify(s)).join(",") +
      ",{" +
      meta.slots.map((s) => JSON.stringify(s.name)).join(",") +
      "}," +
      (name === "marker") +
      "," +
      crc(file) +
      "u" +
      "};\n";
  }
  writeFileSync(dir + "/catalog.hpp", code + "}\n");
  return entries;
}
