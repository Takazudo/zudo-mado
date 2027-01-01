import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { bundle, serve } from "../../apps/site/build.mjs";
import { fixture } from "../../design/serve.mjs";

const output =
  !process.env.CI && process.env.W_DIAGNOSTIC_BROWSER
    ? "test-results/site-diagnostic"
    : "test-results/site-rc";
// Exact names under test-results/site-rc. The reference host paths retain
// their original trailing dash. Verify writes from this run, never stale files.
const accountStates = [
  "visitor",
  ...["register", "login"].flatMap((mode) =>
    ["", "-back", "-pending", "-error", "-member", "-logout"].map(
      (suffix) => mode + suffix,
    ),
  ),
];
const sharedShots = [
  "home",
  "fixture",
  "account",
  "device",
  "studio",
  "publish",
  "programs",
  "programs-detail",
  ...accountStates,
  "dialog",
  "fixture-modal",
  "fixture-error",
  "fixture-member",
  "fixture-logout",
];
const referenceShots = [
  "tokens-",
  "components-density-",
  "components-",
  "examples-",
  "components-preview-",
];
const written = new Set();
function record(filename) {
  assert(!written.has(filename), "duplicate evidence " + filename);
  written.add(filename);
}
function writeMetrics(name, data) {
  const file = name + ".json";
  writeFileSync(output + "/" + file, JSON.stringify(data));
  record(file);
}
function verifyEvidence() {
  const expected = [
    "unsupported-null.png",
    "unsupported-throw.png",
    "unsupported-draw.png",
  ];
  for (const width of [360, 767, 768, 1440])
    for (const theme of ["light", "dark"])
      for (const input of ["mouse", "touch"]) {
        const prefix = [width, theme, input].join("-");
        expected.push(prefix + ".json");
        for (const state of sharedShots)
          expected.push(prefix + "-" + state + ".png");
        if (process.env.W_COMPARE) {
          expected.push(prefix + "-reference.json");
          for (const state of referenceShots)
            expected.push(prefix + "-" + state + ".png");
        }
      }
  assert.deepEqual([...written].sort(), expected.sort());
  console.log(
    "W evidence writes",
    written.size,
    "PNG",
    expected.filter((x) => x.endsWith(".png")).length,
    "JSON",
    expected.filter((x) => x.endsWith(".json")).length,
  );
}
const styleFields = [
  "backgroundColor",
  "color",
  "fontFamily",
  "fontSize",
  "lineHeight",
  "borderRadius",
  "minHeight",
];
const homeSelectors = [
  "html",
  "figure",
  "figcaption button",
  ".primary",
  ".notes",
];
const fixtureSelectors = ["html", "article", "#clear", "#new", ".notes"];
const nestedSelectors = [
  ".zui-action",
  "[data-density=standard] .zui-action",
  ".zui-prose",
  ".zui-sample",
];

// Layout data only. Never serialize text, form values, requests, storage or URLs.
async function snapshot(page, selectors = {}) {
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate((selectors) => {
    const media = (query) => matchMedia(query).matches;
    const root = document.documentElement;
    function measure(element) {
      if (!element) return null;
      const style = getComputedStyle(element);
      const path = [];
      for (let node = element; node; node = node.parentElement) {
        const index = node.parentElement
          ? Array.prototype.indexOf.call(node.parentElement.children, node) + 1
          : 1;
        path.unshift(node.localName + ":nth-child(" + index + ")");
      }
      const { x, y, width, height } = element.getBoundingClientRect();
      return {
        selector: path.join(" > "),
        tag: element.localName,
        type: element.getAttribute("type"),
        autocomplete: element.getAttribute("autocomplete"),
        rect: { x, y, width, height },
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        background: style.backgroundColor,
        color: style.color,
        border: style.borderColor,
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
        outline: {
          color: style.outlineColor,
          style: style.outlineStyle,
          width: style.outlineWidth,
          offset: style.outlineOffset,
        },
        focusVisible: element.matches(":focus-visible"),
        theme: element.closest("[data-theme]")?.dataset.theme ?? null,
        colorScheme: style.colorScheme,
        density: element.closest("[data-density]")?.dataset.density ?? null,
        control: style.getPropertyValue("--control").trim(),
        row: style.getPropertyValue("--row").trim(),
        referenceControl: style
          .getPropertyValue("--size-zui-ui-control")
          .trim(),
        referenceRow: style.getPropertyValue("--size-zui-ui-row").trim(),
        minHeight: style.minHeight,
      };
    }
    const visible = (selector) =>
      Array.from(document.querySelectorAll(selector)).filter(
        (e) => e.getClientRects().length > 0,
      );
    const fields = Object.fromEntries(
      Object.entries(selectors).map(([role, selector]) => {
        const node = document.querySelector(selector);
        if (!node) throw Error("Missing evidence target " + selector);
        return [role, measure(node)];
      }),
    );
    return {
      environment: {
        dpr: devicePixelRatio,
        locale: navigator.language,
        lang: root.lang,
        viewport: { width: innerWidth, height: innerHeight },
        scrollX,
        scrollY,
        colorScheme: media("(prefers-color-scheme: dark)") ? "dark" : "light",
        pointer: media("(pointer: coarse)")
          ? "coarse"
          : media("(pointer: fine)")
            ? "fine"
            : "none",
        reducedMotion: media("(prefers-reduced-motion: reduce)"),
      },
      overflow: {
        scrollWidth: root.scrollWidth,
        clientWidth: root.clientWidth,
        horizontal: root.scrollWidth > innerWidth,
      },
      focus: measure(document.activeElement),
      controls: visible("a,button,select,input").map(measure),
      inputs: visible("input").map(measure),
      errors: visible("[role=alert]").map(measure),
      dialog: measure(document.querySelector("dialog[open]")),
      selectors,
      fields,
    };
  }, selectors);
}

async function fixtureFlow(ref, name, touch) {
  const states = {};
  const save = async (state, selectors) => {
    await bounds(ref, touch);
    states[state] = await snapshot(ref, selectors);
    await capture(ref, name + "-fixture-" + state);
  };
  const open = ref.locator("#new");
  await open.focus();
  await ref.keyboard.press("Enter");
  await ref.locator("dialog[open]").waitFor();
  assert(await ref.locator("#title:focus").count());
  const form = { field: "#title", submit: "#save", cancel: "#cancel" };
  await save("modal", form);
  await ref.locator("#save").click();
  await ref.locator("[role=alert]").waitFor();
  await save("error", { ...form, alert: "[role=alert]" });
  await ref.keyboard.press("Escape");
  await ref.locator("#new:focus").waitFor();
  states.closed = await snapshot(ref, { opener: "#new" });
  assert.equal(states.closed.dialog, null);
  await ref.locator("#login").click();
  assert.equal(await ref.locator("#state").textContent(), "下書き");
  await save("member", {
    logout: "#login",
    membership: "#state",
    announcement: "#status",
  });
  await ref.locator("#login").click();
  assert.equal(await ref.locator("#state").textContent(), "下書き例");
  await save("logout", {
    login: "#login",
    membership: "#state",
    announcement: "#status",
  });
  return states;
}

async function metrics(page, ...selectors) {
  return page.evaluate(
    (selectors) =>
      selectors.map((selector) => {
        const element = document.querySelector(selector),
          c = getComputedStyle(element);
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
function contrast(a, b) {
  function luminance(rgb) {
    return rgb
      .match(/\d+/g)
      .map(Number)
      .map((c) => c / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0.05);
  }
  const x = luminance(a),
    y = luminance(b);
  return Math.max(x, y) / Math.min(x, y);
}
async function bounds(page, touch) {
  assert.deepEqual(
    await page.evaluate((touch) => {
      const bad = [];
      if (document.documentElement.scrollWidth > innerWidth)
        bad.push("overflow");
      for (const node of document.querySelectorAll(
        "button, a, input, select",
      )) {
        const r = node.getBoundingClientRect();
        if (
          r.width &&
          (r.left < 0 ||
            r.right > innerWidth + 0.5 ||
            node.scrollWidth > node.clientWidth + 1 ||
            (touch && (r.width < 44 || r.height < 44)))
        )
          bad.push(node.outerHTML.slice(0, 100));
      }
      return bad;
    }, touch),
    [],
  );
}
async function capture(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: output + "/" + name + ".png",
    fullPage: true,
    timeout: 30000,
  });
  record(name + ".png");
}
async function matrix(browser, site, comparison, membership) {
  for (const [width, height] of [
    [360, 800],
    [767, 900],
    [768, 900],
    [1440, 960],
  ])
    for (const colorScheme of ["light", "dark"])
      for (const hasTouch of [false, true]) {
        const name = [width, colorScheme, hasTouch ? "touch" : "mouse"].join(
          "-",
        );
        const context = await browser.newContext({
          locale: "ja",
          viewport: { width, height },
          colorScheme,
          hasTouch,
          reducedMotion: hasTouch ? "reduce" : "no-preference",
          serviceWorkers: "block",
        });
        const page = await context.newPage(),
          ref = await context.newPage();
        page.setDefaultTimeout(15000);
        await ref.goto(comparison);
        await page.goto(site);
        const toggle = page.locator("figcaption button");
        if (!hasTouch) {
          await toggle.click();
          await page.mouse.move(0, 0);
          await page.waitForTimeout(200);
        }
        await bounds(page, hasTouch);
        await capture(page, name + "-home");
        await capture(ref, name + "-fixture");
        const styles = await metrics(page, ...homeSelectors);
        const fixtureStyles = await metrics(ref, ...fixtureSelectors);
        assert.deepEqual(styles, fixtureStyles);
        assert(contrast(...styles[0]) >= 4.5);
        assert(contrast(...styles[3]) >= 4.5);
        const border = await toggle.evaluate(
          (e) => getComputedStyle(e).borderTopColor,
        );
        assert(contrast(border, styles[0][0]) >= 3);
        const box = await page.locator("canvas").boundingBox();
        assert.deepEqual(
          await page.locator("canvas").evaluate((e) => [e.width, e.height]),
          [64, 32],
        );
        assert.equal(box.width, box.height * 2);
        const cta = await page.locator(".primary").boundingBox();
        assert(cta.y + cta.height <= height);
        const home = await snapshot(page, {
          paper: "html",
          panel: "figure",
          stage: "canvas",
          compact: "figcaption button",
          standard: ".primary",
          prose: ".notes",
          heading: "h1",
        });
        const fixtureHome = await snapshot(ref, {
          paper: "html",
          panel: "article",
          stage: "article canvas",
          compact: "#clear",
          standard: "#new",
          prose: ".notes",
          heading: "h1",
        });
        for (const { environment } of [home, fixtureHome]) {
          assert.equal(environment.dpr, 1);
          assert.equal(environment.locale, "ja");
          assert.deepEqual(environment.viewport, { width, height });
          assert.equal(environment.pointer, hasTouch ? "coarse" : "fine");
          assert.equal(environment.colorScheme, colorScheme);
          assert.equal(environment.reducedMotion, hasTouch);
        }
        const fixtureStates = await fixtureFlow(ref, name, hasTouch);
        const evidence = {
          schema: "mado-w-site-v1",
          styleFields,
          styles,
          box,
          cta,
          homeSelectors,
          fixtureSelectors,
          fixtureStyles,
          home,
          fixtureHome,
          fixtureStates,
          mapping: {
            home: "Aligned style slots: paper, panel, compact, standard, prose. W interactive stage vs F first study.",
            scopes:
              "Null theme or density means no explicit attribute. W and F inherit system theme and standard density by default. Compare environment, computed colors and control/row tokens.",
            dialog:
              "W device instructions and close button vs F draft form and cancel. Escape restores the respective opener.",
            input:
              "W account fields vs F #title only for standard input geometry and focus.",
            error:
              "W invalid code vs F guest save rejection. Compare alert styling and preserved input, not cause.",
            member:
              "W verified member and logout vs F local member toggle #login and status #state.",
            unsupported:
              "F has no registration, verification, resend, session restore or device instructions. W has no draft save form.",
          },
          routes: {},
          account: {},
          dialog: {},
        };
        if (process.env.W_COMPARE) {
          const headings = {
            "tokens/": "Design tokens",
            "components/density/": "Density",
            "components/": "コンポーネント",
            "examples/": "プロダクトの作例",
          };
          const hosts = {};
          for (const path of [
            "tokens/",
            "components/density/",
            "components/",
            "examples/",
            "components/preview/?slug=density&variant=Nested",
          ]) {
            const response = await ref.goto("http://127.0.0.1:4398/" + path);
            assert.equal(response.status(), 200);
            if (Object.hasOwn(headings, path)) {
              await ref.evaluate(() => document.fonts.ready);
              const [body, heading] = await metrics(ref, "body", "main h1");
              assert.deepEqual(body.slice(0, 2), styles[0].slice(0, 2));
              assert.equal(body[3], path === "examples/" ? "14px" : "16px");
              assert.equal(heading[1], styles[0][1]);
              assert(parseFloat(heading[3]) > parseFloat(body[3]));
              const title = ref.locator("main h1").first();
              assert.equal((await title.innerText()).trim(), headings[path]);
              const h = await title.boundingBox(),
                m = await ref.locator("main").first().boundingBox();
              assert(h.height >= parseFloat(heading[3]) && h.width > 0);
              assert(
                m.x >= 0 &&
                  m.x + m.width <= width + 0.5 &&
                  h.x >= m.x &&
                  h.x + h.width <= m.x + m.width + 0.5,
              );
              assert(
                await ref.evaluate(
                  () => document.documentElement.scrollWidth <= innerWidth,
                ),
              );
              hosts[path] = {
                body,
                heading,
                h,
                m,
                raw: await snapshot(ref, {
                  body: "body",
                  main: "main",
                  heading: "main h1",
                }),
              };
            }
            await capture(
              ref,
              name + "-" + path.split("?")[0].replaceAll("/", "-"),
            );
          }
          const [compact, standard, prose, panel] = await metrics(
            ref,
            ...nestedSelectors,
          );
          assert.deepEqual(compact.slice(2), styles[2].slice(2));
          assert.deepEqual(standard, styles[3]);
          assert.deepEqual(prose.slice(2, 5), styles[4].slice(2, 5));
          assert.deepEqual(panel.slice(0, 2), styles[1].slice(0, 2));
          const nested = {
            path: "components/preview/?slug=density&variant=Nested",
            compact,
            standard,
            prose,
            panel,
            raw: await snapshot(
              ref,
              Object.fromEntries(
                ["compact", "standard", "prose", "panel"].map((key, index) => [
                  key,
                  nestedSelectors[index],
                ]),
              ),
            ),
          };
          writeMetrics(name + "-reference", {
            schema: "mado-w-reference-v1",
            styleFields,
            ...hosts,
            nested,
            mapping: {
              body: "home.paper colors",
              heading: "home.heading foreground and hierarchy",
              main: "viewport containment",
              compact: "home.compact typography and sizing",
              standard: "home.standard",
              prose: "home.prose typography",
              panel: "home.panel colors",
            },
          });
        }
        const frame = () =>
          page.locator("canvas").evaluate((e) => e.toDataURL());
        const before = await frame();
        if (hasTouch) await toggle.tap();
        else await page.getByLabel("Ⅰ　左の波 ＋").click();
        assert.notEqual(await frame(), before);
        const opener = page.getByText("実機の操作", { exact: true });
        await opener.focus();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
        assert(
          contrast(
            await opener.evaluate((e) => getComputedStyle(e).outlineColor),
            styles[0][0],
          ) >= 3,
        );
        const openerSelector = {
          opener: ".deck > .row:last-child > .row > button",
        };
        evidence.dialog.before = await snapshot(page, openerSelector);
        await page.keyboard.press("Enter");
        await page.locator("dialog[open]").waitFor();
        await bounds(page, hasTouch);
        evidence.dialog.open = await snapshot(page, {
          ...openerSelector,
          close: "dialog button",
        });
        assert.equal(
          evidence.dialog.open.focus.selector,
          evidence.dialog.open.fields.close.selector,
        );
        await capture(page, name + "-dialog");
        await page.keyboard.press("Escape");
        assert(await opener.evaluate((e) => e === document.activeElement));
        evidence.dialog.closed = await snapshot(page, openerSelector);
        assert.equal(evidence.dialog.closed.dialog, null);
        assert.equal(
          evidence.dialog.closed.focus.selector,
          evidence.dialog.closed.fields.opener.selector,
        );
        await page.locator(".primary").click();
        await page
          .getByRole("button", { name: "SDKデモ・光のものさしを試す" })
          .waitFor();
        assert.equal(page.url(), new URL("/studio", site).href);
        assert.equal(await page.locator("#start").count(), 0);
        await page.goBack();
        await page.locator("canvas").waitFor();
        for (const path of [
          "/account",
          "/device",
          "/studio",
          "/publish",
          "/programs",
          "/programs/user/example/monitor?v=1.0.0",
        ]) {
          const response = await page.goto(site + path);
          assert.equal(response.status(), 200);
          await page.locator("h1").waitFor();
          await bounds(page, hasTouch);
          evidence.routes[path] = await snapshot(page, { heading: "h1" });
          await capture(
            page,
            name +
              "-" +
              path.split("/")[1] +
              (path.includes("?") ? "-detail" : ""),
          );
        }
        evidence.account = await accountFlow(
          page,
          membership,
          name,
          hasTouch,
          styles,
        );
        assert.deepEqual(Object.keys(evidence.account), accountStates);
        writeMetrics(name, evidence);
        console.log("W account and routes", name);
        await page.locator("select").selectOption("dark");
        await page.reload();
        assert.equal(
          await page.locator("html").getAttribute("data-theme"),
          "dark",
        );
        await context.close();
      }
}
async function accountFlow(page, site, name, touch, styles) {
  await page.goto(site + "/account");
  const click = async (text) => {
    const button = page.getByText(text, { exact: true });
    if (touch) await button.tap();
    else {
      await button.focus();
      await page.keyboard.press("Enter");
    }
  };
  const address = page.getByLabel("メールアドレス");
  const display = page.getByLabel("表示名");
  const code = page.getByLabel("メールの確認コード");
  const states = {};
  const state = async (step, field) => {
    await field.waitFor();
    assert(await field.evaluate((e) => document.activeElement === e), step);
    await bounds(page, touch);
    states[step] = await snapshot(page, { panel: ".account .panel" });
    assert.equal(states[step].errors.length, step.endsWith("-error") ? 1 : 0);
    await capture(page, name + "-" + step);
  };
  const expected = [];
  async function request(mode, email, displayName) {
    await click(
      {
        register: "登録コードを送信",
        login: "ログインコードを送信",
        resend: "コードを再送",
      }[mode],
    );
    await code.waitFor();
    expected.push({ mode, email, name: displayName });
    assert.deepEqual(await page.evaluate(() => window.calls), expected);
    assert.equal(await code.inputValue(), "");
    assert(await code.evaluate((e) => document.activeElement === e));
  }
  await state("visitor", address);
  assert.deepEqual((await metrics(page, "html"))[0], styles[0]);
  const input = await address.evaluate((e) => {
    const c = getComputedStyle(e);
    return {
      border: c.borderColor,
      background: c.backgroundColor,
      height: e.getBoundingClientRect().height,
    };
  });
  assert(contrast(input.border, input.background) >= 3);
  assert.equal(input.height, touch ? 44 : 36);
  for (const mode of ["register", "login"]) {
    const register = mode === "register";
    if (register) await click("新規登録");
    await address.fill("incomplete");
    await click(register ? "登録コードを送信" : "ログインコードを送信");
    assert.equal(
      await page.evaluate(() => window.calls.length),
      expected.length,
    );
    assert(
      await address.evaluate(
        (e) => e.validity.typeMismatch && document.activeElement === e,
      ),
    );
    await address.fill("first@example.test");
    if (register) await display.fill("登録前");
    await state(mode, register ? display : address);
    await request(mode, "first@example.test", register ? "登録前" : "");
    await code.fill("999999");
    await request("resend", "first@example.test", register ? "登録前" : "");
    await click("入力に戻る");
    await state(mode + "-back", address);
    assert.equal(await address.inputValue(), "first@example.test");
    assert.equal(await display.count(), register ? 1 : 0);
    if (register) {
      assert.equal(await display.inputValue(), "登録前");
      await display.fill("テスト会員");
    }
    await address.fill("member@example.test");
    await request(mode, "member@example.test", register ? "テスト会員" : "");
    await state(mode + "-pending", code);
    await code.fill("999999");
    await click("確認する");
    await page.locator("[role=alert]").waitFor();
    assert.equal(await code.inputValue(), "999999");
    await state(mode + "-error", code);
    await code.fill("123456");
    await click("確認する");
    const logout = page.getByText("ログアウト", { exact: true });
    await state(mode + "-member", logout);
    await click("スタジオ");
    await page.getByText("テスト用スタジオ").waitFor();
    await page.goBack();
    await page.getByText("確認済み").waitFor();
    await click("ログアウト");
    await state(mode + "-logout", address);
    assert.equal(await address.inputValue(), "");
  }
  return states;
}
async function synthetic(browser, site) {
  const page = await browser.newPage({
    locale: "ja",
    viewport: { width: 360, height: 800 },
    hasTouch: true,
    serviceWorkers: "block",
  });
  const click = (text) => page.getByText(text, { exact: true }).tap();
  await page.goto(site + "/studio?id=001&v=1.0.0");
  await page.locator("[role=alert]").waitFor();
  await click("再試行");
  await page.locator("[role=alert]").waitFor();
  await page.goto(site + "/device");
  await click("接続せずに光を動かす");
  await page.locator("canvas").waitFor();
  assert.deepEqual(
    await page.evaluate(async () => {
      const host = document.createElement("div");
      host.dataset.theme = "dark";
      host.dataset.density = "compact";
      document.body.append(host);
      const item = {
        id: "001",
        version: "1.0.0",
        digest: "0".repeat(64),
        status: "待機",
      };
      let removed;
      window.installQueue(host, [item], (entry) => {
        removed = entry.id;
        window.installQueue(host, [], () => {});
      });
      host.querySelector("button").click();
      const empty = host.textContent;
      const dialog = document.querySelector("dialog");
      host.append(dialog);
      dialog.showModal();
      const { colorScheme, minHeight } = getComputedStyle(
        dialog.querySelector("button"),
      );
      dialog.close();
      host.remove();
      return [removed, empty, colorScheme, minHeight];
    }),
    ["001", "転送待ちの作品はありません。", "dark", "44px"],
  );
  assert.deepEqual(
    await page.evaluate(async () => {
      const host = document.createElement("div");
      const log = [];
      let release;
      const gate = new Promise((resolve) => (release = resolve));
      const visit = window.router(
        host,
        {
          studio: async (root, url, _, signal) => {
            log.push(url.hash);
            if (url.hash === "#a") signal.onabort = () => log.push("aborted");
            return async () => {
              log.push("dispose");
              await gate;
              if (url.hash === "#c") throw Error();
            };
          },
        },
        [],
        10,
      );
      const url = (hash) => new URL("/studio#" + hash, location.href);
      await visit(url("a"));
      const b = visit(url("b")),
        c = visit(url("c"));
      await new Promise((ok) => setTimeout(ok, 30));
      log.push(host.textContent);
      release();
      await Promise.all([b, c]);
      await visit(url("d"));
      await visit(url("e"));
      log.push(host.textContent);
      return log;
    }),
    [
      "#a",
      "aborted",
      "dispose",
      "前の画面の終了を待っています。",
      "#c",
      "dispose",
      "終了を確認できないため、操作を停止しました。",
    ],
  );
  await page.close();
}
async function setup(t) {
  execFileSync("node_modules/.bin/tsc", ["-p", "apps/site"], {
    stdio: "inherit",
  });
  mkdirSync(output, { recursive: true });
  mkdirSync(".build", { recursive: true });
  const dir = resolve(mkdtempSync(".build/w-"));
  t.after(() => rmSync(dir, { recursive: true }));
  await bundle(dir);
  const server = await serve(dir);
  t.after(() => server.close());
  const site = "http://127.0.0.1:" + server.address().port;
  assert.equal((await fetch(site + "/__fixture/")).status, 404);
  const browser = await chromium.launch({
    args: ["--disable-lcd-text", "--font-render-hinting=none"],
    executablePath: process.env.CI
      ? undefined
      : process.env.W_DIAGNOSTIC_BROWSER,
  });
  t.after(() => browser.close());
  console.log("W Chromium", browser.version());
  return { browser, site, dir };
}
async function syntheticBuild(dir) {
  await bundle(dir, [
    {
      name: "synthetic-only",
      transform(code, id) {
        if (id.endsWith("/apps/site/entry.ts"))
          return 'import "../../tests/site/synthetic.ts"';
      },
    },
  ]);
}
test("home survives missing, throwing or failing 2D canvas", async (t) => {
  const { browser, site } = await setup(t);
  for (const failure of ["null", "throw", "draw"]) {
    const page = await browser.newPage({
      locale: "ja",
      viewport: { width: 360, height: 800 },
      serviceWorkers: "block",
      hasTouch: true,
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript((failure) => {
      if (failure === "draw")
        CanvasRenderingContext2D.prototype.putImageData = () => {
          throw Error("paint");
        };
      else
        HTMLCanvasElement.prototype.getContext = () => {
          if (failure === "throw") throw Error("blocked");
          return null;
        };
    }, failure);
    await page.goto(site);
    await page.locator("figure [role=status]").waitFor();
    assert.match(
      await page.locator("figure [role=status]").textContent(),
      /表示できません/,
    );
    assert.equal(await page.locator("button:disabled").count(), 7);
    assert.equal(await page.locator("canvas,[role=alert]").count(), 0);
    assert(await page.getByText("光を奏でる。").isVisible());
    assert(await page.getByText("作品を探す").isVisible());
    await bounds(page, true);
    await capture(page, "unsupported-" + failure);
    await page.getByText("実機の操作", { exact: true }).tap();
    await page.locator("dialog[open]").waitFor();
    await page.keyboard.press("Escape");
    await page.getByText("SDK 例を試奏する").tap();
    await page.getByRole("button", { name: "再試行" }).waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  }
});
test("new build waits for the old tab, activates and restarts offline", async (t) => {
  const { browser, site, dir } = await setup(t);
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(site);
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  const previous = await page.evaluate(async () => {
    await caches.open("another-app");
    return (await caches.keys()).find((key) => key.startsWith("mado-shell-"));
  });
  assert(previous);
  const worker = readFileSync(dir + "/sw.js", "utf8");
  await bundle(dir, [
    {
      name: "second-build",
      transformIndexHtml: (html) => html.replace("<title>", "<title>更新済み "),
    },
  ]);
  assert.notEqual(readFileSync(dir + "/sw.js", "utf8"), worker);
  const next = context.waitForEvent("serviceworker");
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.ready).update();
  });
  const candidate = await next;
  await page.waitForFunction(
    async () =>
      (await navigator.serviceWorker.ready).waiting?.state === "installed",
  );
  assert(!(await page.title()).includes("更新済み"));
  assert((await page.evaluate(() => caches.keys())).includes(previous));
  await page.close();
  await candidate.evaluate(async (previous) => {
    const deadline = Date.now() + 15000;
    while (
      (await caches.keys()).includes(previous) ||
      self.registration.active?.state !== "activated"
    ) {
      if (Date.now() > deadline) throw Error("activation timeout");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }, previous);
  await context.setOffline(true);
  const restart = await context.newPage();
  const response = await restart.goto(site);
  assert(response.fromServiceWorker());
  assert.match(await restart.title(), /^更新済み/);
  await restart.locator("canvas").waitFor();
  const keys = await restart.evaluate(() => caches.keys());
  assert(keys.includes("another-app"));
  assert(!keys.includes(previous));
  assert.equal(keys.filter((k) => k.startsWith("mado-shell-")).length, 1);
  assert(
    await restart.evaluate(
      async () =>
        !(
          await Promise.all(
            [
              "/account",
              "/api/v1/session",
              "/private",
              "/core.wasm",
              "/assets/studio-worker.mjs",
              "/assets/studio-lantern.mado",
              "/assets/studio-output.mjs",
            ].map((path) => caches.match(path)),
          )
        ).some(Boolean),
    ),
  );
  await context.close();
});
test("isolated adapters and comparison matrix", async (t) => {
  const { browser, site, dir } = await setup(t);
  const second = dir + "/synthetic";
  await syntheticBuild(second);
  const server = await serve(second);
  t.after(() => server.close());
  const membership = "http://127.0.0.1:" + server.address().port;
  await synthetic(browser, membership);
  const f = await fixture();
  t.after(() => f.httpServer.close());
  await matrix(
    browser,
    site,
    "http://127.0.0.1:" + f.httpServer.address().port + "/__fixture/",
    membership,
  );
  verifyEvidence();
});
