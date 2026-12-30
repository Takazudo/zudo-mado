import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { generate } from "../../firmware/engine/catalog.mjs";
import { spiControl, readSpiControl } from "../../packages/contract/wire.mjs";
import { canonical } from "../../packages/contract/index.mjs";
import spi from "../../contracts/spi.json" with { type: "json" };
import transport from "../../contracts/transport.json" with { type: "json" };
const dir = process.env.MADO_BUILD_DIR;
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: "inherit" });
const exe = dir + "/host";
const seed = process.env.LIBDAISY_DIR;
const include = "firmware/engine";
const sdk = dir + "/lib";
const file = dir + "/fixtures";
let monitor, marker, trial, health;

test("SDK catalog and native K run SPI audio, independent rendering, MIDI and interrupted WAV prefetch", async () => {
  assert.match(dir, /^\//);
  run("node", "sdk/generate.mjs", dir);
  [monitor, marker] = await generate(dir);
  const sources = ["core", "control", "visual", "dsp", "midi"].map(
    (n) => "packages/core/" + n + ".cpp",
  );
  run(
    "g++",
    "-std=c++17",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-O2",
    "-ffp-contract=off",
    "-I" + dir,
    "-I" + include,
    ...sources,
    ...["samples", "engine", "transfer"].map((n) => include + "/" + n + ".cpp"),
    "tests/engine/host.cpp",
    "-o",
    exe,
  );
  const block = Buffer.alloc(1024),
    [prefix, end] = transport.control[1];
  block.write(prefix, 0, "hex");
  block.write(end, 1020, "hex");
  writeFileSync(file, Buffer.concat([Buffer.from(spi.sensor, "hex"), block]));
  run(exe, file);
});

test("Consent uses timestamp and ordinal, repeated sensors preserve pending notes", () => {
  assert.match(execFileSync(exe, ["consent"], { encoding: "utf8" }), /Consent OK/);
});

test("Interrupt and DMA recovery preserve the delayed HELLO at 16 and 32 frames", () => {
  assert.match(execFileSync(exe, ["dma"], { encoding: "utf8" }), /DMA recovery OK/);
});

test("F inner frames survive replay, bad offsets, a split image, trial and a lost commit", () => {
  const identity = { boardId: "testboard", transferId: "a12" };
  const begin = {
    ...identity,
    digest: marker.digest,
    generation: 0,
    id: marker.meta.id,
    replace: true,
    size: marker.file.length,
    slot: 101,
    version: marker.meta.version,
  };
  const requests = [];
  let seq = 0;
  function add(type, payload, offset = 0, num = seq++) {
    requests.push(
      spiControl({
        type: 7,
        seq: requests.length * 3 + 1,
        epoch: 7,
        packet: {
          type,
          seq: num,
          offset,
          payload:
            payload === undefined
              ? new Uint8Array()
              : payload instanceof Uint8Array
                ? payload
                : Buffer.from(canonical(payload)),
        },
      }),
    );
  }
  add(1);
  add(3, begin);
  add(4, marker.file.slice(0, 400));
  add(4, marker.file.slice(0, 400), 0, 2);
  add(4, new Uint8Array([1]), 0, 2);
  add(4, marker.file.slice(400), 401);
  add(4, marker.file.slice(400), 400);
  add(5);
  add(6, identity);
  trial = requests.slice();
  add(14);
  health = requests.at(-1);
  add(7, identity);
  add(13);
  const result = execFileSync(exe, ["transfer"], {
    input: Buffer.concat(requests),
  });
  assert.equal(result.length, requests.length * 1024);
  let replies = requests.map((request, i) => {
    const response = readSpiControl(result.subarray(i * 1024, (i + 1) * 1024));
    assert.equal(response.type, 8);
    assert.equal(response.epoch, 7);
    assert.equal(response.packet.seq, readSpiControl(request).packet.seq);
    return response.packet;
  });
  assert.deepEqual(
    replies.map((x) => x.type),
    [15, 15, 15, 15, 16, 16, 15, 15, 15, 15, 16, 16],
  );
  assert.deepEqual(
    replies.slice(2, 7).map((x) => x.offset),
    [400, 400, 400, 400, marker.file.length],
  );
  const json = (i) => JSON.parse(Buffer.from(replies[i].payload).toString());
  assert.equal(json(0).boardId, "testboard");
  assert.equal(json(9).seedHealthy, true);
  assert.equal(json(9).generation, 1);
  assert.equal(json(11).code, "SIGNATURE");
  assert.deepEqual(
    execFileSync(exe, ["commit"], { input: Buffer.concat(requests) }),
    result,
  );
  const bad = requests.slice(0, 8);
  const altered = readSpiControl(bad[6]);
  altered.packet.payload[0] ^= 1;
  bad[6] = spiControl(altered);
  const rejected = execFileSync(exe, ["corrupt"], {
    input: Buffer.concat(bad),
  });
  const failure = readSpiControl(rejected.subarray(-1024)).packet;
  assert.equal(failure.type, 16);
  assert.equal(
    JSON.parse(Buffer.from(failure.payload).toString()).code,
    "DIGEST",
  );
});

test("Fresh SENSOR is required within two slices even with repeated valid packets", () => {
  assert.match(execFileSync(exe, ["fresh"], { encoding: "utf8" }), /Freshness OK/);
});

for (const block of [16, 32]) {
  for (const mode of [
    "valid", "mailbox", "queued", "arm", "codec", "generation", "committed",
  ]) {
    test(`HEALTH at ${block} frames rechecks the trial before transmit (${mode})`, () => {
      const result = execFileSync(exe, ["health", String(block), mode], {
        input: Buffer.concat([...trial, health]),
      });
      const reply = readSpiControl(result.subarray(-1024));
      const request = readSpiControl(health);
      assert.equal(reply.type, 8);
      assert.equal(reply.epoch, request.epoch);
      assert.equal(reply.packet.seq, request.packet.seq);
      const body = JSON.parse(Buffer.from(reply.packet.payload).toString());
      if (mode === "valid") {
        assert.equal(reply.packet.type, 15);
        assert.deepEqual(body, {
          generation: 1, seedHealthy: true, seedVersion: "1.0.0",
        });
      } else {
        assert.equal(reply.packet.type, 16);
        assert.deepEqual(body, { code: "STATE" });
      }
    });
  }
}

test("Delayed storage cannot extend the trial, RESTORE checks the prior resident before THRU reconnect", () => {
  const restore = { boardId: "testboard", slot: 0, digest: monitor.digest };
  const frames = [
    [1],
    [12, { ...restore, boardId: "other" }],
    [12, { ...restore, slot: 1 }],
    [12, { ...restore, digest: marker.digest }],
    [12, restore],
  ].map(([type, payload], seq) =>
    spiControl({
      type: 7,
      seq: seq + 1,
      epoch: 8,
      packet: {
        type, seq, offset: 0,
        payload: payload ? Buffer.from(canonical(payload)) : new Uint8Array(),
      },
    }),
  );
  const result = execFileSync(exe, ["delayed"], {
    input: Buffer.concat([...trial, ...frames]),
  });
  const replies = frames.map((_, i) => {
    const start = (trial.length + i) * 1024;
    const response = readSpiControl(result.subarray(start, start + 1024));
    assert.equal(response.epoch, 8);
    assert.equal(response.packet.seq, i);
    return response.packet;
  });
  assert.deepEqual(replies.map((x) => x.type), [15, 16, 16, 16, 15]);
  assert.deepEqual(
    replies.slice(1, 4).map((x) => JSON.parse(Buffer.from(x.payload).toString()).code),
    ["BOARD", "STALE", "STALE"],
  );
  assert.equal(replies.at(-1).offset, 0);
});

test("Seed3 links fresh QSPI images for 16 and 32 frames with read-only MSC, K and SDRAM", () => {
  assert.ok(seed);
  run("python3", include + "/prepare.py", seed, sdk);
  run("make", "-s", "-j4", "-C", sdk);
  mkdirSync("test-results/engine", { recursive: true });
  for (const block of [16, 32]) {
    const out = block === 16 ? dir : dir + "/profile";
    if (block === 32) {
      mkdirSync(out);
      for (const f of ["catalog.hpp", "operators.hpp"])
        copyFileSync(dir + "/" + f, out + "/" + f);
    }
    run(
      "make",
      "-s",
      "-j3",
      "-C",
      include,
      "LIBDAISY_DIR=" + sdk,
      "BUILD_DIR=" + out,
      "BLOCK=" + block,
      out + "/firmware.elf",
    );
    const symbols = execFileSync(
      "arm-none-eabi-nm",
      ["-C", out + "/firmware.elf"],
      { encoding: "utf8" },
    );
    for (const symbol of [
      "mado::audio(",
      "mado::render(",
      "USBH_MSC_Read",
      "mado_vbus",
      "f_read",
      "DmaTransmitAndReceive",
      "engine::Transfer::exchange",
    ])
      assert.ok(symbols.includes(symbol), symbol);
    assert.doesNotMatch(
      symbols,
      /\b(f_write|f_mkfs|disk_write|USBH_MSC_Write)\b/,
    );
    const map = readFileSync(out + "/firmware.map", "utf8");
    assert.match(map, /\.runtime\s+0xc0000000/);
    copyFileSync(
      out + "/firmware.map",
      "test-results/engine/seed-" + block + ".map",
    );
    run("arm-none-eabi-size", "-A", out + "/firmware.elf");
  }
});

test("Pinned read-only FatFs mounts only synthetic sectors and survives removal", () => {
  const fat = sdk + "/Middlewares/Third_Party/FatFs/src";
  const driver = dir + "/fatfs";
  mkdirSync(driver + "/option", { recursive: true });
  for (const name of ["ff.c", "ff.h", "diskio.h", "option/ccsbcs.c"])
    copyFileSync(fat + "/" + name, driver + "/" + name);
  // FatFs's legacy embedded typedefs assume a 32-bit long. Match ARM on LP64.
  writeFileSync(
    driver + "/integer.h",
    readFileSync(fat + "/integer.h", "utf8").replace(
      /long(\s+(?:D?WORD|LONG);)/g,
      "int$1",
    ),
  );
  writeFileSync(
    driver + "/ffconf.h",
    readFileSync(sdk + "/src/sys/ffconf.h", "utf8").replace(
      '#include "util/bsp_sd_diskio.h"',
      "",
    ),
  );
  run(
    "gcc",
    "-std=c11",
    "-O2",
    "-I" + driver,
    driver + "/ff.c",
    driver + "/option/ccsbcs.c",
    "tests/engine/fat.c",
    "-o",
    driver + "/volume",
  );
  assert.match(
    execFileSync(driver + "/volume", { encoding: "utf8" }),
    /remount OK/,
  );
});
