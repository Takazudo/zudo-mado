// Independent contract for #45 0249553. Never derive the allowlist from run output.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { crc32, inflateSync } from "node:zlib";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const eq = assert.deepEqual;
function keys(value, list) {
  assert(value && typeof value === "object" && !Array.isArray(value));
  eq(
    Object.keys(value).sort(),
    (typeof list === "string" ? list.split(" ") : [...list]).sort(),
  );
}
const words = (s) => s.split(" ");
export const conditions = [];
for (const width of [360, 767, 768, 1440])
  for (const theme of ["light", "dark"])
    for (const input of ["mouse", "touch"])
      conditions.push({
        width,
        height: width === 360 ? 800 : width === 1440 ? 960 : 900,
        theme,
        input,
        prefix: [width, theme, input].join("-"),
      });
const modes = ["register", "login"];
const account = [
  "visitor",
  ...modes.flatMap((m) =>
    ["", "-back", "-pending", "-error", "-member", "-logout"].map((s) => m + s),
  ),
];
const routes = words(
  "/account /device /studio /publish /programs /programs/user/example/monitor?v=1.0.0",
);
const hosts = words("tokens/ components/density/ components/ examples/");
const shots = [
  ...account,
  ...words(
    "home fixture account device studio publish programs programs-detail dialog fixture-modal fixture-error fixture-member fixture-logout tokens- components-density- components- examples- components-preview-",
  ),
];
export const names = [
  ...words("unsupported-null.png unsupported-throw.png unsupported-draw.png"),
  ...conditions.flatMap(({ prefix: p }) => [
    p + ".json",
    p + "-reference.json",
    ...shots.map((s) => p + "-" + s + ".png"),
  ]),
].sort();
const inventory = sha(names.join("\n") + "\n");
eq(
  inventory,
  "b88a579894b607537787a29c6707c605f35d46b4cbb4a8aae62eca0d3e15040f",
);

// Chromium full-page PNGs: accept only the non-interlaced 8-bit RGB(A)
// stream. No metadata, attachments, extra streams or trailing bytes.
export function png(b, { width, height }) {
  eq(b.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  let pos = 8,
    h,
    channels,
    done = false;
  const blocks = [];
  while (pos < b.length) {
    const len = b.readUInt32BE(pos),
      end = pos + 8 + len;
    assert(!done && end + 4 <= b.length);
    eq(crc32(b.subarray(pos + 4, end)), b.readUInt32BE(end));
    const kind = b.toString("latin1", pos + 4, pos + 8),
      bytes = b.subarray(pos + 8, end);
    if (pos === 8) {
      eq(kind, "IHDR");
      eq(len, 13);
      eq(bytes.readUInt32BE(), width);
      h = bytes.readUInt32BE(4);
      assert(h >= height && width * h <= 64000000);
      channels = bytes[9] === 2 ? 3 : 4;
      eq([...bytes.subarray(8)], [8, channels === 3 ? 2 : 6, 0, 0, 0]);
    } else if (kind === "IDAT") blocks.push(bytes);
    else {
      eq(kind, "IEND");
      eq(len, 0);
      done = true;
    }
    pos = end + 4;
  }
  assert(done && blocks.length);
  const data = Buffer.concat(blocks),
    stride = width * channels + 1;
  const { buffer, engine } = inflateSync(data, {
    info: true,
    maxOutputLength: h * stride,
  });
  eq(engine.bytesWritten, data.length);
  eq(buffer.length, h * stride);
  // All byte samples are legal in RGB(A). Check each scanline filter
  // and reconstruct samples, including Paeth predictors.
  for (let row = 0; row < buffer.length; row += stride) {
    const filter = buffer[row];
    assert(filter <= 4);
    if (!filter) continue;
    for (let i = row + 1; i < row + stride; i++) {
      const left = i > row + channels,
        a = left ? buffer[i - channels] : 0,
        b = row ? buffer[i - stride] : 0,
        c = row && left ? buffer[i - stride - channels] : 0;
      const pa = Math.abs(b - c),
        pb = Math.abs(a - c),
        pc = Math.abs(a + b - 2 * c);
      buffer[i] +=
        filter === 1
          ? a
          : filter === 2
            ? b
            : filter === 3
              ? (a + b) >> 1
              : pa <= pb && pa <= pc
                ? a
                : pb <= pc
                  ? b
                  : c;
    }
  }
  return { width, height: h };
}

const styleFields = words(
  "backgroundColor color fontFamily fontSize lineHeight borderRadius minHeight",
);
const roles = words("paper panel compact standard prose");
const homeSelectors = [
  "html",
  "figure",
  "figcaption button",
  ".primary",
  ".notes",
];
const fixtureSelectors = words("html article #clear #new .notes");
const nestedSelectors = {
  compact: ".zui-action",
  standard: "[data-density=standard] .zui-action",
  prose: ".zui-prose",
  panel: ".zui-sample",
};
export const mapping = {
  site: {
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
  reference: {
    body: "home.paper colors",
    heading: "home.heading foreground and hierarchy",
    main: "viewport containment",
    compact: "home.compact typography and sizing",
    standard: "home.standard",
    prose: "home.prose typography",
    panel: "home.panel colors",
  },
};
function text(s) {
  assert(
    typeof s === "string" &&
      s.length <= 1024 &&
      !/[\x00-\x1f@]|:\/\/|bearer\s|data:|url\s*\(|github_pat_|gh[pousr]_/i.test(
        s,
      ),
    "invalid layout string",
  );
}
function dimensions(v) {
  keys(v, "x y width height");
  for (const n of Object.values(v))
    assert(Number.isFinite(n) && Math.abs(n) <= 1e6);
  assert(v.width >= 0 && v.height >= 0);
}
function element(e) {
  keys(
    e,
    "selector tag type autocomplete rect scrollWidth clientWidth scrollHeight clientHeight background color border fontFamily fontSize lineHeight outline focusVisible theme colorScheme density control row referenceControl referenceRow minHeight",
  );
  dimensions(e.rect);
  for (const k of words("scrollWidth clientWidth scrollHeight clientHeight"))
    assert(Number.isSafeInteger(e[k]) && e[k] >= 0);
  for (const k of words(
    "selector tag background color border fontFamily fontSize lineHeight colorScheme control row referenceControl referenceRow minHeight",
  ))
    text(e[k]);
  assert.match(
    e.selector,
    /^[-\w]+:nth-child\([1-9]\d*\)( > [-\w]+:nth-child\([1-9]\d*\))*$/,
  );
  eq(e.selector.split(" > ").at(-1).split(":")[0], e.tag);
  for (const k of words("type autocomplete theme density"))
    if (e[k] !== null) text(e[k]);
  keys(e.outline, "color style width offset");
  Object.values(e.outline).forEach(text);
  eq(typeof e.focusVisible, "boolean");
}
function style(row, e) {
  assert(Array.isArray(row));
  eq(row.length, 7);
  row.forEach(text);
  eq(
    [...row.slice(0, 5), row[6]],
    [
      e.background,
      e.color,
      e.fontFamily,
      e.fontSize,
      e.lineHeight,
      e.minHeight,
    ],
  );
}
function measuredControl(s, e) {
  eq(
    s.controls.filter((c) => c.selector === e.selector),
    [e],
  );
  assert(e.rect.height > 0 && e.rect.width > 0);
}
function focused(s, e) {
  eq(s.focus, e);
  measuredControl(s, e);
}

// W snapshot() counts element siblings only. Pin roles to the reviewed
// design/index.html structure, without requiring the same geometry after a toggle.
const body = "html:nth-child(1) > body:nth-child(2) > ";
const fixtureMain = body + "main:nth-child(2) > ";
function fixtureMembership(s, key) {
  const action = s.fields[key];
  eq(
    action.selector,
    body +
      "header:nth-child(1) > div:nth-child(1) > div:nth-child(2) > button:nth-child(2)",
  );
  measuredControl(s, action);
  for (const [node, path] of [
    [
      s.fields.membership,
      "div:nth-child(3) > article:nth-child(2) > div:nth-child(2) > span:nth-child(2)",
    ],
    [s.fields.announcement, "p:nth-child(6)"],
  ]) {
    eq(node.selector, fixtureMain + path);
    assert(node.rect.width > 0 && node.rect.height > 0);
    assert(!s.controls.some((c) => c.selector === node.selector));
  }
}
export function pair(w, r, c) {
  const { width, height, theme, input } = c,
    touch = input === "touch";
  let count = 0;
  function snap(s, selectors, modal = false, reference = false) {
    count++;
    keys(
      s,
      "environment overflow focus controls inputs errors dialog selectors fields",
    );
    const { scrollX, scrollY } = s.environment;
    assert(Number.isFinite(scrollX) && Number.isFinite(scrollY));
    eq(s.environment, {
      lang: "ja",
      scrollX,
      scrollY,
      dpr: 1,
      locale: "ja",
      viewport: { width, height },
      colorScheme: theme,
      pointer: touch ? "coarse" : "fine",
      reducedMotion: touch,
    });
    keys(s.overflow, "scrollWidth clientWidth horizontal");
    for (const n of [s.overflow.clientWidth, s.overflow.scrollWidth])
      assert(Number.isInteger(n) && n > 0 && n <= width);
    eq(s.overflow.horizontal, false);
    eq(s.selectors, selectors);
    keys(s.fields, Object.keys(selectors));
    Object.values(s.fields).forEach(element);
    element(s.focus);
    for (const group of [s.controls, s.inputs, s.errors]) {
      assert(Array.isArray(group));
      group.forEach(element);
    }
    eq(
      s.inputs,
      s.controls.filter((e) => e.tag === "input"),
    );

    if (modal) {
      element(s.dialog);
      eq(s.dialog.tag, "dialog");
      assert(s.dialog.rect.width > 0 && s.dialog.rect.height > 0);
    } else eq(s.dialog, null);
    if (!reference)
      for (const { rect, scrollWidth, clientWidth } of s.controls)
        if (rect.width) {
          assert(
            rect.x >= 0 &&
              rect.x + rect.width <= width + 0.5 &&
              scrollWidth <= clientWidth + 1,
          );
          if (touch) assert(rect.width >= 44 && rect.height >= 44);
        }
  }
  keys(
    w,
    "schema styleFields styles fixtureStyles homeSelectors fixtureSelectors box cta home fixtureHome mapping fixtureStates dialog routes account",
  );
  keys(r, ["schema", "styleFields", "mapping", "nested", ...hosts]);
  eq(w.schema, "mado-w-site-v1");
  eq(r.schema, "mado-w-reference-v1");
  eq(w.mapping, mapping.site);
  eq(r.mapping, mapping.reference);
  eq(w.styleFields, styleFields);
  eq(r.styleFields, styleFields);
  eq(w.homeSelectors, homeSelectors);
  eq(w.fixtureSelectors, fixtureSelectors);
  eq(w.styles, w.fixtureStyles);
  assert(Array.isArray(w.styles));
  eq(w.styles.length, 5);
  for (const [s, sel, stage] of [
    [w.home, homeSelectors, "canvas"],
    [w.fixtureHome, fixtureSelectors, "article canvas"],
  ]) {
    snap(s, {
      ...Object.fromEntries(roles.map((key, i) => [key, sel[i]])),
      stage,
      heading: "h1",
    });
    roles.forEach((key, i) => style(w.styles[i], s.fields[key]));
  }
  eq(w.box, w.home.fields.stage.rect);
  eq(w.cta, w.home.fields.standard.rect);
  assert(
    w.box.width > 0 &&
      w.box.width === w.box.height * 2 &&
      w.cta.height > 0 &&
      w.cta.y + w.cta.height <= height,
  );
  const d = w.dialog,
    f = w.fixtureStates,
    opener = { opener: ".deck > .row:last-child > .row > button" };
  keys(d, "before open closed");
  keys(f, "modal error closed member logout");
  for (const s of [d.before, d.closed]) {
    snap(s, opener);
    focused(s, s.fields.opener);
  }
  snap(d.open, { ...opener, close: "dialog button" }, true);
  focused(d.open, d.open.fields.close);
  const form = { field: "#title", submit: "#save", cancel: "#cancel" };
  snap(f.modal, form, true);
  focused(f.modal, f.modal.fields.field);
  snap(f.error, { ...form, alert: "[role=alert]" }, true);
  eq(f.error.errors, [f.error.fields.alert]);
  for (const s of [f.modal, f.error])
    assert(s.inputs.some((i) => i.selector === s.fields.field.selector));
  snap(f.closed, { opener: "#new" });
  focused(f.closed, f.closed.fields.opener);
  for (const [s, key] of [
    [f.member, "logout"],
    [f.logout, "login"],
  ]) {
    snap(s, { [key]: "#login", membership: "#state", announcement: "#status" });
    fixtureMembership(s, key);
  }
  keys(w.routes, routes);
  for (const path of routes) snap(w.routes[path], { heading: "h1" });
  keys(w.account, account);
  for (const key of account) {
    const s = w.account[key];
    snap(s, { panel: ".account .panel" });
    eq(s.errors.length, key.endsWith("-error") ? 1 : 0);
    const member = key.endsWith("-member"),
      code = /-(pending|error)$/.test(key),
      register = /^register(-back)?$/.test(key);
    eq(
      s.inputs.map((i) => i.autocomplete),
      member
        ? []
        : code
          ? ["one-time-code"]
          : register
            ? ["email", "nickname"]
            : ["email"],
    );
    if (member) {
      // account.ts member() replaces the panel with h2, text and logout.
      const panel = s.fields.panel.selector;
      eq(
        panel,
        body +
          "div:nth-child(2) > main:nth-child(2) > section:nth-child(1) > div:nth-child(3)",
      );
      const buttons = s.controls.filter(
        (c) => c.tag === "button" && c.selector.startsWith(panel + " > "),
      );
      eq(buttons.length, 1);
      eq(buttons[0].selector, panel + " > button:nth-child(2)");
      focused(s, buttons[0]);
    } else focused(s, s.inputs[key === "register" ? 1 : 0]);
  }
  eq(w.account.visitor.focus.rect.height, touch ? 44 : 36);
  eq(d.before.fields.opener.selector, d.closed.fields.opener.selector);
  eq(f.modal.fields.field.selector, f.error.fields.field.selector);
  eq(f.member.fields.logout.selector, f.logout.fields.login.selector);
  eq(f.member.fields.membership.selector, f.logout.fields.membership.selector);
  for (const mode of modes) {
    const failure = w.account[mode + "-error"];
    eq(
      failure.focus.autocomplete,
      w.account[mode + "-pending"].focus.autocomplete,
    );
    assert(
      failure.errors[0].rect.height > 0 && f.error.fields.alert.rect.height > 0,
    );
  }
  for (const path of hosts) {
    const h = r[path];
    keys(h, "body heading h m raw");
    snap(
      h.raw,
      { body: "body", main: "main", heading: "main h1" },
      false,
      true,
    );
    style(h.body, h.raw.fields.body);
    style(h.heading, h.raw.fields.heading);
    eq(h.h, h.raw.fields.heading.rect);
    eq(h.m, h.raw.fields.main.rect);
    eq(h.body.slice(0, 2), w.styles[0].slice(0, 2));
    eq(h.heading[1], w.styles[0][1]);
    eq(h.body[3], path === "examples/" ? "14px" : "16px");
    assert(
      parseFloat(h.heading[3]) > parseFloat(h.body[3]) &&
        h.h.height >= parseFloat(h.heading[3]) &&
        h.h.width > 0,
    );
    assert(
      h.m.x >= 0 &&
        h.m.x + h.m.width <= width + 0.5 &&
        h.h.x >= h.m.x &&
        h.h.x + h.h.width <= h.m.x + h.m.width + 0.5,
    );
  }
  const n = r.nested;
  keys(n, "path compact standard prose panel raw");
  eq(n.path, "components/preview/?slug=density&variant=Nested");
  snap(n.raw, nestedSelectors, false, true);
  for (const role of Object.keys(nestedSelectors))
    style(n[role], n.raw.fields[role]);
  eq(n.compact.slice(2), w.styles[2].slice(2));
  eq(n.standard, w.styles[3]);
  eq(n.prose.slice(2, 5), w.styles[4].slice(2, 5));
  eq(n.panel.slice(0, 2), w.styles[1].slice(0, 2));
  eq(count, 34);
  return count;
}

export function validate(dir, stage) {
  eq(realpathSync(dir), resolve(dir));
  eq(readdirSync(dir).sort(), names);
  if (stage) mkdirSync(stage);
  const files = {},
    records = new Map();
  let total = 0;
  for (const name of names) {
    const path = resolve(dir, name),
      stat = lstatSync(path);
    assert(
      stat.isFile() &&
        stat.nlink === 1 &&
        stat.size > 0 &&
        stat.size <= 32 * 1024 ** 2,
      "invalid file " + name,
    );
    total += stat.size;
    assert(total < 1024 ** 3);
    const bytes = readFileSync(path);
    eq(bytes.length, stat.size);
    const file = (files[name] = { size: stat.size, sha256: sha(bytes) });
    if (name.endsWith(".json")) {
      const data = JSON.parse(
        new TextDecoder("utf8", { fatal: true }).decode(bytes),
      );
      assert(
        Buffer.from(JSON.stringify(data)).equals(bytes),
        "noncanonical JSON",
      );
      records.set(name, data);
    } else {
      const condition = conditions.find((c) =>
        name.startsWith(c.prefix + "-"),
      ) ?? { width: 360, height: 800 };
      Object.assign(file, png(bytes, condition));
    }
    if (stage) writeFileSync(resolve(stage, name), bytes, { flag: "wx" });
  }
  const results = conditions.map((c) => ({
    ...c,
    snapshots: pair(
      records.get(c.prefix + ".json"),
      records.get(c.prefix + "-reference.json"),
      c,
    ),
  }));
  eq(records.size, 32);
  eq(
    results.reduce((sum, c) => sum + c.snapshots, 0),
    544,
  );
  return { inventory, files, conditions: results };
}

const pins = {
  foundationBase: "2966c3301ee5a463f6cea6f5090ad68626b8f030",
  base: "9e3b652a44b6616510624a994d25c3f4e16153eb",
  head: "0249553efc6fe83112e7e9e630e9127b8177254f",
  tree: "a9d3ca9ea850b9416d83995de7e32bfeb2b3a4c0",
  merge: "7ceec3e1b662b3b4f3ca841ea5312226cd79181f",
  reference: "32777a7549ee61333a80266d21dcbc0077e1e476",
  mise: "8136a942406dbe008a5766ee59b796b043ea309aa2836b21b6c0c31eb3fd1144",
};
const env = process.env;
function run(cwd, cmd, ...args) {
  return execFileSync(cmd, args, { cwd, encoding: "utf8" }).trim();
}
export function verifyAcceptedW(w, parents, mergeTree) {
  eq(w, {
    head: pins.head,
    tree: pins.tree,
    base: pins.base,
    mergeBase: pins.base,
    merge: pins.merge,
  });
  eq(parents, [pins.base, pins.head]);
  eq(mergeTree, pins.tree);
}
function sources() {
  const git = (dir, ...args) => run(dir, "git", ...args);
  const rev = (dir, ref = "HEAD") => git(dir, "rev-parse", ref);
  const f = {
    head: env.F_HEAD,
    base: env.BASE,
    merge: rev("foundation"),
    workflow: env.GITHUB_WORKFLOW_SHA,
    workflowRef: env.GITHUB_WORKFLOW_REF,
  };
  assert.match(f.head, /^[0-9a-f]{40}$/);
  assert.match(
    f.workflowRef,
    /^Takazudo\/zudo-mado\/\.github\/workflows\/verify\.yml@refs\/pull\/[1-9]\d*\/merge$/,
  );
  eq(f.base, pins.foundationBase);
  eq(f.merge, env.GITHUB_SHA);
  eq(f.workflow, f.merge);
  f.workflowDigest = sha(
    readFileSync("foundation/.github/workflows/verify.yml"),
  );
  f.tree = rev("foundation", "HEAD^{tree}");
  eq(rev("foundation", "HEAD^1"), f.base);
  eq(rev("foundation", "HEAD^2"), f.head);
  eq(rev("foundation", "HEAD^{tree}"), rev("foundation", f.head + "^{tree}"));
  eq(git("foundation", "diff", "--name-only", f.base, f.head).split("\n"), [
    ".github/workflows/verify.yml",
    "tests/contracts/check.mjs",
    "tests/contracts/w-visual-evidence.test.mjs",
    "tools/w-visual-evidence.mjs",
  ]);
  const w = {
    head: rev("candidate"),
    tree: rev("candidate", "HEAD^{tree}"),
    base: rev("candidate", pins.merge + "^1"),
    mergeBase: git("candidate", "merge-base", pins.base, pins.head),
    merge: rev("candidate", pins.merge),
  };
  verifyAcceptedW(
    w,
    git("candidate", "show", "-s", "--format=%P", pins.merge).split(" "),
    rev("candidate", pins.merge + "^{tree}"),
  );
  const reference = rev("reference");
  eq(reference, pins.reference);
  for (const d of ["candidate", "reference", "foundation"])
    git(d, "diff", "--exit-code", "HEAD");
  return { f, w, reference };
}
export function bindRun(f, run, api) {
  const { id, attempt, job, repo } = run;
  eq(repo, "Takazudo/zudo-mado");
  eq(job, "w-visual");
  for (const n of [id, attempt]) assert.match(n, /^[1-9]\d*$/);
  const pr = api("pulls/45");
  eq(pr.head.sha, pins.head);
  eq(pr.base.sha, pins.base);
  eq(pr.base.ref, "main");
  eq(pr.state, "closed");
  eq(pr.merged, true);
  eq(pr.merge_commit_sha, pins.merge);
  const owner = api("pulls/" + f.workflowRef.split("/").at(-2));
  eq(owner.state, "open");
  eq(owner.head.sha, f.head);
  eq(owner.base.sha, f.base);
  eq(owner.merge_commit_sha, f.merge);
  const jobs = api(
    "actions/runs/" + id + "/attempts/" + attempt + "/jobs?per_page=100",
  ).jobs.filter((j) => j.name === job);
  eq(jobs.length, 1);
  const [current] = jobs;
  assert(Number.isSafeInteger(current.id) && current.id > 0);
  eq(current.head_sha, f.head);
  eq(String(current.run_id), id);
  eq(String(current.run_attempt), attempt);
  return { ...run, jobId: current.id };
}
function provenance() {
  const source = sources();
  const {
    GITHUB_RUN_ID: id,
    GITHUB_RUN_ATTEMPT: attempt,
    GITHUB_JOB: job,
    GITHUB_REPOSITORY: repo,
  } = env;
  eq(repo, "Takazudo/zudo-mado");
  eq(job, "w-visual");
  // Public run metadata only. No token or actions:write permission.
  const api = (path) =>
    JSON.parse(
      run(
        ".",
        "curl",
        "-fsS",
        "--max-time",
        "30",
        "https://api.github.com/repos/" + repo + "/" + path,
      ),
    );
  const bound = bindRun(source.f, { repo, id, attempt, job }, api);
  const mise = env.RUNNER_TEMP + "/w-mise/bin/mise";
  const ref = (...args) => run("reference", mise, "exec", "--", ...args);
  const w = (...args) => run("candidate", ...args);
  const log = readFileSync(env.RUNNER_TEMP + "/w.log", "utf8");
  const browser = [
    ...new Set([...log.matchAll(/^W Chromium ([\d.]+)$/gm)].map((m) => m[1])),
  ];
  eq(browser, ["161.0.8219.4"]);
  const shell = JSON.parse(
    w(
      "node",
      "-p",
      `
  const fromTest = require('node:module').createRequire(require.resolve('@playwright/test'));
  const fromPW = require('node:module').createRequire(fromTest.resolve('playwright'));
  const root = require('node:path').dirname(fromPW.resolve('playwright-core/package.json'));
  JSON.stringify(require(root+'/browsers.json').browsers.find(b=>b.name==='chromium-headless-shell'))`,
    ),
  );
  const versions = {
    runner: [env.RUNNER_OS, env.RUNNER_ARCH, env.ImageOS, env.ImageVersion],
    mise: run("reference", mise, "--version"),
    miseSha256: sha(readFileSync(mise)),
    reference: { node: ref("node", "-v"), pnpm: ref("pnpm", "-v") },
    candidate: {
      node: w("node", "-v"),
      corepack: w("corepack", "--version"),
      pnpm: w("corepack", "pnpm", "-v"),
      playwright: w(
        "node",
        "-p",
        "require('@playwright/test/package.json').version",
      ),
      chromium: browser[0],
      revision: shell.revision,
    },
  };
  eq(versions.miseSha256, pins.mise);
  assert.match(versions.mise, /^2026\.12\.20\b/);
  eq(versions.reference, { node: "v26.15.0", pnpm: "12.29.0" });
  eq(versions.candidate, {
    node: "v26.15.0",
    corepack: "0.37.0",
    pnpm: "11.29.1",
    playwright: "1.66.1",
    chromium: "161.0.8219.4",
    revision: "1260",
  });
  eq(shell.browserVersion, browser[0]);
  assert(versions.runner.every(Boolean));
  eq(versions.runner.slice(0, 2), ["Linux", "X64"]);
  return {
    source,
    versions,
    run: bound,
  };
}
if (import.meta.main) {
  if (process.argv[2] === "preflight") sources();
  else {
    eq(process.argv[2], "seal");
    const info = provenance(),
      stage = env.RUNNER_TEMP + "/w-success";
    const result = validate("candidate/test-results/site-rc", stage);
    writeFileSync(
      stage + "/manifest.json",
      JSON.stringify({ ...info, ...result }, null, 2) + "\n",
      { flag: "wx" },
    );
    console.log("Validated", names.length, "files", inventory);
  }
}
