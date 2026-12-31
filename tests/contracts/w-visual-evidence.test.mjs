import test from "node:test";
import assert from "node:assert/strict";
import { crc32, deflateSync } from "node:zlib";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  unlinkSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  conditions,
  names,
  pair,
  png,
  validate,
  mapping,
  bindRun,
  verifyAcceptedW,
} from "../../tools/w-visual-evidence.mjs";

function chunk(type, data) {
  const b = Buffer.alloc(data.length + 12);
  b.writeUInt32BE(data.length);
  b.write(type, 4);
  data.copy(b, 8);
  b.writeUInt32BE(crc32(b.subarray(4, -4)), b.length - 4);
  return b;
}
function image(width, height, filter = 0) {
  const header = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 2, 0, 0, 0]);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  const pixels = Buffer.alloc((width * 3 + 1) * height);
  pixels[0] = filter;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const fields =
  "backgroundColor color fontFamily fontSize lineHeight borderRadius minHeight".split(
    " ",
  );
const row = (font = "14px") => [
  "rgb(255, 255, 255)",
  "rgb(0, 0, 0)",
  "sans-serif",
  font,
  "24px",
  "4px",
  "36px",
];
function synthetic({ width, height, input, theme }) {
  const touch = input === "touch",
    rect = { x: 0, y: 0, width: 88, height: 44 };
  function el(tag = "button", autocomplete = null) {
    return {
      tag,
      selector:
        tag + ":nth-child(" + (autocomplete === "nickname" ? 2 : 1) + ")",
      type: null,
      autocomplete,
      rect: { ...rect, height: tag === "input" && !touch ? 36 : 44 },
      scrollWidth: 88,
      clientWidth: 88,
      scrollHeight: 44,
      clientHeight: 44,
      background: row()[0],
      color: row()[1],
      border: row()[1],
      fontFamily: row()[2],
      fontSize: "14px",
      lineHeight: "24px",
      minHeight: "36px",
      outline: { color: row()[1], style: "solid", width: "2px", offset: "2px" },
      focusVisible: true,
      theme: null,
      density: null,
      colorScheme: theme,
      control: "",
      row: "",
      referenceControl: "",
      referenceRow: "",
    };
  }
  function snap(
    selectors,
    focus = el(),
    modal = false,
    inputs = [],
    errors = [],
  ) {
    return {
      environment: {
        viewport: { width, height },
        dpr: 1,
        locale: "ja",
        lang: "ja",
        scrollX: 0,
        scrollY: 0,
        pointer: touch ? "coarse" : "fine",
        reducedMotion: touch,
        colorScheme: theme,
      },
      overflow: { scrollWidth: width, clientWidth: width, horizontal: false },
      focus,
      controls: [el(), ...inputs],
      inputs,
      errors,
      dialog: modal ? el("dialog") : null,
      selectors,
      fields: Object.fromEntries(Object.keys(selectors).map((k) => [k, el()])),
    };
  }
  const homeSelectors = [
      "html",
      "figure",
      "figcaption button",
      ".primary",
      ".notes",
    ],
    fixtureSelectors = ["html", "article", "#clear", "#new", ".notes"];
  function home([paper, panel, compact, standard, prose], stage) {
    return snap({
      paper,
      panel,
      compact,
      standard,
      prose,
      stage,
      heading: "h1",
    });
  }
  const form = { field: "#title", submit: "#save", cancel: "#cancel" },
    field = el("input"),
    alert = el("div");
  const modal = snap(form, field, true, [field]),
    error = snap(
      { ...form, alert: "[role=alert]" },
      field,
      true,
      [field],
      [alert],
    );
  modal.fields.field = error.fields.field = field;
  error.fields.alert = alert;
  const opener = { opener: ".deck > .row:last-child > .row > button" };
  const w = {
    schema: "mado-w-site-v1",
    styleFields: fields,
    mapping: mapping.site,
    styles: homeSelectors.map(() => row()),
    fixtureStyles: fixtureSelectors.map(() => row()),
    homeSelectors,
    fixtureSelectors,
    box: rect,
    cta: rect,
    home: home(homeSelectors, "canvas"),
    fixtureHome: home(fixtureSelectors, "article canvas"),
    fixtureStates: {
      modal,
      error,
      closed: snap({ opener: "#new" }),
      member: snap({
        logout: "#login",
        membership: "#state",
        announcement: "#status",
      }),
      logout: snap({
        login: "#login",
        membership: "#state",
        announcement: "#status",
      }),
    },
    dialog: {
      before: snap(opener),
      open: snap({ ...opener, close: "dialog button" }, el(), true),
      closed: snap(opener),
    },
    routes: {},
    account: {},
  };
  // Measured paths from the pinned fixture and the W account panel.
  const body = "html:nth-child(1) > body:nth-child(2) > ";
  const header =
    body +
    "header:nth-child(1) > div:nth-child(1) > div:nth-child(2) > button:nth-child(2)";
  const main = body + "main:nth-child(2) > ";
  const login = { ...el(), selector: header };
  for (const key of ["member", "logout"]) {
    const state = w.fixtureStates[key];
    state.controls = [login];
    state.fields[key === "member" ? "logout" : "login"] = login;
    state.fields.membership = {
      ...el("span"),
      selector:
        main +
        "div:nth-child(3) > article:nth-child(2) > div:nth-child(2) > span:nth-child(2)",
    };
    state.fields.announcement = {
      ...el("p"),
      selector: main + "p:nth-child(6)",
    };
  }
  for (const path of [
    "/account",
    "/publish",
    "/device",
    "/studio",
    "/programs",
    "/programs/user/example/monitor?v=1.0.0",
  ])
    w.routes[path] = snap({ heading: "h1" });
  const email = el("input", "email"),
    nickname = el("input", "nickname"),
    code = el("input", "one-time-code");
  function account(focus, inputs, errors = []) {
    const s = snap({ panel: ".account .panel" }, focus, false, inputs, errors);
    const panel =
      body +
      "div:nth-child(2) > main:nth-child(2) > section:nth-child(1) > div:nth-child(3)";
    s.fields.panel = { ...el("div"), selector: panel };
    if (!inputs.length) {
      s.focus = {
        ...el(),
        type: "button",
        selector: panel + " > button:nth-child(2)",
      };
      s.controls = [login, s.focus];
    }
    return s;
  }
  w.account.visitor = account(email, [email]);
  for (const mode of ["register", "login"]) {
    const inputs = mode === "login" ? [email] : [email, nickname];
    w.account[mode] = account(inputs.at(-1), inputs);
    w.account[mode + "-back"] = account(email, inputs);
    w.account[mode + "-pending"] = account(code, [code]);
    w.account[mode + "-error"] = account(code, [code], [alert]);
    w.account[mode + "-member"] = account(el(), []);
    w.account[mode + "-logout"] = account(email, [email]);
  }
  const r = {
    schema: "mado-w-reference-v1",
    styleFields: fields,
    mapping: mapping.reference,
    nested: {
      path: "components/preview/?slug=density&variant=Nested",
      compact: row(),
      standard: row(),
      panel: row(),
      prose: row(),
      raw: snap({
        compact: ".zui-action",
        standard: "[data-density=standard] .zui-action",
        prose: ".zui-prose",
        panel: ".zui-sample",
      }),
    },
  };
  for (const p of [
    "tokens/",
    "components/",
    "examples/",
    "components/density/",
  ]) {
    const raw = snap({ body: "body", main: "main", heading: "main h1" });
    raw.fields.heading.fontSize = "26px";
    raw.fields.body.fontSize = p === "examples/" ? "14px" : "16px";
    r[p] = {
      raw,
      h: rect,
      m: rect,
      heading: row("26px"),
      body: row(raw.fields.body.fontSize),
    };
  }
  // Break all aliases, just as the real JSON round trip does.
  return JSON.parse(JSON.stringify([w, r]));
}
test("visual evidence verifies 531 physical files, 544 measurements and staged hashes", (t) => {
  const root = mkdtempSync(join(tmpdir(), "w-visual-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = mkdtempSync(join(root, "in-")),
    out = join(root, "out");
  const hash = (b) => createHash("sha256").update(b).digest("hex");
  assert.equal(
    hash(names.join("\n") + "\n"),
    "b88a579894b607537787a29c6707c605f35d46b4cbb4a8aae62eca0d3e15040f",
  );
  assert.equal(names.length, 531);
  const images = new Map();
  for (const c of conditions) {
    const [w, r] = synthetic(c);
    writeFileSync(join(dir, c.prefix + ".json"), JSON.stringify(w));
    writeFileSync(join(dir, c.prefix + "-reference.json"), JSON.stringify(r));
    if (!images.has(c.width))
      images.set(c.width, image(c.width, c.height + 10));
  }
  for (const n of names.filter((x) => x.endsWith(".png")))
    writeFileSync(join(dir, n), images.get(parseInt(n) || 360));
  const result = validate(dir, out);
  assert.equal(
    result.conditions.reduce((n, c) => n + c.snapshots, 0),
    544,
  );
  for (const file of names)
    assert.equal(
      hash(readFileSync(join(out, file))),
      result.files[file].sha256,
    );
  const extra = join(dir, "profile");
  writeFileSync(extra, "");
  assert.throws(() => validate(dir));
  unlinkSync(extra);
  const path = join(dir, names[0]);
  unlinkSync(path);
  assert.throws(() => validate(dir));
  symlinkSync(join(out, names[0]), path);
  assert.throws(() => validate(dir), /invalid file/);
  unlinkSync(path);
  writeFileSync(path, "fake");
  assert.throws(() => validate(dir));
});
test("PNG rejects corrupted CRC, invalid filters, bad geometry and trailing bytes", () => {
  const c = conditions[0],
    b = image(360, 800, 4);
  assert.equal(png(b, c).height, 800);
  for (const bytes of [
    image(360, 800, 5),
    image(360, 799),
    image(359, 800),
    b.subarray(0, -1),
    Buffer.concat([b, b]),
  ])
    assert.throws(() => png(bytes, c));
  b[34] ^= 1;
  assert.throws(() => png(b, c));
});
test("visual pairs reject swapped environments, leaked fields, bad mappings and lost focus", () => {
  const c = conditions.at(-1);
  for (const change of [
    (w) => w.home.environment.viewport.width--,
    (w) => (w.account.login.environment.pointer = "fine"),
    (w) => (w.account.login.focus.value = "private"),
    (w) => (w.account["register-error"].errors = []),
    (w) => (w.account["login-member"].focus.tag = "input"),
    (w) => (w.fixtureStates.error.inputs = []),
    (w) => (w.fixtureStates.modal.dialog = null),
    (w) => w.dialog.closed.focus.rect.x++,
    (w) => (w.dialog.before.focus.rect.x = NaN),
    (w) => (w.fixtureHome.fields.prose.color = "red"),
    (w) => (w.mapping.home = "unknown"),
    (w) => delete w.routes["/device"],
    (_, r) => (r.nested.standard[5] = "9px"),
    (_, r) => (r["tokens/"].raw.fields.heading.fontSize = "1px"),
    (_, r) => (r.nested.raw.environment.dpr = 2),
  ]) {
    const [w, r] = synthetic(c);
    change(w, r);
    assert.throws(() => pair(w, r, c), String(change));
  }
});

const acceptedW = {
  head: "0249553efc6fe83112e7e9e630e9127b8177254f",
  tree: "a9d3ca9ea850b9416d83995de7e32bfeb2b3a4c0",
  base: "9e3b652a44b6616510624a994d25c3f4e16153eb",
  mergeBase: "9e3b652a44b6616510624a994d25c3f4e16153eb",
  merge: "7ceec3e1b662b3b4f3ca841ea5312226cd79181f",
};

test("accepted W requires both ordered parents and the exact reviewed trees", () => {
  const { head, tree, base } = acceptedW;
  const parents = [base, head];
  verifyAcceptedW(acceptedW, parents, tree);
  for (const key of Object.keys(acceptedW)) {
    const wrong = { ...acceptedW, [key]: "0".repeat(40) };
    assert.throws(() => verifyAcceptedW(wrong, parents, tree));
  }
  for (const wrong of [[head, base], [base], [base, head, tree], [base, tree], [tree, head]]) {
    assert.throws(() => verifyAcceptedW(acceptedW, wrong, tree));
  }
  assert.throws(() => verifyAcceptedW(acceptedW, parents, head));
});

test("bind merged W, live F and exact job attempt before sealing", () => {
  const base = "2966c3301ee5a463f6cea6f5090ad68626b8f030";
  const f = {
    head: "a".repeat(40),
    base,
    merge: "b".repeat(40),
    workflowRef:
      "Takazudo/zudo-mado/.github/workflows/verify.yml@refs/pull/999/merge",
  };
  const run = {
    repo: "Takazudo/zudo-mado",
    id: "13",
    attempt: "2",
    job: "w-visual",
  };
  const data = {
    "pulls/45": {
      state: "closed",
      merged: true,
      base: { ref: "main", sha: acceptedW.base },
      head: { sha: acceptedW.head },
      merge_commit_sha: acceptedW.merge,
    },
    "pulls/999": {
      state: "open",
      base: { sha: base },
      head: { sha: f.head },
      merge_commit_sha: f.merge,
    },
    "actions/runs/13/attempts/2/jobs?per_page=100": {
      jobs: [
        { id: 17, run_id: 13, run_attempt: 2, head_sha: f.head, name: run.job },
      ],
    },
  };
  assert.deepEqual(
    bindRun(f, run, (k) => data[k]),
    { ...run, jobId: 17 },
  );
  for (const mutate of [
    (d) => (d["pulls/45"].state = "open"),
    (d) => (d["pulls/45"].merged = false),
    (d) => (d["pulls/45"].base.ref = "other"),
    (d) => (d["pulls/45"].merge_commit_sha = f.merge),
    (d) => (d["pulls/999"].base.sha = acceptedW.base),
    (d) => (d["pulls/999"].base.sha = acceptedW.merge),
    (d) => (d["pulls/45"].head.sha = f.head),
    (d) => (d["pulls/45"].base.sha = f.head),
    (d) => (d["pulls/999"].merge_commit_sha = f.head),
    (_, jobs) => (jobs[0].head_sha = f.merge),
    (_, jobs) => (jobs[0].run_attempt = 1),
    (_, jobs) => jobs.push(jobs[0]),
  ]) {
    const d = structuredClone(data);
    mutate(d, d["actions/runs/13/attempts/2/jobs?per_page=100"].jobs);
    assert.throws(() => bindRun(f, run, (k) => d[k]));
  }
});

for (const [name, change] of Object.entries({
  "detached logout measurement": (w) =>
    (w.account["login-member"].focus.rect.x = 90000),
  "header focus instead of logout": (w) => {
    const s = w.account["register-member"];
    s.focus = s.controls[0];
  },
  "missing F member controls": (w) => (w.fixtureStates.member.controls = []),
  "missing F logout controls": (w) => (w.fixtureStates.logout.controls = []),
  "nonexistent notification button": (w) => {
    const a = w.fixtureStates.member.fields.announcement;
    a.selector = "button:nth-child(99)";
    a.tag = "button";
    a.rect.height = 0;
  },
  "empty announcement": (w) =>
    (w.fixtureStates.logout.fields.announcement.rect.height = 0),
  "missing state geometry": (w) =>
    (w.fixtureStates.member.fields.membership.rect.width = 0),
  "incorrect membership path in both states": (w) => {
    for (const k of ["member", "logout"])
      w.fixtureStates[k].fields.membership.selector = "span:nth-child(1)";
  },
  "mismatched F login control": (w) =>
    w.fixtureStates.logout.fields.login.rect.x++,
  "ambiguous panel action": (w) => {
    const s = w.account["login-member"];
    s.controls.push(s.focus);
  },
  "wrong W language": (w) => (w.home.environment.lang = "en"),
  "wrong F language": (w) => (w.fixtureStates.member.environment.lang = "en"),
  "wrong reference language": (_, r) =>
    (r["tokens/"].raw.environment.lang = "en"),
  "wrong Nested language": (_, r) => (r.nested.raw.environment.lang = "en"),
}))
  test("reject " + name + " across 16 conditions", () => {
    const accepted = [];
    for (const c of conditions) {
      const [w, r] = synthetic(c);
      assert.equal(pair(w, r, c), 34);
      change(w, r);
      try {
        pair(w, r, c);
        accepted.push(c.prefix);
      } catch (e) {
        assert.equal(e.code, "ERR_ASSERTION");
      }
    }
    assert.deepEqual(accepted, []);
  });
