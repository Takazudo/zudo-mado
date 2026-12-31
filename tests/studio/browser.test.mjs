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
    console.log(
      "Studio measured",
      rate,
      await p.evaluate(() => ({
        peak: peak(),
        samples: document.querySelector("#clock").textContent,
        id: document.querySelector("#hash").textContent,
      })),
    );
    const size = await p.locator("canvas").boundingBox();
    assert.ok(Math.abs(size.width - 2 * size.height) < 1);
    assert.ok(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    const before = await p.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
      return Number(document.querySelector("canvas").dataset.snapshot);
    });
    await p.waitForFunction(
      (n) =>
        Number(document.querySelector("canvas").dataset.snapshot) > n + 1600,
      before,
    );
    await p.evaluate(() => {
      delete document.visibilityState;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    console.log(
      "Studio",
      rate,
      "Hz",
      await p.textContent("#clock"),
      "synthetic hidden event advanced",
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
    await p.evaluate(() => {
      const input = {
        name: "Input",
        id: "fake",
        state: "connected",
        close: async () => {
          window.released = true;
        },
      };
      window.mock = { inputs: new Map([["fake", input]]), outputs: new Map() };
      Object.defineProperty(navigator, "requestMIDIAccess", {
        value: async (options) => {
          if (options.sysex !== false) throw Error();
          return mock;
        },
      });
    });
    await p.click("#access");
    await p.selectOption("#in", "fake");
    await p.evaluate(() => {
      const input = mock.inputs.get("fake");
      input.onmidimessage({
        target: input,
        data: [144, 60, 99],
        timeStamp: performance.now(),
      });
      input.state = "disconnected";
      mock.onstatechange();
    });
    await p.waitForFunction(() => window.released && ac.state === "closed");
    assert.match(await p.textContent("[role=status]"), /切断/);
    await p.click("#start");
    await p.waitForFunction(
      () =>
        ac.state === "running" &&
        document.querySelector("[role=status]").textContent.includes("再生中"),
    );
    await p.click("#panic");
    await p.waitForFunction(() => ac.state === "closed");
    assert.deepEqual(errors, []);
    await p.click("#mock");
    assert.match(await p.textContent("#usb"), /接続/);
    await p.click("#remove");
    assert.match(await p.textContent("#usb"), /抜去/);
    // A cancelled mount must still account for a late permission and a late resume.
    const retirement = await p.evaluate(async () => {
      const { local } = await import("/apps/studio/ui.mjs");
      const root = document.createElement("div");
      document.body.append(root);
      const controller = new AbortController();
      const dispose = await local(root, controller.signal);
      let resume,
        grant,
        closed = 0,
        activated = 0;
      window.AudioContext = class {
        resume() {
          return new Promise((resolve) => (resume = resolve));
        }
        async close() {
          closed++;
        }
        get audioWorklet() {
          activated++;
          throw Error("stale worklet");
        }
      };
      Object.defineProperty(navigator, "requestMIDIAccess", {
        configurable: true,
        value: () => new Promise((resolve) => (grant = resolve)),
      });
      root.querySelector("#access").click();
      root.querySelector("#start").click();
      controller.abort();
      let done = false;
      const complete = dispose().then(() => (done = true));
      resume();
      await new Promise((resolve) => setTimeout(resolve, 10));
      const blocked = !done;
      grant({
        set onstatechange(handler) {
          if (handler) activated++;
        },
      });
      await complete;
      const next = new AbortController();
      const disposeFailed = await local(root, next.signal);
      window.AudioContext = class {
        async resume() {
          throw Error("synthetic resume failure");
        }
        async close() {
          closed++;
        }
      };
      root.querySelector("#start").click();
      await new Promise((resolve) => setTimeout(resolve, 10));
      const failed = root
        .querySelector("[role=status]")
        .textContent.includes("synthetic resume failure");
      next.abort();
      await disposeFailed();
      return {
        blocked,
        closed,
        activated,
        failed,
        empty: !root.childElementCount,
      };
    });
    assert.deepEqual(retirement, {
      blocked: true,
      closed: 2,
      activated: 0,
      failed: true,
      empty: true,
    });
    console.log("Studio lifecycle", rate, retirement);
    await context.close();
  }
});
