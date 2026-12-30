import assert from "node:assert/strict";
import { Relay, decode } from "../../firmware/loader/relay.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// The default suite always checks the physical exchange order. When E is
// assembled, compile the same regression against the actual E and K sources.
export async function joint(dir, engine) {
  const root = resolve(dir, engine ? "with-engine" : "wire-order");
  mkdirSync(root, { recursive: true });
  const sources = [];
  let marker;
  if (engine) {
    const { generate } = await import(
      pathToFileURL(resolve(engine, "catalog.mjs"))
    );
    execFileSync(process.execPath, ["sdk/generate.mjs", root], {
      stdio: "inherit",
    });
    [, marker] = await generate(root);
    sources.push(
      "-DWITH_ENGINE",
      "-I" + engine,
      "-I" + root,
      ...["core", "control", "midi", "dsp", "visual"].map(
        (f) => "packages/core/" + f + ".cpp",
      ),
      ...["samples", "engine", "transfer"].map((f) =>
        resolve(engine, f + ".cpp"),
      ),
    );
  }
  const exe = resolve(root, "joint");
  execFileSync(
    "g++",
    [
      "-std=c++17",
      "-O2",
      "-ffp-contract=off",
      "-Wall",
      "-Wextra",
      "-Werror",
      "-Ifirmware/controller",
      "firmware/controller/service.cpp",
      "tests/controller/joint.cpp",
      ...sources,
      "-o",
      exe,
    ],
    { stdio: "inherit" },
  );
  execFileSync(exe, [], { stdio: "inherit" });
  if (marker) {
    // Deterministically replay the short exchange prefix for each synchronous DMA call.
    const transcript = [];
    const relay = new Relay((packet) => {
      assert.ok(transcript.length < 100);
      transcript.push(packet);
      const replies = execFileSync(exe, ["control"], {
        input: Buffer.concat(transcript),
      });
      assert.equal(replies.length, 1024 * transcript.length);
      return replies.subarray(-1024);
    });
    const token = { boardId: "testboard", transferId: "a12" };
    const request = {
      ...token,
      generation: 0,
      id: marker.meta.id,
      slot: 101,
      version: marker.meta.version,
      digest: marker.digest,
      replace: true,
      size: marker.file.length,
    };
    const current = {
      boardId: token.boardId,
      model: "MADO",
      protocol: 1,
      generation: 0,
      rpVersion: "1.0.0",
      seedVersion: "1.0.0",
    };
    const program = { ...request, request, target: "program" };
    relay.stage(program, marker.file, current);
    assert.equal(relay.command(6, token).type, 15);
    const health = decode(relay.command(14).payload);
    assert.deepEqual(health, {
      generation: 1,
      seedHealthy: true,
      seedVersion: "1.0.0",
    });
    assert.equal(transcript.length, 31);
    console.log(
      "Volatile E program trial under THRU, exchanges",
      transcript.length,
    );
    transcript.length = 0;
    relay.stage(program, marker.file, current);
    relay.cancel(program, current);
    const next = { ...request, transferId: "a13" };
    relay.stage(
      { ...next, request: next, target: "program" },
      marker.file,
      current,
    );
    assert.equal(relay.open().pending.transferId, "a13");
    console.log("E verified a12, CANCEL, verified a13 under THRU");
  }
}
if (import.meta.main) {
  const engine = process.argv[2] ?? "firmware/engine";
  if (!existsSync(resolve(engine, "transfer.cpp")))
    throw Error("E source required");
  await joint(process.env.MADO_BUILD_DIR, engine);
}
