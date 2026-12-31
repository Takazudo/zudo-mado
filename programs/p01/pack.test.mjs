import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { resolve } from "node:path";
import { build } from "../../sdk/build.mjs";
import { parity } from "../../sdk/harness.mjs";
import { canonical, compile, inspect, parseSource } from "../../sdk/index.mjs";
import { ids } from "./author.mjs";
import { delta, sha, preview, sheets } from "./evidence.mjs";
import { verifyResponse } from "./responses.mjs";

const root = "programs/p01";
const catalog = readFileSync("contracts/catalog.tsv", "utf8").split("\n");
let dir, report;
const rows = [],
  audio = [],
  visual = [],
  events = [];
before(() => {
  mkdirSync(".build", { recursive: true });
  mkdirSync("test-results", { recursive: true });
  dir = resolve(mkdtempSync(".build/p01-"));
  report = mkdtempSync("test-results/p01-");
  console.log("P01 evidence", report);
  build(dir);
});
after(() => {
  if (dir) rmSync(dir, { recursive: true });
});
for (const id of ids)
  test(id + " • factory bundle, ten seconds and controls", async () => {
    const read = (name) => readFileSync(root + "/" + id + "/" + name);
    const json = (name) => parseSource(read(name).toString());
    const { compose, trace } = await import("./" + id + "/source.mjs");
    const graph = json("graph.json");
    assert.deepEqual(graph, compose());
    assert.equal(graph.meta.id, id);
    const [title, ops] = catalog[Number(id) - 1].split("\t");
    assert.equal(title, id + " " + graph.meta.title);
    for (const op of ops.split(" "))
      assert.ok(
        graph.nodes.some((node) => node.op === op),
        op,
      );
    assert.equal(read("manifest.json").toString(), canonical(graph.meta));
    assert.equal(read("patch.json").toString(), canonical(graph.meta.patches));
    assert.deepEqual(json("examples/trace.json"), trace);
    const inventory = json("sha256.json");
    const files = [
      "graph.json",
      "manifest.json",
      "patch.json",
      "preview.png",
      "program.mado",
      "examples/trace.json",
      "README.ja.md",
    ];
    assert.deepEqual(
      inventory,
      Object.fromEntries(files.map((name) => [name, sha(read(name))])),
    );
    const bytes = read("program.mado");
    assert.ok(bytes.equals(await compile(graph, { factory: true })));
    await assert.rejects(compile(graph));
    const { digest } = await inspect(bytes, { factory: true });
    const run = (trace, source = bytes) =>
      parity(source, trace, { dir, factory: true });
    const result = await run(trace);
    const { summary, frames } = result;
    assert.equal(trace.samples, 480000);
    assert.equal(frames.length, 300);
    assert.equal(summary.held, 0);
    assert.equal(summary.drops, 0);
    assert.deepEqual(summary.warnings, id === "009" ? ["ASSET"] : []);
    assert.ok(summary.peak > 0.01 && summary.peak <= 1);
    assert.ok(result.audio.subarray(448000 * 2).every((x) => x === 0));
    const { memory, dspBytes, cost, drawCommands, actions } = summary.usage;
    assert.ok(
      memory <= 4194304 &&
        dspBytes <= 1048576 &&
        cost <= 512 &&
        drawCommands <= 4096 &&
        actions <= 64,
    );
    const phases = [0, 150, 180, 281];
    const row = phases.map((i) => frames[i]);
    preview(root + "/" + id + "/preview.png", row[1]);
    const changes = row.map((f) => delta(f, row[1]));
    assert.ok(
      changes[0] > 0 && changes[2] > 0 && changes[3] > 0,
      JSON.stringify(changes),
    );
    const distinct = new Set(summary.pixels).size;
    assert.ok(distinct >= 3);
    rows.push(row);
    audio.push({
      id,
      digest,
      sha256: summary.audio,
      peak: summary.peak,
      maxError: summary.maxError,
    });
    visual.push({
      id,
      frames: frames.length,
      distinct,
      phases,
      changedVsPreview: changes,
      sha256: sha(summary.pixels.join("")),
    });
    events.push({
      id,
      changes: trace.changes.length,
      eventsIn: trace.events.length,
      sent: result.events,
      held: summary.held,
      drops: summary.drops,
      warnings: summary.warnings,
      sha256: summary.events,
      usage: summary.usage,
    });
    await verifyResponse(id, result, run, graph, dir, bytes);
    for (const channel of [0, 1]) {
      const param = graph.meta.parameters[channel];
      const index = graph.nodes.findIndex(
        (x) => x.op === "param" && x.value === channel,
      );
      const probe = graph.nodes.findIndex(
        (x, i) => i > index && x.op === "math" && x.mode === 4,
      );
      assert.ok(index >= 0 && probe >= 0);
      const sweep = await run({
        samples: 4800,
        probe,
        controls: [
          { at: 0, route: "engine" },
          { at: 3200, reset: true },
        ],
        events: [
          { at: 37, type: 3, channel, a: -1000 },
          { at: 101, type: 3, channel, a: 2000 },
          { at: 159, type: 4, channel },
          { at: 191, type: 5, channel },
          { at: 210, type: 3, channel, a: 2 },
        ],
      });
      const values = [2, 6, 9, 13, 200].map((i) => sweep.probes[i][0]);
      assert.deepEqual(
        values.slice(0, 2).sort((a, b) => a - b),
        [param.min, param.max].map(Math.fround),
      );
      assert.equal(values[2], Math.fround(param.default));
      assert.notEqual(values[3], values[2]);
      assert.equal(values[4], values[2]);
      assert.deepEqual(sweep.frames[2], frames[0]);
      assert.equal(sweep.summary.held, 0);
    }
  });
test("ten distinct signal paths and pictures", () => {
  assert.equal(rows.length, 10);
  for (const list of [audio, visual])
    assert.equal(new Set(list.map((x) => x.sha256)).size, 10);
  for (const [i, row] of rows.entries())
    for (const other of rows.slice(0, i))
      assert.ok(delta(row[1], other[1]) > 80);
  sheets(report, rows);
  for (const [file, data] of Object.entries({ audio, visual, events })) {
    writeFileSync(
      report + "/" + file + ".json",
      JSON.stringify(data, null, 2) + "\n",
    );
    assert.deepEqual(
      data,
      JSON.parse(readFileSync(root + "/evidence/" + file + ".json", "utf8")),
      file + " changed, inspect render before updating evidence",
    );
  }
  for (const scale of [1, 2, 5]) {
    const name = "/scenes-" + scale + "x.png";
    assert.ok(
      readFileSync(report + name).equals(
        readFileSync(root + "/evidence" + name),
      ),
      name,
    );
  }
});
