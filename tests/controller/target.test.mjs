import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  mkdirSync,
} from "node:fs";
import { resolve } from "node:path";
import spi from "../../contracts/spi.json" with { type: "json" };
import frames from "../../contracts/frames.json" with { type: "json" };
import vectors from "../../contracts/transport.json" with { type: "json" };
import io from "../../hardware/contracts/io.json" with { type: "json" };
const dir = process.env.MADO_BUILD_DIR;
const run = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, stdio: "inherit" });
test("C++ controller matches F sensor/result, CDC and NACK while servicing ADC, MIDI, panel and paired boot", () => {
  assert.ok(dir);
  for (const [name, hex] of Object.entries(spi))
    writeFileSync(resolve(dir, name), Buffer.from(hex, "hex"));
  const [prefix, sum] = vectors.control[0];
  writeFileSync(
    resolve(dir, "nack"),
    Buffer.from(prefix.padEnd(2040, "0") + sum, "hex"),
  );
  writeFileSync(resolve(dir, "cdc"), Buffer.from(frames.join(""), "hex"));
  run("g++", [
    "-std=c++17",
    "-O2",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-fsanitize=undefined",
    "-fno-sanitize-recover=all",
    "-Ifirmware/controller",
    "-Ifirmware/loader",
    "firmware/controller/service.cpp",
    "firmware/loader/boot.cpp",
    "tests/controller/service.cpp",
    "-o",
    resolve(dir, "host"),
  ]);
  run("./host", [], dir);
});
test("Pico SDK RP2350B build, PIO cycle counts, DMA assignments, SPI stalls and ELF budget", () => {
  assert.ok(dir);
  run("cmake", [
    "-S",
    "firmware/controller",
    "-B",
    dir,
    "-DCMAKE_BUILD_TYPE=Release",
  ]);
  run("cmake", ["--build", dir, "-j4"]);
  const elf = resolve(dir, "firmware.elf");
  const elfSize = execFileSync("arm-none-eabi-size", [elf], {
    encoding: "utf8",
  });
  console.log(elfSize);
  const [text, data, bss] = elfSize
    .trim()
    .split("\n")[1]
    .trim()
    .split(/\s+/)
    .map(Number);
  assert.ok(text + data <= 2097152 && data + bss + 4096 <= 520 * 1024);
  const diag = "test-results/controller";
  mkdirSync(diag, { recursive: true });
  copyFileSync(resolve(dir, "firmware.map"), diag + "/firmware.map");
  const map = readFileSync(diag + "/firmware.map", "utf8");
  const symbol = (name) =>
    parseInt(
      map
        .split("\n")
        .find((line) => line.includes(name + " = "))
        .trim(),
      16,
    );
  const resources = {
    flash: symbol("__flash_binary_end") - symbol("__flash_binary_start"),
    mainRam: symbol("__bss_end__") - 0x20000000,
    stack: symbol("__StackTop") - symbol("__StackBottom"),
    core1Stack: symbol("__StackOneTop") - symbol("__StackOneBottom"),
  };
  assert.ok(resources.flash > 0 && resources.flash <= 2097152);
  assert.ok(resources.mainRam > 0 && resources.mainRam <= 512 * 1024);
  assert.equal(resources.stack, 4096);
  assert.equal(resources.core1Stack, 4096);
  console.log(resources);
  writeFileSync(diag + "/size.txt", elfSize + JSON.stringify(resources) + "\n");
  const header = readFileSync(resolve(dir, "capture.pio.h"), "utf8");
  const program = (name) =>
    [
      ...header
        .split(name + "_program_instructions[] = {")[1]
        .split("};")[0]
        .matchAll(/0x([0-9a-f]{4}),/g),
    ].map((m) => parseInt(m[1], 16));
  const adc = program("adc"),
    rgb = program("rgb"),
    row = program("row");
  assert.ok(adc.length <= 32 && rgb.length + row.length <= 32);
  assert.equal(adc[3] & 31, 9);
  const c = io.clocks;
  const cycles = adc.map((w) => 1 + ((w >> 8) & 3));
  const repeats = adc[1] & 31,
    bits = 1 + (adc[4] & 31);
  assert.equal(bits, c.adcBits);
  assert.ok(
    ((cycles[1] + cycles[2] * (repeats + 1)) * 1e9) / c.sys >= c.adcReadDelayNs,
  );
  assert.equal(cycles[6] + cycles[7], c.adcDiv);
  const base =
    cycles.reduce((a, b) => a + b) +
    cycles[2] * repeats +
    (cycles[6] + cycles[7]) * (bits - 1);
  const source = readFileSync("firmware/controller/main.cpp", "utf8");
  const cadence = source
    .match(/cadence\[\]\s*=\s*\{([^}]+)\}/)[1]
    .split(",")
    .map(Number);
  assert.deepEqual(
    cadence.map((t) => base + t),
    c.pairCycles,
  );
  assert.equal(2 * c.pairCycles.reduce((a, b) => a + b) * c.sample, c.sys);
  const channels = Object.values(io.dma);
  assert.equal(new Set(channels.map((x) => x[0])).size, 8);
  assert.equal(new Set(channels.map((x) => x[2])).size, 8);
  const spiHz = c.peri / c.spiDiv,
    rate = c.sample / c.frames;
  const duration = (gap) =>
    (((c.exchangeBytes * 8) / c.spiWord) * (c.spiWord + gap)) / spiHz +
    (c.csLeadNs + c.csHoldNs) * 1e-9;
  assert.ok(spiHz <= 31e6 && duration(1) < 1 / rate && duration(2) > 1 / rate);
  assert.equal(c.exchangeBytes * 8 * rate, 24576000);
  assert.equal(16 * 16 * c.sample, 12288000);
  assert.equal(2048 * 16 * 30, 983040);
  console.log("SPI spare us, one gap clock", (1 / rate - duration(1)) * 1e6);
  const asm = execFileSync("arm-none-eabi-objdump", ["-d", elf], {
    encoding: "utf8",
  });
  function count(label) {
    const lines = asm
      .split("<" + label + ">:")[1]
      .split("\n\n")[0]
      .split("\n")
      .filter((line) => /^\s*2[0-9a-f]{7}:\s+[\da-f]{4}\s/.test(line));
    assert.ok(lines.length > 5, label + " must be in SRAM");
    for (const line of lines) {
      if (/\bblx?\s/.test(line) && label !== "bridgeLoop")
        assert.match(line, /<bridgeLaunch>/);
      if (label !== "bridgeLoop") {
        const branch = line.match(/\bb[a-z]*(?:\.\w)?\s+([\da-f]+) </);
        if (branch && parseInt(branch[1], 16) < parseInt(line, 16))
          assert.match(line, /\bbcs\.|<bridgeLaunch>/);
      }
    }
    return lines.length;
  }
  const pump = count("bridgePump"),
    launch = count("bridgeLaunch"),
    loop = count("bridgeLoop");
  // Include one polling iteration straddling readiness, then the complete
  // launch path. The SDK 12-tick CS waits repeat SUBS/BCS four extra times.
  const dispatch = (2 * (pump + loop) + launch + 24) * 4;
  const period = c.sys / rate,
    bus =
      (((c.exchangeBytes * 8) / c.spiWord) * (c.spiWord + 1) * c.sys) / spiHz;
  assert.ok(dispatch + bus < period);
  assert.match(source, /channel_config_set_bswap/);
  assert.match(source, /DMA_SNIFF_CTRL_CALC_VALUE_CRC32R/);
  const limit =
    (Number(source.match(/time_us_32\(\)\s*-\s*start\s*>=\s*(\d+)/)[1]) *
      c.sys) /
    1e6;
  assert.ok(limit < bus);
  let launched = 0;
  for (let n = 1; n <= 3000; n++) {
    launched =
      Math.max(n * period, launched + bus, launched + limit) + dispatch;
    assert.ok(launched <= n * period + dispatch);
  }
  console.log({ pump, loop, launch, dispatch, bus, period, limit });
});

import { joint } from "./joint.mjs";
test("independent SPI sequences, delayed HELLO, queued POLL and first RESULT", async () => {
  assert.ok(dir);
  await joint(dir);
  if (existsSync("firmware/engine")) {
    assert.ok(
      existsSync("firmware/engine/bridge.hpp"),
      "assembled E must supply Bridge",
    );
    await joint(dir, "firmware/engine");
  }
});
