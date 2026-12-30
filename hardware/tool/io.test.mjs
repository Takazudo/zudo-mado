import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { pins, clocks, dma, lanes, outputs } from "./pins.mjs";

function channelMap(table) {
  const terminals = new Map(table.map((p) => [p.refdes + "." + p.pin, p]));
  for (const [i, lane] of lanes.entries()) {
    const { channel: c, pin, minus, header, contact, returnPin } = lane;
    assert.deepEqual(
      [header, contact, returnPin],
      [1 + (i >> 2), 1 + 2 * (i % 4), 2 + 2 * (i % 4)],
    );
    const groups = {
      ["IN_" + c]: ["J" + c + ".3", "D" + c + ".1", "R" + c + ".1"],
      ["PANEL_CV_" + c]: ["R" + c + ".2", "P" + header + "." + contact],
      ["CV_" + c]: ["X" + header + "." + contact, "U2." + pin],
      AGND: [
        "J" + c + ".1",
        "D" + c + ".2",
        "P" + header + "." + returnPin,
        "X" + header + "." + returnPin,
        "U2." + minus,
      ],
    };
    for (const [net, keys] of Object.entries(groups)) {
      for (const k of keys) assert.equal(terminals.get(k)?.net, net, k);
      if (net !== "AGND")
        assert.deepEqual(
          new Set(
            table
              .filter((p) => p.net === net)
              .map((p) => p.refdes + "." + p.pin),
          ),
          new Set(keys),
        );
    }
    assert.equal(terminals.get("J" + c + ".2").role, "NC");
  }
}
test("IO v1 exports match the author table and independent package audit", () => {
  for (const [file, expected] of Object.entries(outputs()))
    assert.equal(readFileSync("hardware/contracts/" + file, "utf8"), expected);
  execFileSync("python3", ["hardware/tool/audit.py", "hardware/contracts"], {
    stdio: "inherit",
  });
  execFileSync("g++", ["-std=c++17", "-fsyntax-only", "-x", "c++", "-"], {
    input: `#include "hardware/contracts/pins.h"
      static_assert(MADO_RP_GPIO_ADC_SDOA == 4 && MADO_SEED_D_HOST_DP == 30);
      static_assert(MADO_SEED_D_HOST_ENABLE == 11 && MADO_SEED_D_RELAY_ACTIVE == 13);
      static_assert(MADO_SEED_PLL2_RGE == 3 && MADO_SEED_HSE / MADO_SEED_PLL2_M == 16000000);`,
  });
});
test("independent v1 audit covers each contact field, macro, DMA role, lane and clock", () => {
  const result = execFileSync("python3", ["-B", "hardware/tool/mutations.py"], {
    encoding: "utf8",
  });
  assert.match(
    result,
    /Rejected 7490 field mutations, 637 connector swaps, 104 macro changes, 24 DMA tuple changes/,
  );
  console.log(result.trim());
});
test("independent audit rejects changed USB, control, clock, ADC and panel assignments", (t) => {
  mkdirSync(".build", { recursive: true });
  const dir = mkdtempSync(".build/H-io-");
  t.after(() => rmSync(dir, { recursive: true }));
  const files = outputs();
  function reject(file, mutate, diagnostic, companion = {}) {
    const changed = mutate(files[file]);
    assert.notEqual(changed, files[file]);
    for (const [name, data] of Object.entries(files))
      writeFileSync(
        dir + "/" + name,
        name === file ? changed : (companion[name] ?? data),
      );
    const result = spawnSync("python3", ["hardware/tool/audit.py", dir], {
      encoding: "utf8",
    });
    assert.equal(result.status, 1, String(diagnostic));
    assert.match(result.stderr, diagnostic);
  }
  // Mutate the exported table without involving its author or changing the row count.
  function changeRows(changes, diagnostic, companion) {
    reject(
      "pins.tsv",
      (tsv) => {
        const [header, ...rows] = tsv
          .trimEnd()
          .split("\n")
          .map((line) => line.split("\t"));
        const terminals = new Map(
          rows.map((row) => [row[0] + "." + row[2], row]),
        );
        for (const [id, field, value] of changes) {
          assert(terminals.has(id) && header.includes(field));
          terminals.get(id)[header.indexOf(field)] = value;
        }
        return [header, ...rows].map((row) => row.join("\t")).join("\n") + "\n";
      },
      diagnostic,
      companion,
    );
  }
  // Even a coherent re-export of the wrong assignment must fail.
  const swappedAdc = files["pins.h"]
    .replace("ADC_SCLK 6", "ADC_SCLK 8")
    .replace("ADC_CONVST 8", "ADC_CONVST 6");
  changeRows(
    [
      ["U1.3", "firmware", "ADC_CONVST"],
      ["U1.6", "firmware", "ADC_SCLK"],
    ],
    /AssertionError: .*U1.*3.*firmware/,
    { "pins.h": swappedAdc },
  );
  reject("pins.h", () => swappedAdc, /AssertionError: .*MADO_RP_GPIO_ADC_SCLK/);
  changeRows(
    [
      ["U1.3", "net", "ADC_CONVST"],
      ["U1.6", "net", "ADC_SCLK"],
    ],
    /AssertionError: .*U1.*3.*net/,
  );
  changeRows([["U1.3", "role", "in"]], /AssertionError: .*U1.*3.*role/);
  changeRows([["U2.62", "role", "out"]], /AssertionError: .*U2.*62.*role/);
  changeRows([["U1.1", "dma", "ADC_TX"]], /AssertionError: .*U1.*1.*dma/);
  changeRows(
    [["U3.10", "dma", "DMA2_Stream2"]],
    /AssertionError: .*U3.*10.*dma/,
  );
  const grounded = JSON.parse(files["io.json"]);
  grounded.openTerminals.PD_CC1 = "U6.28";
  changeRows([["JPD.A5", "net", "DGND"]], /AssertionError: .*JPD.*A5.*net/, {
    "io.json": JSON.stringify(grounded),
  });
  changeRows(
    [
      ["JLED.1", "pin", "2"],
      ["JLED.2", "pin", "1"],
    ],
    /AssertionError: .*JLED.*1.*name/,
  );
  reject(
    "io.json",
    (s) => {
      const io = JSON.parse(s);
      [io.dma.ADC_RX[1], io.dma.ADC_TX[1]] = [
        io.dma.ADC_TX[1],
        io.dma.ADC_RX[1],
      ];
      return JSON.stringify(io);
    },
    /AssertionError: dma/,
  );
  changeRows(
    ["A4", "A9", "B4", "B9"].flatMap((pin) =>
      ["net", "domain"].map((key) => ["JDATA." + pin, key, "PD_VBUS"]),
    ),
    /AssertionError: .*JDATA.*A4.*net/,
  );
  for (const side of ["A", "B"]) {
    changeRows(
      [
        ["JDATA." + side + "6", "net", "DATA_DM"],
        ["JDATA." + side + "7", "net", "DATA_DP"],
      ],
      /AssertionError: .*JDATA.*[AB]6.*net/,
    );
  }
  changeRows(
    [
      ["RUSB0.1", "net", "RP_USB_DM"],
      ["RUSB1.1", "net", "RP_USB_DP"],
    ],
    /AssertionError: .*RUSB0.*net/,
  );
  changeRows(
    [
      ["U3.12", "firmware", "RELAY_ACTIVE"],
      ["U3.14", "firmware", "HOST_ENABLE"],
    ],
    /AssertionError: .*U3.*12.*firmware/,
  );
  reject(
    "pins.h",
    (s) =>
      s
        .replace("HOST_ENABLE 11", "HOST_ENABLE 13")
        .replace("RELAY_ACTIVE 13", "RELAY_ACTIVE 11"),
    /AssertionError: .*MADO_SEED_D_HOST_ENABLE/,
  );
  reject(
    "pins.h",
    (s) => s.replace("PLL2_RGE 3", "PLL2_RGE 2"),
    /AssertionError: .*MADO_SEED_PLL2_RGE/,
  );
  reject(
    "io.json",
    (s) => {
      const io = JSON.parse(s);
      io.clocks.seedPll2Rge = 2;
      return JSON.stringify(io);
    },
    /AssertionError: PLL2 input range/,
  );
});
test("all sixteen protected input intents include each physical return", () => {
  channelMap(pins);
  const swap = { 28: "CV_B", 73: "CV_A" };
  const swapped = pins.map((p) =>
    p.refdes === "U2" && Object.hasOwn(swap, p.pin)
      ? { ...p, net: swap[p.pin] }
      : p,
  );
  assert.throws(() => channelMap(swapped), assert.AssertionError);
  for (const [refdes, pin, net] of [
    ["X1", "2", null],
    ["RA", "2", "OPEN"],
  ]) {
    const damaged = pins.map((p) =>
      p.refdes === refdes && p.pin === pin ? { ...p, net } : p,
    );
    assert.throws(() => channelMap(damaged), assert.AssertionError);
  }
});
function clockAudit(c) {
  const pllIn = c.seedHse / c.seedPll2M;
  const min = 1e6 * 2 ** c.seedPll2Rge;
  assert(
    Number.isInteger(c.seedPll2Rge) && c.seedPll2Rge >= 0 && c.seedPll2Rge <= 3,
  );
  assert(pllIn >= min && pllIn <= 2 * min, "PLL2 input range");
  const vco = pllIn * (c.seedPll2N + c.seedPll2Fracn / 8192);
  assert(vco >= 192e6 && vco <= 836e6);
  assert.equal(vco / c.seedPll2P, c.seedSpiKernel);
  assert.equal(vco / c.seedPll2Q, 100e6);
  assert.equal(vco / c.seedPll2R, 200e6);
  const spi = c.peri / c.spiDiv;
  const sliceNs = (c.frames * 1e9) / c.sample;
  const serialBits = c.exchangeBytes * 8;
  assert(
    spi <= 31e6 &&
      c.seedSpiKernel >= 2 * spi &&
      c.csLeadNs >= 27 &&
      c.csHoldNs >= 1,
  );
  assert(
    ((serialBits + serialBits / c.spiWord) * 1e9) / spi +
      c.csLeadNs +
      c.csHoldNs <
      sliceNs,
  );
  assert.equal(c.peri / (16 * c.uartDiv), c.midi);
  assert.equal(c.pairCycles.reduce((a, b) => a + b) * 2 * c.sample, c.sys);
  assert(
    c.adcReadDelayNs >= 520 && c.adcStartMs >= 15 && c.adcFullResetUs >= 1.2,
  );
  const adcPeriod = (1e9 * c.adcDiv) / c.sys;
  assert(adcPeriod >= 20);
  assert(
    c.adcReadDelayNs + c.adcBits * adcPeriod + 100 <
      (Math.min(...c.pairCycles) * 1e9) / c.sys,
  );
  assert.equal(c.adcBits * c.adcLines * 8 * c.sample, 12288000);
  assert.equal(c.sample / c.frames, 3000);
}
test("DMA, AF, clocks, bus overhead and panel colour assignments", () => {
  clockAudit(clocks);
  for (const changes of [
    { spiDiv: 2 },
    { spiDiv: 6 },
    { spiWord: 8 },
    { adcDiv: 16 },
    { seedSpiKernel: 25e6 },
    { seedPll2Rge: 2 },
    { seedPll2M: 4, seedPll2N: 50, seedPll2Fracn: 0 },
    { seedPll2P: 8, seedSpiKernel: 25e6 },
  ]) {
    assert.throws(
      () => clockAudit({ ...clocks, ...changes }),
      assert.AssertionError,
    );
  }
  const ids = Object.values(dma).map(([n]) => n);
  assert(ids.every((n) => Number.isInteger(n) && n >= 0 && n < 16));
  assert.equal(new Set(ids).size, ids.length);
  const gp = pins.filter((p) => p.refdes === "U1" && p.name.startsWith("GPIO"));
  assert.equal(gp.length, 48);
  for (const p of gp.filter((p) => p.dma !== "-")) {
    assert(Object.hasOwn(dma, p.dma));
    assert.equal(dma[p.dma][1].split("_")[0], p.af.split("_")[0]);
  }
  for (const [i, net] of "R1 B1 G1 R2 B2 G2 A B C D CLK LAT OE_N"
    .split(" ")
    .entries()) {
    const gpPin = gp.find((p) => p.name === "GPIO" + (12 + i));
    assert.equal(gpPin.net, "LED_" + net);
    const buf = pins.filter((p) => p.refdes === "U" + (4 + (i >> 3)));
    assert.equal(buf.find((p) => Number(p.pin) === 2 + (i % 8)).net, gpPin.net);
    const out = buf.find((p) => Number(p.pin) === 18 - (i % 8));
    assert.equal(out.net, "HUB_" + net);
    assert.equal(
      pins.find((p) => p.refdes === "JLED" && p.name === net).net,
      out.net,
    );
  }
});

test("round 001 evidence identifies real contacts and intentional NC", () => {
  const expected = JSON.parse(
    readFileSync("hardware/tool/rounds/001/channel.json"),
  );
  const sources = JSON.parse(readFileSync("hardware/contracts/sources.json"));
  const index = new Map(pins.map((p) => [p.refdes + "." + p.pin, p]));
  for (const p of pins) assert(Object.hasOwn(sources, p.source));
  for (const [net, keys] of Object.entries(expected.nets))
    for (const key of keys) {
      const row = index.get(key);
      assert.equal(row.net, net);
      assert.equal(row.part, expected.components[row.refdes]);
    }
  for (const key of expected.intentionalNC)
    assert.equal(index.get(key).role, "NC");
  for (const [key, role] of Object.entries(expected.requiredRoles))
    assert.equal(index.get(key).role, role);
  for (const [x, y] of expected.pairs)
    assert.equal(index.get(x).name, index.get(y).name);
});
