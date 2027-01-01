import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { preview } from "vite";

const sizes = [
  [360, 800],
  [767, 900],
  [768, 900],
  [1440, 960],
];
const out = "test-results/manuals";
function measure() {
  const body = getComputedStyle(document.body);
  const heading = document.querySelector("h1");
  const title = getComputedStyle(heading);
  const targets = [...document.querySelectorAll("header a, main a, button")]
    .filter((el) => {
      const r = el.getBoundingClientRect();
      return (
        r.width &&
        r.right > 0 &&
        r.left < innerWidth &&
        !el.closest("[inert],[aria-hidden=true]") &&
        getComputedStyle(el).visibility !== "hidden"
      );
    })
    .map((el) => {
      const r = el.getBoundingClientRect();
      return [
        el.ariaLabel || el.innerText.slice(0, 32),
        r.left,
        r.right,
        r.width,
        r.height,
        getComputedStyle(el).minHeight,
      ];
    });
  return {
    theme: document.documentElement.dataset.themePack,
    lang: document.documentElement.lang,
    ink: body.color,
    paper: body.backgroundColor,
    token: body.getPropertyValue("--color-fg"),
    font: title.fontFamily,
    heading: title.fontSize,
    width: document.documentElement.scrollWidth,
    targets,
  };
}
function luminance(rgb) {
  return rgb
    .match(/\d+/g)
    .map((n) => n / 255)
    .map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4))
    .reduce((v, n, i) => v + n * [0.2126, 0.7152, 0.0722][i], 0);
}
async function capture(page, origin, width, touch, tag) {
  const results = {};
  for (const [name, path, label] of [
    ["index", "/", "立体プレビュー"],
    ["components", "/docs/components/", "No component record is published yet"],
    ["verification", "/docs/verification/", "NEEDS BENCH"],
  ]) {
    const response = await page.goto(origin + path);
    assert.equal(response.status(), 200);
    await page
      .locator("main")
      .getByText(label, { exact: false })
      .first()
      .waitFor();
    if (name === "verification") {
      assert.match(
        await page.locator("main").innerText(),
        /実機未検証[\s\S]*UNSOURCED/,
      );
      if (width < 1280) {
        const toc = page.locator("[data-zd-mobile-toc] button");
        await toc.focus();
        await toc.press("Enter");
        const item = page.locator("[data-zd-mobile-toc] a").nth(1);
        await item.waitFor();
        assert.equal(await item.innerText(), "測定が必要な項目");
      }
    }
    const metrics = await page.evaluate(measure);
    results[name] = metrics;
    const file = out + "/" + tag + "-" + name;
    writeFileSync(file + ".json", JSON.stringify(metrics, null, 2));
    await page.screenshot({ path: file + ".png" });
    assert.equal(metrics.lang, "ja");
    assert.equal(metrics.theme, "graphite");
    assert.ok(metrics.token);
    assert.ok(metrics.width <= width, file);
    const [lo, hi] = [metrics.paper, metrics.ink]
      .map(luminance)
      .sort((a, b) => a - b);
    assert.ok((hi + 0.05) / (lo + 0.05) >= 4.5);
    if (touch && tag.endsWith("-site")) {
      for (const [label, left, right, w, h] of metrics.targets) {
        assert.ok(
          w >= 44 && h >= 44 && left >= -0.5 && right <= width + 0.5,
          JSON.stringify({ file, label, left, right, w, h }),
        );
      }
    }
    if (name === "verification" && width < 1280) {
      const toc = page.locator("[data-zd-mobile-toc] button");
      if (touch) await toc.tap();
      else await toc.press("Space");
      await page
        .locator("[data-zd-mobile-toc] a")
        .first()
        .waitFor({ state: "hidden" });
      if (!touch)
        assert.ok(await toc.evaluate((el) => document.activeElement === el));
    }
  }
  return results;
}
export async function compare(t) {
  mkdirSync(out, { recursive: true });
  const server = await preview({
    configFile: false,
    root: "manuals/doc",
    preview: { host: "127.0.0.1", port: 0 },
  });
  t.after(() => server.close());
  const origin = server.resolvedUrls.local[0].replace(/\/$/, "");
  const browser = await chromium.launch({
    args: ["--enable-unsafe-swiftshader"],
  });
  t.after(() => browser.close());
  for (const mode of ["unsupported", "recover"]) {
    const page = await browser.newPage({
      locale: "ja",
      viewport: { width: 360, height: 800 },
      hasTouch: true,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(12000);
    if (mode === "unsupported")
      await page.addInitScript(() => {
        const original = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
          return kind.includes("webgl")
            ? null
            : original.call(this, kind, ...args);
        };
      });
    else
      await page.route(
        "**/layout/stage.json",
        (route) => route.fulfill({ status: 503, body: "offline" }),
        { times: 1 },
      );
    await page.goto(origin + "/docs/hardware/");
    await page.locator("article h2").last().scrollIntoViewIfNeeded();
    await page
      .getByText(
        mode === "unsupported"
          ? /WebGLが使えません/
          : /3Dビューを読み込めませんでした/,
      )
      .first()
      .waitFor();
    await page.screenshot({ path: out + "/" + mode + ".png" });
    if (mode === "recover") {
      await page.getByRole("button", { name: "再試行" }).tap();
      await page.locator("main canvas").first().waitFor();
      await page.getByRole("button", { name: "レイヤー", exact: true }).tap();
      await page.getByText("操作子", { exact: true }).first().waitFor();
    }
    await page.close();
  }
  for (const [width, height] of sizes)
    for (const touch of [true, false]) {
      const page = await browser.newPage({
        locale: "ja",
        viewport: { width, height },
        hasTouch: touch,
        reducedMotion: "reduce",
        colorScheme: touch ? "light" : "dark",
      });
      page.setDefaultTimeout(8000);
      const tag = width + (touch ? "-touch" : "-keyboard");
      const site = await capture(page, origin, width, touch, tag + "-site");
      if (process.env.MANUALS_REFERENCE) {
        const ref = await capture(
          page,
          process.env.MANUALS_REFERENCE,
          width,
          touch,
          tag + "-reference",
        );
        for (const name in site)
          for (const key of ["ink", "paper", "token", "heading", "font"])
            assert.equal(site[name][key], ref[name][key]);
      }
      await page.goto(origin + "/");
      const link = page.getByRole("link", {
        name: "立体プレビュー",
        exact: true,
      });
      if (touch) await link.tap();
      else await link.press("Enter");
      await page.waitForURL(/\/docs\/hardware\/?$/);
      const stage = page.locator("main canvas").first();
      await stage.scrollIntoViewIfNeeded();
      await stage.waitFor();
      const layers = page.getByRole("button", {
        name: "レイヤー",
        exact: true,
      });
      if ((await layers.getAttribute("aria-pressed")) === "true") {
        await layers.click();
        await page
          .locator("figure[data-stage-panel]")
          .waitFor({ state: "detached" });
      }
      if (touch) await layers.tap();
      else await layers.press("Enter");
      await page.getByText("操作子", { exact: true }).first().waitFor();
      await page.screenshot({ path: out + "/" + tag + "-layers.png" });
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        width,
      );
      await page.close();
    }
}
