import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { bundle, serve } from "../../apps/site/build.mjs";
import { studioAssets } from "../../apps/studio/assets.mjs";
import { Converter } from "../../apps/studio/adapter.mjs";
import { Engine } from "../../apps/studio/engine.mjs";
import { runtime } from "../../apps/studio/runtime.mjs";
import { lantern, loadDemo, verifyDemo } from "../../apps/studio/demo.mjs";
import { snapshot } from "../../apps/studio/launch.mjs";
import { example } from "../../sdk/example.mjs";
import { compile, createEngine } from "../../sdk/index.mjs";
import ref from "../parity/reference.json" with { type: "json" };

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const source = example();
const program = await compile(source);
const { id, version } = source.meta;
const query = "?id=" + encodeURIComponent(id) + "&v=" + version;
const url = new URL("http://127.0.0.1/studio" + query);
test("W Launch identity is immutable at entry, isolated even for Buffer subviews", async () => {
  const bytes = Buffer.concat([Buffer.of(1), program, Buffer.of(2)]).subarray(
    1,
    -1,
  );
  const input = { id, version, bytes, digest: ref.digest };
  const pending = snapshot(url, input);
  bytes.fill(0);
  input.id = "001";
  input.version = "9.0.0";
  input.digest = "0".repeat(64);
  const entry = await pending;
  assert.deepEqual(entry.bytes, program);
  assert.equal(entry.factory, false);
  assert.equal(entry.digest, ref.digest);
  const good = { id, version, digest: ref.digest, bytes: program };
  const other = await snapshot(url, good);
  other.bytes.fill(0);
  assert.deepEqual(entry.bytes, program);
  assert.equal(await snapshot(new URL("/studio", url), undefined), undefined);
  for (const patch of [
    { id: "001" },
    { version: "1.0.1" },
    { digest: ref.digest.toUpperCase() },
    { bytes: new Uint8Array(65537) },
    { bytes: program.slice(0, -1) },
    { bytes: new Uint8Array(program.length) },
  ])
    await assert.rejects(snapshot(url, { ...good, ...patch }));
  await assert.rejects(snapshot(url, undefined));
  for (const suffix of ["&id=001", "&v=1.0.0"])
    await assert.rejects(snapshot(new URL(url + suffix), good));
  const mismatch = new URL(url);
  mismatch.searchParams.set("v", "2.0.0");
  await assert.rejects(snapshot(mismatch, { ...good, version: "2.0.0" }));
  const factory = example();
  factory.meta.id = "011";
  const unapproved = await compile(factory, { factory: true });
  mismatch.searchParams.set("v", version);
  mismatch.searchParams.set("id", "011");
  await assert.rejects(
    snapshot(mismatch, {
      id: "011",
      version,
      digest: hash(unapproved),
      bytes: unapproved,
    }),
    /OWNER/,
  );
});

test("SDK demo checks the complete K example and rejects independent metadata and byte changes", async () => {
  assert.equal(lantern.digest, ref.digest);
  assert.equal(program.length, 1372);
  assert.equal(hash(program), ref.digest);
  const entry = await verifyDemo(program);
  assert.deepEqual(
    [
      entry.id,
      entry.version,
      entry.meta.title,
      entry.meta.license,
      entry.factory,
    ],
    ["user/example/lantern", "1.0.0", "光のものさし", "CC0-1.0", false],
  );
  entry.bytes.fill(0);
  assert.equal(hash(program), ref.digest);
  for (const patch of [
    { id: "user/example/lanterx" },
    { version: "1.0.1" },
    { title: "光のものさす" },
    { license: "CC0-1.1" },
    { seed: 82 },
  ]) {
    const graph = example();
    Object.assign(graph.meta, patch);
    const bytes = await compile(graph);
    assert.equal(bytes.length, program.length);
    await assert.rejects(verifyDemo(bytes), /DIGEST/);
  }
  await assert.rejects(verifyDemo(program.slice(1)), /SIZE/);
  await assert.rejects(verifyDemo(new Uint8Array(program.length + 1)), /SIZE/);
});

test("SDK demo only reads one fixed same-origin asset with no credentials, redirects or late results", async (t) => {
  const controller = new AbortController();
  const signal = controller.signal;
  const headers = { "content-type": "application/octet-stream" };
  let response;
  const mock = t.mock.method(globalThis, "fetch", async (path, options) => {
    assert.equal(path, "/assets/studio-lantern.mado");
    assert.deepEqual(options, {
      mode: "same-origin",
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal,
    });
    return response;
  });
  response = new Response(program, { headers });
  assert.deepEqual((await loadDemo(signal)).bytes, program);
  for (response of [
    new Response(program),
    new Response(program, { headers, status: 206 }),
    new Response(program.slice(1), { headers }),
    new Response(new Uint8Array(program.length + 1), { headers }),
    new Response(new Uint8Array(program.length), { headers }),
  ])
    await assert.rejects(loadDemo(signal));
  const late = Promise.withResolvers();
  response = new Response(
    new ReadableStream({
      async start(c) {
        await late.promise;
        c.enqueue(program);
        c.close();
      },
    }),
    { headers },
  );
  const pending = loadDemo(signal);
  controller.abort();
  late.resolve();
  await assert.rejects(pending, { name: "AbortError" });
  await assert.rejects(loadDemo(signal), { name: "AbortError" });
  assert.equal(mock.mock.callCount(), 7);
});

const cleanup = [];
after(() => {
  for (const release of cleanup.reverse()) release();
});
async function site() {
  execFileSync("node_modules/.bin/tsc", ["-p", "apps/studio/tsconfig.json"], {
    stdio: "inherit",
  });
  mkdirSync(".build", { recursive: true });
  const dir = mkdtempSync(resolve(".build/studio-site-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  // The default harness wires the page at test time. An actual W entry
  // must pass without this transform before claiming product evidence.
  console.log("Studio entry", realEntry ? "W entry.ts" : "test transform");
  await bundle(
    dir,
    realEntry
      ? []
      : [
          {
            name: "studio-integration",
            transform(_, id) {
              if (id.endsWith("/apps/site/entry.ts"))
                return 'import {start} from "./main";import {studio} from "../studio/product";start({studio});';
            },
          },
        ],
  );
  const pins = await studioAssets(dir);
  console.log("Studio public inventory", JSON.stringify(pins));
  assert.deepEqual(
    pins.map((pin) => pin.path),
    Object.values(runtime),
  );
  for (const path of readdirSync(dir + "/assets").filter(
    (path) => path.endsWith(".js") || path.endsWith(".mjs"),
  )) {
    assert.doesNotMatch(
      readFileSync(dir + "/assets/" + path, "utf8"),
      /\/lantern\.mado|Left monitor|作者用 \.mado|127\.0\.0\.1:4378/,
    );
  }
  await assert.rejects(
    serve(dir, 0, [{ ...pins[0], digest: "0".repeat(64) }]),
    /mismatch/,
  );
  const server = await serve(dir, 0, pins);
  const origin = "http://127.0.0.1:" + server.address().port;
  cleanup.push(() => server.close());
  for (const { path, digest } of pins) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200);
    const bytes = await response.bytes();
    assert.equal(hash(bytes), digest);
    if (path === runtime.demo) {
      assert.equal(
        response.headers.get("content-type"),
        "application/octet-stream",
      );
      assert.equal(digest, ref.digest);
      assert.deepEqual(bytes, program);
    }
    if (path === runtime.wasm)
      assert.equal(
        (await createEngine(await WebAssembly.compile(bytes), program)).digest,
        ref.digest,
      );
  }
  for (const path of [
    "/lantern.mado",
    "/apps/studio/author.mjs",
    "/offline.js",
  ])
    assert.equal((await fetch(origin + path)).status, 404);
  return origin;
}
const realEntry = process.env.STUDIO_W_ENTRY === "1";
let promise;
const built = () => (promise ??= site());
test("W bundle serves pinned Studio runtime and the exact SDK demo without author modules", async () => {
  assert.match(await built(), /^http:\/\/127\.0\.0\.1:/);
});

import { chromium } from "@playwright/test";
import { fixture } from "../../design/serve.mjs";
import { writeFileSync } from "node:fs";

async function metrics(page, selectors) {
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate(
    (selectors) =>
      selectors.map((selector) => {
        const c = getComputedStyle(document.querySelector(selector));
        return [
          c.backgroundColor,
          c.color,
          c.fontFamily,
          c.fontSize,
          c.lineHeight,
          c.borderRadius,
          c.minHeight,
        ];
      }),
    selectors,
  );
}
function contrast([a, b]) {
  function light(rgb) {
    const [r, g, b] = rgb
      .match(/\d+/g)
      .map((n) => n / 255)
      .map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4));
    return 0.05 + 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const ratio = light(a) / light(b);
  return Math.max(ratio, 1 / ratio);
}
async function geometry(p, touch) {
  const layout = await p.evaluate((touch) => {
    const box = document.querySelector(".studio");
    const canvas = box.querySelector("canvas");
    const rect = canvas.getBoundingClientRect();
    const bad = [];
    for (const node of box.querySelectorAll("button,select,input")) {
      const { x, right, width, height } = node.getBoundingClientRect();
      if (node.closest("dialog:not([open])")) continue;
      if (
        x < 0 ||
        right > innerWidth ||
        !height ||
        !width ||
        (touch && (height < 44 || width < 44)) ||
        (node.matches("button") &&
          (node.scrollWidth > node.clientWidth + 1 ||
            node.scrollHeight > node.clientHeight + 1))
      )
        bad.push([
          node.id || node.ariaLabel || node.textContent,
          width,
          height,
          node.scrollWidth,
          node.scrollHeight,
        ]);
    }
    return {
      bad,
      overflow: document.documentElement.scrollWidth - innerWidth,
      grid: box.querySelectorAll(".track button").length,
      aperture: [canvas.width, canvas.height, rect.width, rect.height],
      reduced: getComputedStyle(box.querySelector("#start")).transitionDuration,
    };
  }, touch);
  assert.deepEqual(layout.bad, []);
  assert.equal(layout.overflow, 0);
  assert.equal(layout.grid, 128);
  const [w, h, width, height] = layout.aperture;
  assert.deepEqual([w, h], [64, 32]);
  assert.ok(width > 0 && width === 2 * height);
  assert.equal(layout.reduced, "0s");
  return layout;
}

test("S in W shell with synthetic gallery and F reference, Japanese controls and real worklet", async (t) => {
  const synthetic = example();
  synthetic.meta.id = "user/example/gallery-test";
  synthetic.meta.title = "テスト作品";
  const program = await compile(synthetic);
  const digest = hash(program);
  const id = synthetic.meta.id;
  const query = "?id=" + encodeURIComponent(id) + "&v=" + version;
  const preview = await built();
  const browser = await chromium.launch({
    args: ["--disable-lcd-text", "--font-render-hinting=none"],
  });
  t.after(() => browser.close());
  const f = await fixture();
  t.after(() => f.httpServer.close());
  const reference =
    "http://127.0.0.1:" + f.httpServer.address().port + "/__fixture/";
  const folder = realEntry
    ? "test-results/studio/w-entry/"
    : "test-results/studio/screens/";
  mkdirSync(folder, { recursive: true });
  const rows = [];
  const errors = [];
  for (const [width, height] of [
    [360, 800],
    [767, 900],
    [768, 900],
    [1440, 960],
  ]) {
    for (const hasTouch of [false, true]) {
      const context = await browser.newContext({
        locale: "ja",
        viewport: { width, height },
        deviceScaleFactor: 1,
        hasTouch,
        colorScheme: "dark",
        reducedMotion: "reduce",
        serviceWorkers: "block",
      });
      try {
        const p = await context.newPage(),
          refPage = await context.newPage();
        p.on("pageerror", (e) => errors.push(e.message));
        const name = width + (hasTouch ? "-touch" : "-mouse");
        const path =
          "/api/v1/programs/" + encodeURIComponent(id) + "/versions/" + version;
        let invalid = false;
        await p.route("**/api/v1/**", (route) => {
          const req = new URL(route.request().url());
          if (req.pathname === path)
            return route.fulfill({
              json: {
                id,
                version,
                digest,
                bytes: program.length,
                authorId: "example",
                license: source.meta.license,
                state: "published",
              },
            });
          if (req.pathname === path + "/bytes")
            return route.fulfill({
              body: Buffer.from(invalid ? program.slice(1) : program),
              contentType: "application/octet-stream",
              headers: { etag: '"' + digest + '"' },
            });
          return route.abort();
        });
        await p.addInitScript(() => {
          const Audio = window.AudioContext;
          window.AudioContext = class extends Audio {
            constructor() {
              super({ sampleRate: 48000 });
              window.ac = this;
            }
          };
          Object.defineProperty(navigator, "requestMIDIAccess", {
            value: undefined,
            configurable: true,
          });
        });
        const studio = preview + "/studio";
        await p.goto(studio);
        const demo = p.getByRole("button", {
          name: "SDKデモ・光のものさしを試す",
        });
        await demo.waitFor();
        const cta = await demo.evaluate((b) => {
          const rect = b.getBoundingClientRect();
          return (
            rect.left >= 0 &&
            rect.right <= innerWidth &&
            b.scrollWidth <= b.clientWidth + 1 &&
            document.documentElement.scrollWidth === innerWidth &&
            (!matchMedia("(pointer: coarse)").matches ||
              Math.min(rect.height, rect.width) >= 44)
          );
        });
        assert.ok(cta);
        if (hasTouch) await demo.tap();
        else {
          await demo.focus();
          await p.keyboard.press("Enter");
        }
        await p.waitForSelector('[data-demo="lantern"]');
        assert.equal(
          await p.evaluate(() => document.activeElement.id),
          "start",
        );
        assert.equal(await p.evaluate(() => !!window.ac), false);
        await refPage.goto(reference);
        for (const theme of ["light", "dark", "system"]) {
          for (const page of [p, refPage]) {
            await page.selectOption("#theme", theme);
            await page.mouse.move(0, 0);
          }
          const label = name + "-" + theme + "-demo";
          const styles = await metrics(p, ["html", "#start", "#view"]);
          assert.deepEqual(
            styles,
            await metrics(refPage, ["html", "#new", "#clear"]),
            label,
          );
          const ratios = styles.map(contrast);
          assert.ok(ratios.every((n) => n >= 4.5));
          rows.push({
            label,
            styles,
            ratios,
            ...(await geometry(p, hasTouch)),
          });
          await p.screenshot({ path: folder + label + ".png", fullPage: true });
        }
        if (width === 360 && !hasTouch) {
          await p.goto(studio);
          await p.getByText("作品を選ぶ", { exact: true }).waitFor();
          assert.equal(await p.locator("#start").count(), 0);
          await p.screenshot({ path: folder + "empty.png" });
          invalid = true;
          await p.goto(studio + query);
          await p.locator('main [role="alert"]').waitFor();
          assert.equal(await p.locator("#start").count(), 0);
          await p.screenshot({ path: folder + "invalid.png" });
          invalid = false;
          await p.getByText("再試行", { exact: true }).click();
        } else await p.goto(studio + query);
        await p.waitForSelector("#hash");
        assert.equal(await p.textContent("#hash"), digest);
        assert.equal(await p.locator("[data-demo]").count(), 0);
        assert.equal(await p.locator("#theme").count(), 1);
        assert.equal(await p.locator("#program").count(), 0);
        assert.match(await p.textContent("#info"), /非対応/);
        assert.match(await p.textContent("#usb"), /未接続/);
        assert.equal(await p.textContent("#in"), "入力なし");
        assert.equal(await p.textContent("#out"), "出力なし");
        assert.equal(await p.evaluate(() => !!window.ac), false);
        await refPage.goto(reference);
        for (const theme of ["light", "dark", "system"]) {
          for (const page of [p, refPage]) {
            await page.selectOption("#theme", theme);
            await page.mouse.move(0, 0);
          }
          const label = name + "-" + theme;
          const styles = await metrics(p, ["html", "#start", "#view"]);
          const baseline = await metrics(refPage, ["html", "#new", "#clear"]);
          assert.deepEqual(styles, baseline, label);
          const ratios = styles.map(contrast);
          assert.ok(ratios.every((n) => n >= 4.5));
          const layout = await geometry(p, hasTouch);
          rows.push({ label, styles, ratios, ...layout });
          await p.screenshot({
            path: folder + label + "-studio.png",
            fullPage: true,
          });
          await refPage.screenshot({
            path: folder + label + "-fixture.png",
            fullPage: true,
          });
        }
        const help = p.getByRole("button", { name: "試聴の手順" });
        await help.focus();
        await p.keyboard.press("Enter");
        const dialog = p.locator("dialog");
        await dialog.waitFor();
        // Escape restores focus natively before W's queued close handler
        // runs. Observe the handler's return before starting the next Tab.
        await dialog.evaluate((node) => {
          node.addEventListener(
            "close",
            () => {
              node.dataset.closed = "yes";
            },
            { once: true },
          );
        });
        await p.keyboard.press("Escape");
        await p.waitForFunction(
          () =>
            document.querySelector(".studio dialog").dataset.closed === "yes" &&
            document.activeElement?.textContent === "試聴の手順",
        );
        await p.keyboard.press("Tab");
        const focus = await p.locator("#view").evaluate((button) => ({
          active: document.activeElement.id,
          visible: button.matches(":focus-visible"),
          outline: parseFloat(getComputedStyle(button).outlineWidth) > 0,
        }));
        assert.deepEqual(
          focus,
          { active: "view", visible: true, outline: true },
          name,
        );
        await p.keyboard.press("Enter");
        assert.equal(await p.getAttribute("canvas", "class"), "soft");
        const last = p.locator('[aria-label="H 16"]');
        if (hasTouch) await last.tap();
        else await last.click();
        assert.equal(await last.getAttribute("aria-pressed"), "true");
        await p.click("#clear");
        assert.equal(await last.getAttribute("aria-pressed"), "false");
        if (width === 360 && !hasTouch) {
          // A real failure in the release ledger must still block W.
          await p.evaluate(() => {
            const port = {
              id: "synthetic",
              name: "Test",
              state: "connected",
              async close() {
                throw Error("MIDI release failed");
              },
            };
            Object.defineProperty(navigator, "requestMIDIAccess", {
              value: async () => ({
                inputs: new Map([[port.id, port]]),
                outputs: new Map(),
              }),
            });
          });
          await p.click("#access");
          await p.selectOption("#in", "synthetic");
          await p.click('nav a[href="/programs"]');
          await p
            .getByText("終了を確認できないため、操作を停止しました。")
            .waitFor();
        }
        if (width === 360 && hasTouch) {
          await p.evaluate(() =>
            Object.defineProperty(navigator, "requestMIDIAccess", {
              value: async () => {
                throw Error("denied");
              },
            }),
          );
          await p.tap("#access");
          await p.getByText(/許可されません/).waitFor();
          await p.tap("#start");
          await p.waitForFunction(() =>
            document
              .querySelector(".studio [role=status]")
              .textContent.includes("再生中"),
          );
          await p.tap("#routes button:last-of-type");
          await p.tap('[aria-label="C 1"]');
          await p.tap('[aria-label="C 2"]');
          await p.tap("#play");
          await p.waitForFunction(
            () => document.querySelector("meter").value > 0,
          );
          const initial = await p.evaluate(() =>
            document.querySelector("canvas").toDataURL(),
          );
          await p.waitForFunction(
            (first) => document.querySelector("canvas").toDataURL() !== first,
            initial,
          );
          await p.screenshot({ path: folder + "playing.png", fullPage: true });
          await p.tap("#stop");
          await p.waitForFunction(() => ac.state === "closed");
          assert.equal(
            await p
              .locator("meter")
              .first()
              .evaluate((m) => m.value),
            0,
          );
          assert.match(
            await p.textContent(".studio [role=status]"),
            /停止中.*THRU/,
          );
          await p.tap("#start");
          await p.waitForFunction(() =>
            document
              .querySelector(".studio [role=status]")
              .textContent.includes("再生中"),
          );
          await p.tap('nav a[href="/studio"]');
          await p.getByText("作品を選ぶ", { exact: true }).waitFor();
          assert.equal(await p.evaluate(() => ac.state), "closed");
        }
      } finally {
        await context.close();
      }
    }
  }
  assert.deepEqual(errors, []);
  assert.equal(rows.length, 48);
  writeFileSync(folder + "measurements.json", JSON.stringify(rows, null, 2));
  console.log(
    "S W/F matched",
    rows.length,
    "pairs, zero overflow, aperture CSS widths",
    [...new Set(rows.map((row) => row.aperture[2]))],
    "min contrast",
    Math.min(...rows.flatMap((row) => row.ratios)),
  );
});

test("served SDK demo drives K stereo and changing RGB565 frames at both host rates", async () => {
  const origin = await built();
  const bytes = await (await fetch(origin + runtime.demo)).bytes();
  const core = await WebAssembly.compile(
    await (await fetch(origin + runtime.wasm)).bytes(),
  );
  const entry = await verifyDemo(bytes);
  for (const rate of [44100, 48000]) {
    const adapter = new Converter(rate);
    const engine = new Engine(await createEngine(core, entry.bytes));
    const src = new Float32Array(320),
      output = new Float32Array(adapter.length * 2);
    const frames = [],
      sent = [];
    const emit = (m) => {
      if (m.frame) frames.push([m.snapshot, hash(m.frame)]);
      if (m.sent) sent.push(m.sent);
    };
    function render(packets) {
      const peak = [0, 0];
      for (let n = 0; n < packets; n++) {
        for (let i = 0; i < 10; i++) engine.step(src, i * 32, emit);
        adapter.convert(src, output);
        output.forEach(
          (v, i) => (peak[i % 2] = Math.max(peak[i % 2], Math.abs(v))),
        );
      }
      return peak;
    }
    assert.deepEqual(render(10), [0, 0]);
    engine.admit({ route: 2, mix: 1 });
    engine.admit({ change: [2, 5000], at: 1900 });
    engine.admit({ change: [2, 0], at: 2200 });
    const gate = render(30);
    assert.ok(gate.every((v) => v > 0.001 && v <= 1));
    engine.admit({ event: [14] });
    render(10);
    assert.deepEqual(render(10), [0, 0]);
    engine.admit({ route: 2, mix: 1 });
    engine.admit({ event: [6, 0, 60, 90] });
    engine.admit({ event: [7, 0, 60, 0], at: engine.first + 300 });
    const note = render(30);
    assert.ok(note.every((v) => v > 0.001 && v <= 1));
    assert.equal(adapter.length * 90, rate * 0.3);
    assert.deepEqual(
      frames.map(([s]) => s),
      Array.from({ length: 9 }, (_, i) => i * 1600),
    );
    assert.ok(new Set(frames.map(([, frame]) => frame)).size >= 3);
    assert.deepEqual(sent, []);
    console.log("SDK demo K", rate, gate, note, "frames", frames.length);
  }
});

test("SDK demo in browser requires two gestures, plays, stops, retries and waits for disposal", async (t) => {
  const origin = await built();
  const studio = origin + "/studio";
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const rate of [44100, 48000]) {
    const p = await browser.newPage({ locale: "ja", serviceWorkers: "block" });
    const errors = [],
      requests = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (request) =>
      requests.push(new URL(request.url()).pathname),
    );
    await p.addInitScript((rate) => {
      const Audio = window.AudioContext,
        Node = window.AudioWorkletNode;
      window.calls = 0;
      Object.defineProperty(navigator, "requestMIDIAccess", {
        value:
          rate === 48000
            ? undefined
            : async () => {
                window.calls++;
                throw Error("denied");
              },
      });
      window.AudioContext = class extends Audio {
        constructor() {
          super({ sampleRate: rate });
          window.ac = this;
        }
        async close() {
          if (window.hold) {
            window.waiting = true;
            await window.hold.promise;
          }
          return super.close();
        }
      };
      window.AudioWorkletNode = class extends Node {
        constructor(...args) {
          super(...args);
          const analyser = args[0].createAnalyser();
          this.connect(analyser);
          const silent = args[0].createGain();
          silent.gain.value = 0;
          analyser.connect(silent).connect(args[0].destination);
          const data = new Float32Array(analyser.fftSize);
          window.peak = () => {
            analyser.getFloatTimeDomainData(data);
            return Math.max(...data.map(Math.abs));
          };
        }
      };
    }, rate);
    const cta = p.getByRole("button", { name: "SDKデモ・光のものさしを試す" });
    const status = p.locator(".studio [role=status]");
    await p.goto(studio + "?demo=/arbitrary.mado");
    await p.getByText("作品を選ぶ", { exact: true }).waitFor();
    assert.equal(await cta.count(), 0);
    await p.goto(studio);
    await cta.evaluate((b) => b.click());
    assert.equal(requests.includes(runtime.demo), false);
    // Aborting an in-flight import must not mount the old result on the next page.
    const complete = Promise.withResolvers();
    await p.route(
      "**" + runtime.demo,
      async (r) => {
        await complete.promise;
        await r.fulfill({
          contentType: "application/octet-stream",
          body: Buffer.from(program),
        });
      },
      { times: 1 },
    );
    await Promise.all([p.waitForRequest(origin + runtime.demo), cta.click()]);
    await p.click('nav a[href="/studio"]');
    complete.resolve();
    await cta.waitFor();
    assert.equal(await p.locator(".studio").count(), 0);
    await p.route(
      "**" + runtime.demo,
      (r) =>
        r.fulfill({
          contentType: "application/octet-stream",
          body: Buffer.alloc(1372),
        }),
      { times: 1 },
    );
    await cta.click();
    await p.locator('main [role="alert"]').waitFor();
    assert.equal(await p.locator("canvas").count(), 0);
    await cta.click();
    await p.waitForSelector('[data-demo="lantern"]');
    assert.equal(await p.textContent("#hash"), ref.digest);
    assert.match(
      await p.textContent("#title"),
      /光のものさし 1\.0\.0 .*CC0-1\.0/,
    );
    assert.equal(
      await p
        .locator("main input[type=file],#access,#usb,#slots,#enable")
        .count(),
      0,
    );
    await p.locator("#start").evaluate((b) => b.click());
    assert.equal(await p.evaluate(() => !!window.ac), false);
    assert.equal(requests.includes(runtime.wasm), false);
    const play = async (trigger) => {
      await p.click("#start");
      await p.waitForFunction(
        () =>
          document.querySelector("canvas").dataset.snapshot !== undefined &&
          document
            .querySelector(".studio [role=status]")
            .textContent.includes("再生中"),
      );
      assert.match(await status.textContent(), /THRU/);
      assert.equal(await p.evaluate(() => ac.sampleRate), rate);
      await p.click("#routes button:last-of-type");
      const first = await p.evaluate(() =>
        document.querySelector("canvas").toDataURL(),
      );
      await p.locator(trigger).focus();
      await p.keyboard.down("Space");
      await p.waitForFunction(
        (first) =>
          window.peak() > 0.0001 &&
          [...document.querySelectorAll(".studio meter")].every(
            (m) => m.value > 0,
          ) &&
          document.querySelector("canvas").toDataURL() !== first,
        first,
      );
      await p.keyboard.up("Space");
      console.log(
        "SDK demo browser",
        rate,
        trigger,
        await p.evaluate(() => ({
          peak: peak(),
          sample: document.querySelector("canvas").dataset.snapshot,
        })),
      );
    };
    await play('[aria-label="C ゲート"]');
    await p.click("#stop");
    await p.waitForFunction(() => ac.state === "closed");
    assert.match(await status.textContent(), /停止中.*THRU/);
    assert.equal(
      await p.evaluate(() =>
        [...document.querySelectorAll(".studio meter")].every(
          (m) => m.value === 0,
        ),
      ),
      true,
    );
    await play("#note");
    await p.click("#panic");
    await p.waitForFunction(() => ac.state === "closed");
    assert.match(await status.textContent(), /パニック.*THRU/);
    await p.click("#start");
    await p.waitForFunction(() =>
      document
        .querySelector(".studio [role=status]")
        .textContent.includes("再生中"),
    );
    await p.evaluate(() => {
      window.hold = Promise.withResolvers();
    });
    await p.click('nav a[href="/studio"]');
    await p.waitForFunction(() => window.waiting);
    assert.equal(await cta.count(), 0);
    assert.equal(await p.locator(".studio").count(), 0);
    await p.evaluate(() => hold.resolve());
    await cta.waitFor();
    assert.equal(await p.evaluate(() => ac.state), "closed");
    assert.equal(await p.evaluate(() => calls), 0);
    await cta.click();
    await p.waitForSelector("#start");
    await p.reload();
    await cta.waitFor();
    assert.equal(await p.locator("#start").count(), 0);
    assert.equal(await p.evaluate(() => !!window.ac), false);
    await cta.click();
    await p.waitForSelector("#start");
    await p.evaluate(() => {
      AudioContext.prototype.resume = async () => {
        throw new DOMException("denied", "NotAllowedError");
      };
    });
    await p.click("#start");
    await p.waitForFunction(() => window.ac?.state === "closed");
    assert.match(await status.textContent(), /許可されませんでした.*THRU/);
    await p.evaluate(() => {
      window.AudioContext = undefined;
    });
    await p.click("#start");
    assert.match(await status.textContent(), /音声機能に未対応/);
    assert.equal(await p.evaluate(() => calls), 0);
    assert.equal(
      requests.some(
        (path) => path.startsWith("/api/") || path === "/arbitrary.mado",
      ),
      false,
    );
    assert.deepEqual(errors, []);
    await p.close();
  }
});

test("SDK demo in browser recovers from all three canvas setup failures but blocks on close rejection", async (t) => {
  const origin = await built();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const p = await browser.newPage({ locale: "ja", serviceWorkers: "block" });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(origin + "/studio");
  const demo = p.getByRole("button", { name: "SDKデモ・光のものさしを試す" });
  await demo.waitFor();
  await p.evaluate(() => {
    // W's preliminary canvas check succeeds. Fail only the actual detached
    // Studio canvas, and only on the next attempt.
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (...args) {
      if (this.closest(".studio") && window.failCanvas) {
        const mode = window.failCanvas;
        window.failCanvas = null;
        if (mode === "null") return null;
        if (mode === "throw") throw Error("getContext");
        const ctx = get.apply(this, args);
        ctx.createImageData = () => {
          throw Error("createImageData");
        };
        return ctx;
      }
      return get.apply(this, args);
    };
    const Audio = window.AudioContext;
    window.opened = 0;
    window.AudioContext = class extends Audio {
      constructor() {
        super({ sampleRate: 48000 });
        window.opened++;
      }
      async close() {
        await super.close();
        throw Error("Audio release failed");
      }
    };
  });
  for (const mode of ["null", "throw", "image"]) {
    for (const target of ["/", "/programs"]) {
      await p.evaluate((mode) => {
        window.failCanvas = mode;
      }, mode);
      await demo.click();
      await p.getByText(/LED 表示を準備できませんでした/).waitFor();
      assert.equal(await p.evaluate(() => opened), 0);
      assert.equal(await p.locator(".studio").count(), 0);
      assert.ok(await demo.isEnabled());
      assert.ok(await demo.evaluate((b) => b === document.activeElement));
      await p.click('header a[href="' + target + '"]');
      await p.locator("main h1").waitFor();
      assert.equal(new URL(p.url()).pathname, target);
      assert.doesNotMatch(await p.textContent("main"), /終了を確認できない/);
      assert.equal(await p.evaluate(() => opened), 0);
      await p.click('nav a[href="/studio"]');
      await demo.waitFor();
    }
    console.log("Studio canvas recovery", mode, "home and programs");
  }
  await p.evaluate(() => {
    window.failCanvas = "image";
  });
  await demo.click();
  await p.getByText(/LED 表示を準備できませんでした/).waitFor();
  await demo.click();
  await p.waitForSelector("#start");
  assert.equal(await p.evaluate(() => opened), 0);
  await p.click("#start");
  await p.waitForSelector("canvas[data-snapshot]");
  await p.click('header a[href="/"]');
  await p.getByText("終了を確認できないため、操作を停止しました。").waitFor();
  assert.deepEqual(errors, []);
});
