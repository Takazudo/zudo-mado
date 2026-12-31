#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { deflateSync, crc32 } from "node:zlib";
import { createHash } from "node:crypto";
import { resolve, join } from "node:path";
import { compile, inspect, parseSource, canonical, version } from "./index.mjs";
import { example, trace } from "./example.mjs";
import { parity } from "./harness.mjs";
import { build, root } from "./build.mjs";
function png(frame) {
  const be = (n) => {
    const x = Buffer.alloc(4);
    x.writeUInt32BE(n);
    return x;
  };
  const chunk = (type, bytes) => {
    const body = Buffer.concat([Buffer.from(type), bytes]);
    return Buffer.concat([be(bytes.length), body, be(crc32(body))]);
  };
  const rgb = Buffer.alloc(32 * 193);
  frame.forEach((v, k) => {
    const p = 1 + k * 3 + Math.floor(k / 64);
    rgb[p] = Math.round(((v >> 11) * 255) / 31);
    rgb[p + 1] = Math.round((((v >> 5) & 63) * 255) / 63);
    rgb[p + 2] = Math.round(((v & 31) * 255) / 31);
  });
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk(
      "IHDR",
      Buffer.concat([be(64), be(32), Buffer.from([8, 2, 0, 0, 0])]),
    ),
    chunk("IDAT", deflateSync(rgb)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
function wrapper(graph) {
  const ids = graph.meta.parameters.map(
    ({ id }, i) => "p_" + id.replaceAll("-", "_") + "=" + i,
  );
  return `#pragma once
#include "core.hpp"
namespace patch {
enum class Param : unsigned { ${ids.join(", ")} };
inline mado::Error set(Param id, float value) { return mado::parameter(static_cast<unsigned>(id), value); }
inline constexpr unsigned nodes = ${graph.nodes.length};
inline constexpr unsigned seed = ${graph.meta.seed}u;
}
`;
}
const [cmd, path = ".", ...args] = process.argv.slice(2);
const dir = resolve(process.env.MADO_BUILD_DIR ?? join(root, ".build/zm1"));
const read = (name) => readFileSync(join(path, name));
const json = (name) =>
  parseSource(new TextDecoder("utf8", { fatal: true }).decode(read(name)));
const save = (name, data) => writeFileSync(join(path, name), data);
const options = { factory: args.includes("--factory") };
if (cmd === "init") {
  mkdirSync(path, { recursive: true });
  if (
    ["graph.json", "examples/trace.json", "README.ja.md"].some((name) =>
      existsSync(join(path, name)),
    )
  )
    throw Error("Project exists");
  mkdirSync(join(path, "examples"), { recursive: true });
  save("graph.json", JSON.stringify(example(), null, 2) + "\n");
  save("examples/trace.json", JSON.stringify(trace, null, 2) + "\n");
  save(
    "README.ja.md",
    "# 光のものさし\n\n合成テスト入力で A/B の音量と C の打音を確認します。D はピッチ、I は半音調整、II の押下で調整を解除します。MIDI 出力は明示的に有効にした場合のみです。\n",
  );
} else if (cmd === "inspect") {
  const { graph, usage, digest } = await inspect(readFileSync(path), options);
  console.log(
    JSON.stringify({ version, meta: graph.meta, usage, digest }, null, 2),
  );
} else if (["validate", "build", "test", "pack", "dev", "set"].includes(cmd)) {
  const graph = json("graph.json");
  if (cmd === "set") {
    const p = graph.meta.parameters.find((x) => x.id === args[0]);
    if (!p) throw Error("PARAM");
    p.default = Number(args[1]);
  }
  const bytes = await compile(graph, options);
  const { usage, digest } = await inspect(bytes, options);
  console.log(JSON.stringify({ version, digest, usage }));
  if (cmd === "set") save("graph.json", JSON.stringify(graph, null, 2) + "\n");
  if (!["validate", "set"].includes(cmd)) {
    save("manifest.json", canonical(graph.meta));
    save("patch.json", canonical(graph.meta.patches));
    save("program.mado", bytes);
    save("parameters.hpp", wrapper(graph));
    if (cmd !== "build") {
      if (
        !existsSync(join(dir, "native")) ||
        !existsSync(join(dir, "core.wasm"))
      )
        build(dir);
      const { frames, summary } = await parity(
        bytes,
        json("examples/trace.json"),
        { dir, ...options },
      );
      if (!frames.length || summary.held || summary.drops)
        throw Error("Incomplete trace");
      console.log(JSON.stringify(summary));
      if (cmd === "dev" || cmd === "pack") {
        save("preview.png", png(frames[Math.floor(frames.length / 2)]));
        if (cmd === "dev")
          save("report.json", JSON.stringify(summary, null, 2));
        else {
          const files = [
            "README.ja.md",
            "examples/trace.json",
            "graph.json",
            "manifest.json",
            "patch.json",
            "preview.png",
            "program.mado",
          ];
          const inventory = Object.fromEntries(
            files.map((file) => [
              file,
              createHash("sha256").update(read(file)).digest("hex"),
            ]),
          );
          save("sha256.json", canonical(inventory));
        }
      }
    }
  }
} else
  throw Error(
    "Usage: node sdk/cli.mjs init|validate|build|set|test|dev|pack DIRECTORY or inspect FILE",
  );
