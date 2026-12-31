import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { serve } from "../../apps/studio/local.mjs";
import { dir } from "./engine.test.mjs";
import ref from "../parity/reference.json" with { type: "json" };
test("Japanese author example on the real worklet, hotplug and offline restart", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const server = await serve(dir);
  t.after(() => server.close());
  const url = "http://127.0.0.1:" + server.address().port + "/studio";
  for (const rate of [44100, 48000]) {
    const context = await browser.newContext({
      locale: "ja",
      viewport: { width: 360, height: 800 },
      hasTouch: true,
    });
    await context.addInitScript((rate) => {
      const Audio = window.AudioContext;
      window.AudioContext = class extends Audio {
        constructor() {
          super({ sampleRate: rate });
          window.ac = this;
        }
      };
      const Node = window.AudioWorkletNode;
      window.AudioWorkletNode = class extends Node {
        constructor(...a) {
          super(...a);
          window.analyser = a[0].createAnalyser();
          this.connect(window.analyser);
          window.analyser.connect(a[0].destination);
        }
      };
      window.peak = () => {
        const buf = new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(buf);
        return Math.max(...buf.map(Math.abs));
      };
      Object.defineProperty(navigator, "requestMIDIAccess", {
        configurable: true,
        value:
          rate === 48000
            ? undefined
            : async () => {
                throw Error("denied");
              },
      });
    }, rate);
    const p = await context.newPage(),
      errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.waitForSelector("#hash");
    assert.equal(await p.textContent("#hash"), ref.digest);
    if (rate === 44100) await p.click("#access");
    await p.waitForFunction(() =>
      document.querySelector("#info").textContent.includes("仮想ノート"),
    );
    await p.click("#start");
    await p.waitForFunction(() =>
      document.querySelector("[role=status]").textContent.includes("再生中"),
    );
    assert.equal(await p.evaluate(() => ac.sampleRate), rate);
    await p.click("#routes button:last-of-type");
    const pixels = () =>
      p.evaluate(() => document.querySelector("canvas").toDataURL());
    const initial = await pixels();
    await p.click('[aria-label="C 1"]');
    await p.click('[aria-label="C 2"]');
    await p.click("#play");
    await p.waitForFunction(
      () => peak() > 0.0001 && document.querySelector("meter").value > 0,
    );
    await p.waitForFunction(
      (x) => document.querySelector("canvas").toDataURL() !== x,
      initial,
    );
    const size = await p.locator("canvas").boundingBox();
    assert.ok(Math.abs(size.width - 2 * size.height) < 1);
    assert.ok(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await p.click("#stop");
    await p.waitForFunction(() => ac.state === "closed");
    assert.equal(
      await p
        .locator("meter")
        .first()
        .evaluate((m) => m.value),
      0,
    );
    await p.click("#start");
    await p.waitForFunction(
      () =>
        ac.state === "running" &&
        document.querySelector("[role=status]").textContent.includes("再生中"),
    );
    await p.evaluate(() => ac.suspend());
    await p.waitForFunction(() => ac.state === "closed");
    await p.evaluate(() => navigator.serviceWorker.ready);
    await p.waitForFunction(() => !!navigator.serviceWorker.controller);
    await context.setOffline(true);
    await p.reload();
    await p.waitForSelector("#hash");
    assert.equal(await p.textContent("#hash"), ref.digest);
    await p.click("#start");
    await p.waitForFunction(
      () => Number(document.querySelector("canvas").dataset.snapshot) > 0,
    );
    await p.click("#panic");
    await p.waitForFunction(() => ac.state === "closed");
    assert.deepEqual(errors, []);
    await context.close();
  }
});
