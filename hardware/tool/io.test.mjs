import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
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
    input:
      '#include "hardware/contracts/pins.h"\nstatic_assert(MADO_RP_GPIO_ADC_SDOA == 4 && MADO_SEED_D_HOST_DP == 30);',
  });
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
