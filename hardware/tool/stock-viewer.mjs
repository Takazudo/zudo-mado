// Synthetic diagnostics only. Run manually with F's Playwright installation.
import { chromium } from "@playwright/test";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  rmSync,
} from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { pack, json } from "./pack.mjs";

const { stack, env, work } = pack();
const output = resolve("test-results/H");
mkdirSync(output, { recursive: true });
cpSync(stack + "/dist", work + "/connected", { recursive: true });
const file = stack + "/boards/front/board.json",
  board = json(file);
board.vias = board.vias.filter((v) => v.id !== "up");
writeFileSync(file, JSON.stringify(board));
execFileSync("npm", ["run", "build"], { cwd: stack, env, stdio: "inherit" });
cpSync(stack + "/dist", work + "/open", { recursive: true });
const server = createServer((req, res) => {
  const name = req.url.split("?")[0];
  if (
    !/^\/(connected|open)\/(index\.html|mount\.js|view\.json|viewer\.css)$/.test(
      name,
    )
  ) {
    res.writeHead(404).end();
    return;
  }
  res.setHeader(
    "Content-Type",
    {
      js: "text/javascript",
      html: "text/html",
      json: "application/json",
      css: "text/css",
    }[name.split(".").at(-1)],
  );
  res.end(readFileSync(work + name));
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const browser = await chromium.launch();
const results = [];
try {
  for (const width of [360, 767, 768, 820, 821, 1440]) {
    const height = width === 360 ? 800 : width === 1440 ? 960 : 900;
    for (const theme of ["dark", "light"]) {
      const touch = width <= 820;
      const page = await browser.newPage({
        locale: "ja",
        colorScheme: theme,
        reducedMotion: "reduce",
        hasTouch: touch,
        viewport: { width, height },
      });
      page.setDefaultTimeout(4000);
      const menu = page.getByLabel("Application menu");
      const select = (view) =>
        page.locator('nav [data-view="' + view + '"]').click();
      for (const state of ["connected", "open"]) {
        await page.goto(
          "http://127.0.0.1:" +
            server.address().port +
            "/" +
            state +
            "/index.html",
        );
        if (theme === "light") {
          // The CLI page is fixed dark. Also exercise the public mount's light option.
          await page.route(
            "**/view.json",
            (route) =>
              route.fulfill({ body: "{}", contentType: "application/json" }),
            { times: 1 },
          );
          await page.evaluate(async () => {
            const { mount } = await import("./mount.js");
            const root = document.createElement("div");
            document.body.replaceChildren(root);
            mount(root, {
              src: "./view.json",
              theme: "light",
              height: "100dvh",
            });
          });
          await page.getByText(/Unavailable · Invalid data/).waitFor();
          await page.getByText("Load viewer", { exact: true }).click();
        }
        await menu.focus();
        await page.keyboard.press("Enter");
        await page.keyboard.press("Escape");
        assert(await menu.evaluate((el) => el === document.activeElement));
        const find = page.getByLabel("Find net or pin");
        await find.fill("absent000");
        await page.getByText("No matches").waitFor();
        await find.fill("");
        await select("pcb");
        await page
          .getByLabel("Board", { exact: true })
          .selectOption("instance:panel");
        const pad = page.locator('[data-pick="pad:front:front:upper:chip:2"]');
        if (touch) await pad.tap();
        else await pad.click();
        assert.equal(await pad.getAttribute("aria-pressed"), "true");
        assert.equal(
          await page.locator(".zpg-stage svg").getAttribute("aria-label"),
          "PCB · 46 × 36 mm",
        );
        await page.getByText(/Go to core:out/).click();
        assert.equal(
          await page.locator(".zpg-viewer").getAttribute("data-selected"),
          "pin:core:tap:point:tip",
        );
        await page.getByText("Back", { exact: true }).click();
        await select("schematic");
        await page
          .locator('[data-contact="pin:front:upper:res:b"][data-probed]')
          .waitFor();
        await select("copper");
        const layer = page.locator('button[data-layer="B.Cu"]');
        await layer.click();
        assert.equal(await page.locator('[data-side="B.Cu"]').count(), 0);
        await layer.click();
        assert((await page.locator('[data-side="B.Cu"]').count()) > 0);
        await page
          .getByText(
            state === "connected"
              ? "Connected · 1 pad group"
              : "Disconnected · 2 pad groups",
            { exact: true },
          )
          .waitFor();
        await page
          .getByText(/^(Connected|Disconnected) · \d pad group/)
          .scrollIntoViewIfNeeded();
        const m = await page.evaluate(() => {
          const el = document.querySelector(".zpg-viewer"),
            style = getComputedStyle(el);
          const nav = document.querySelector("nav button"),
            cs = getComputedStyle(nav);
          const small = [...el.querySelectorAll("button,select,input")].filter(
            (b) =>
              b.offsetWidth &&
              b.offsetHeight &&
              (b.offsetHeight < 44 || b.offsetWidth < 44),
          ).length;
          const luminance = (c) =>
            c
              .match(/\d+/g)
              .map((v) => Number(v) / 255)
              .reduce(
                (sum, v, i) =>
                  sum +
                  [0.2126, 0.7152, 0.0722][i] *
                    (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4),
                0,
              );
          const [l, h] = [style.color, style.backgroundColor]
            .map(luminance)
            .sort((a, b) => a - b);
          return {
            contrast: (h + 0.05) / (l + 0.05),
            small,
            width: el.clientWidth,
            overflow: document.documentElement.scrollWidth - innerWidth,
            columns: getComputedStyle(document.querySelector(".zpg-workspace"))
              .gridTemplateColumns,
            control: cs.minHeight,
            foreground: style.color,
            background: style.backgroundColor,
            theme: el.dataset.theme,
          };
        });
        assert.equal(m.theme, theme);
        assert(m.contrast >= 4.5);
        results.push({
          width,
          height,
          mode: theme === "light" ? "public mount" : "CLI",
          state,
          touch,
          ...m,
        });
        assert.equal(m.overflow, 0);
        assert.equal(m.columns.split(" ").length, width <= 820 ? 1 : 3);
        await page.screenshot({
          path: output + "/" + width + "-" + theme + "-" + state + ".png",
        });
      }
      await page.close();
    }
  }
} finally {
  writeFileSync(
    output + "/stock.json",
    JSON.stringify(results, null, 2) + "\n",
  );
  await browser.close();
  server.close();
}
console.log(browser.version(), results.length, "stock cases");
rmSync(work, { recursive: true });
assert(
  !results.some((r) => r.touch && r.small),
  "Stock coarse controls below 44px",
);
