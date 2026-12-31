import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { serve } from "../../apps/studio/local.mjs";
import { example } from "../../sdk/example.mjs";
import { compile } from "../../sdk/index.mjs";
import { tone } from "../../apps/studio/engine.mjs";
import { dir, midiTrace, sendGraph } from "./engine.test.mjs";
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
      const { local } = await import("/apps/studio/author.mjs");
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
    await p.reload();
    await reviewCases(p, rate);
    assert.deepEqual(errors, []);
    await context.close();
  }
});

// The page still uses the real worker, K WASM, audio graph and controls.
// Only the two MIDI endpoints and the imported files are synthetic.
async function reviewCases(p, rate) {
  const bytes = await compile(sendGraph());
  await p.setInputFiles("#program", {
    name: "send.mado",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(bytes),
  });
  await p.waitForFunction(
    () => document.querySelector("#slots").selectedIndex === 1,
  );
  await p.click("#cue");
  await p.click("#load");
  // Hold a WAV across startup with the probe selected. A full second makes
  // the analyser observation independent of a single animation frame.
  const clip = tone(),
    wav = Buffer.alloc(44 + 96000);
  wav.set(clip);
  for (let i = 1; i < 10; i++) wav.set(clip.subarray(44), 44 + 9600 * i);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(wav.length - 44, 40);
  await p.setInputFiles("#file", {
    name: "probe.wav",
    mimeType: "audio/wav",
    buffer: wav,
  });
  await p.waitForFunction(
    () => document.querySelector("#source").value === "file",
  );
  await p.selectOption("#source", "probe");
  assert.equal(
    await p.locator("#file").evaluate((input) => input.files[0]?.name),
    "probe.wav",
  );
  await p.click("#start");
  await p.waitForFunction(
    () => window.analyser && peak() > 0.17 && peak() < 0.19,
  );
  const probe = await p.evaluate(() => peak());
  await p.selectOption("#source", "file");
  await p.waitForFunction(() => peak() > 0.25);
  const selected = await p.evaluate(() => peak());
  await p.waitForFunction(() => peak() === 0);
  await p.selectOption("#source", "none");
  await p.selectOption("#source", "file");
  await p.waitForFunction(() => peak() > 0.25);
  const replay = await p.evaluate(() => peak());
  await p.selectOption("#source", "none");
  await p.waitForFunction(() => peak() === 0);
  console.log("Studio retained WAV", rate, { probe, selected, replay });

  await p.evaluate(() => {
    const input = {
      id: "keys",
      state: "connected",
      name: "keys",
      close: async () => {},
    };
    window.tx = [];
    window.closes = 0;
    const output = {
      id: "synth",
      state: "connected",
      name: "synth",
      send: (m) => tx.push(Array.from(m)),
      clear() {},
      async close() {
        window.closes++;
      },
    };
    Object.defineProperty(navigator, "requestMIDIAccess", {
      configurable: true,
      value: async () => ({
        inputs: new Map([[input.id, input]]),
        outputs: new Map([[output.id, output]]),
      }),
    });
    window.receive = (packets) => {
      const timeStamp = performance.now();
      for (const data of packets)
        input.onmidimessage({ data, timeStamp, target: input });
    };
  });
  await p.click("#access");
  await p.selectOption("#in", "keys");
  await p.selectOption("#out", "synth");
  await p.click("#enable");
  await p.evaluate((trace) => receive(trace), midiTrace);
  await p.waitForFunction(() => tx.length >= 7);
  assert.deepEqual(await p.evaluate(() => tx), midiTrace);
  await p.click('[aria-label="C 1"]');
  await p.click('[aria-label="C 2"]');
  const engine = "#routes button:last-of-type";
  await p.click(engine);
  await p.click("#play");
  await p.waitForFunction(() => peak() > 0.01 && tx.some((m) => m[0] === 144));
  for (const external of [false, true]) {
    if (external) await p.evaluate(() => receive([[252]]));
    else await p.click("#pause");
    await p.waitForFunction(
      (n) =>
        closes === n &&
        document.querySelector("#routes [aria-pressed=true]").textContent ===
          "THRU" &&
        peak() === 0,
      external ? 2 : 1,
    );
    assert.equal(await p.textContent("#enable"), "出力を有効化");
    assert.match(await p.textContent("[role=status]"), /演奏停止/);
    const count = await p.evaluate(() => tx.length);
    await p.click("#play");
    const before = await p.evaluate(() =>
      Number(document.querySelector("canvas").dataset.snapshot),
    );
    await p.waitForFunction(
      (n) =>
        Number(document.querySelector("canvas").dataset.snapshot) >= n + 9600,
      before,
    );
    assert.equal(await p.evaluate(() => peak()), 0);
    assert.equal(await p.getAttribute(engine, "aria-pressed"), "false");
    await p.click(engine);
    await p.click("#play");
    await p.waitForFunction(() => peak() > 0.01);
    assert.equal(await p.evaluate(() => tx.length), count);
    console.log(
      "Studio explicit restart",
      rate,
      external ? "MIDI" : "sequencer",
      await p.evaluate(() => ({
        peak: peak(),
        closes,
        route: document.querySelector("#routes [aria-pressed=true]")
          .textContent,
      })),
    );
    await p.click("#enable");
    await p.click("#play");
    await p.waitForFunction(
      (n) => tx.slice(n).some((m) => m[0] === 144),
      count,
    );
  }
  await p.click("#stop");
  await p.waitForFunction(() => ac.state === "closed");
}

test("delayed File reads respect removal, program, slot, stereo selection and retirement", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const server = await serve(dir);
  t.after(() => server.close());
  const page = await browser.newPage({ locale: "ja" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:" + server.address().port + "/studio");
  await page.waitForSelector("#hash");
  // Two different works deliberately declare the same filenames.
  for (const [i, name] of ["first", "second"].entries()) {
    const graph = example();
    graph.meta.id = "user/example/" + name;
    graph.meta.slots = [
      { name: "tone.wav", fallback: "sine" },
      { name: "other.wav", fallback: "noise" },
    ];
    await page.setInputFiles("#program", {
      name: name + ".mado",
      mimeType: "application/octet-stream",
      buffer: Buffer.from(await compile(graph)),
    });
    await page.waitForFunction(
      (n) => document.querySelector("#slots").selectedIndex === n,
      i + 1,
    );
  }
  await page.selectOption("#slots", "1");
  await page.click("#cue");
  await page.click("#load");
  await page.evaluate(() => {
    window.writes = [];
    window.detached = Promise.withResolvers();
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (data, ...rest) {
      if ("asset" in data) writes.push([data.slot, data.asset?.[44] ?? null]);
      if (data.asset === null) {
        const ack = ({ data }) => {
          if (data.warning !== "ASSET") return;
          this.removeEventListener("message", ack);
          window.detached.resolve();
        };
        this.addEventListener("message", ack);
      }
      if (data.file) writes.push(["file", data.file[44]]);
      return post.call(this, data, ...rest);
    };
  });
  await page.click("#start");
  await page.waitForFunction(() =>
    document.querySelector("[role=status]").textContent.includes("再生中"),
  );
  const result = await page.evaluate(async () => {
    const { tone } = await import("/apps/studio/engine.mjs");
    const $ = (s) => document.querySelector(s);
    const select = (s, value) => {
      $(s).value = value;
      $(s).dispatchEvent(new Event("change"));
    };
    // Gate only the selected File, keeping real DOM events, validation and worker delivery.
    function defer(input, tag, name = "tone.wav") {
      const bytes = tone();
      bytes[44] = tag;
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], name, { type: "audio/wav" }));
      input.files = transfer.files;
      const file = input.files[0],
        read = file.arrayBuffer.bind(file);
      const gate = Promise.withResolvers();
      let started = false;
      file.arrayBuffer = () => {
        started = true;
        return gate.promise;
      };
      input.dispatchEvent(new Event("change"));
      if (!started) throw Error("read did not start");
      return async (fail = false) => {
        if (fail) gate.reject(Error("obsolete read"));
        else gate.resolve(await read());
        await new Promise((done) => setTimeout(done, 0));
      };
    }
    const sample = (tag, name) => defer($("#wav"), tag, name);
    const state = {};
    const good = sample(1);
    await good();
    state.normal = $("#usb").textContent;
    const removed = sample(2);
    $("#remove").click();
    await removed();
    await Promise.race([
      window.detached.promise,
      new Promise((_, reject) =>
        setTimeout(() => reject(Error("missing K detach warning")), 5000),
      ),
    ]);
    state.removed = $("#usb").textContent;
    const slot = sample(3);
    select("#assets", "1");
    select("#assets", "0");
    await slot();
    const mock = sample(4);
    $("#mock").click();
    await mock();
    const old = sample(5),
      newest = sample(6);
    await newest();
    await old();
    const invalid = sample(7, "wrong.wav");
    await invalid();
    state.wrongName = $("[role=status]").textContent;
    const stereo = defer($("#file"), 8);
    select("#source", "probe");
    await stereo();
    state.stereo = $("#source").value;
    const slow = defer($("#file"), 9),
      fast = defer($("#file"), 10);
    await fast();
    await slow();
    state.file = $("#source").value;
    const obsolete = sample(11);
    $("#remove").click();
    $("#cue").click();
    const status = $("[role=status]").textContent;
    await obsolete(true);
    state.errorIgnored = $("[role=status]").textContent === status;
    const switched = sample(12);
    select("#slots", "2");
    $("#cue").click();
    $("#load").click();
    await switched();
    state.switched = $("#usb").textContent;
    state.program = $("#title").textContent.includes("user/example/second");
    // Disposal must wait for a pending read without allowing it to publish.
    const { local } = await import("/apps/studio/author.mjs");
    const root = document.createElement("div"),
      controller = new AbortController();
    const dispose = await local(root, controller.signal);
    const box = root.firstElementChild;
    const retired = defer(box.querySelector("#wav"), 13);
    controller.abort();
    let done = false;
    const unloading = dispose().then(() => (done = true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    state.pending = !done;
    await retired();
    await unloading;
    state.retired = box.querySelector("#usb").textContent;
    return state;
  });
  await page.click("#start");
  await page.waitForFunction(() =>
    document.querySelector("[role=status]").textContent.includes("再生中"),
  );
  const writes = await page.evaluate(() => window.writes);
  await page.click("#stop");
  console.log("Delayed File outcomes", JSON.stringify({ result, writes }));
  assert.deepEqual(errors, []);
  assert.deepEqual(result, {
    normal: "USB 接続",
    removed: "USB 抜去 ・ ASSET",
    wrongName: "ASSET",
    stereo: "probe",
    file: "file",
    errorIgnored: true,
    switched: "USB 未接続",
    program: true,
    pending: true,
    retired: "USB 未接続",
  });
  assert.deepEqual(writes, [
    [0, 1],
    [0, null],
    [0, 0],
    [0, 6],
    ["file", 10],
    [0, null],
    ["file", 10],
  ]);
});
