#!/usr/bin/env bats
# The bercail-shep mod (the Shep and space views) and bercail-spaces' click, against
# stubbed herdr and gpui modules and the shipped layout.

setup() {
  load test_helper
  isolate
  need node
  # Each stub reads the state the test sets on globalThis.herdr.
  cat >"$BATS_TEST_TMPDIR/herdr.mjs" <<'EOF'
const h = () => globalThis.herdr;
const find = (n, id) => n?.id === id ? n : (n?.children ?? []).map((c) => find(c, id)).find(Boolean);
export const layout = () => structuredClone(h().layout);
export const run = (name, args) => {
  h().calls.push([name, args]);
  if (name === "layout.set") h().layout = structuredClone(args.layout);
  if (name === "layout.show" || name === "layout.hide") find(h().layout, args.id).hidden = name === "layout.hide";
  if (name === "layout.select") find(h().layout, args.stack).active = args.child;
};
export const spaces = () => h().spaces ?? [];
export const focused = () => h().focused;
export const terminals = () => h().terminals;
export const panes = () => h().panes ?? [];
export const agents = () => [];
export const machines = () => [];
export const notify = (n) => (h().notes ??= []).push(n);
export const theme = () => new Proxy({}, { get: (_t, k) => String(k) });
export const props = () => h().props ?? {};
export const settings = () => h().settings ?? {};
export const shared = () => null;
export const setShared = () => {};
export const openOverlay = (spec) => (h().calls.push(["openOverlay", spec]), "o1");
export const closeOverlay = (id) => h().calls.push(["closeOverlay", id]);
// A call's argv; .on: the machine it ran on (null: here).
export const exec = async (cmd, args, opts) => { h().execs.push(Object.assign([cmd, ...args], { on: opts?.on ?? null })); return h().exec(cmd, args); };
export const hc = async () => ({ code: 0, stdout: "", stderr: "" });
export const watchFolder = (path) => {
  (h().watched ??= []).push(path);
  return Object.assign(new Promise(() => {}), { cancel() {} });
};
export const window = () => ({ platform: "linux", active: true });
export const home = () => "/home/me";
// The files a test puts in h().files, by path; else absent.
export const readTextFile = async (path) => h().files?.[path] ?? null;
export const nextCommand = () => (h().nextCommand ?? (() => new Promise(() => {})))();
EOF
  cat >"$BATS_TEST_TMPDIR/gpui.mjs" <<'EOF'
// An element records its id and click handler; every other method chains.
export const els = [];
const el = () => {
  const e = {};
  els.push(e);
  const p = new Proxy(e, {
    get: (t, k) => k in t ? t[k] : (...a) => {
      if (k === "id") t.id = a[0];
      if (k === "on_click") t.click = a[0];
      if (k === "on_key_down") t.key = a[0];
      if (k === "border_color") t.border = a[0];
      if (k === "tooltip") t.tooltip = a[0];
      if (k === "child" && typeof a[0] === "string") (t.text ??= []).push(a[0]);
      if (k === "on_mouse_down" || k === "on_mouse_up") t[`${k}:${a[0]}`] = a[1];
      if (k === "on_window_mouse_move") t.windowMove = a[0];
      if (k === "on_mouse_down_out") t.downOut = a[0];
      if (k === "on_key_up") t.keyUp = a[0];
      if (k === "on_window_mouse_up") t.windowUp = a[1];
      if (k === "on_size_change") t.resized = a[0];
      if (k === "when" && a[0]) a[1](p);
      return p;
    },
  });
  return p;
};
export class View {}
// A list as Herdr lays it out (globalThis.herdr.list): where it is scrolled (y), its height
// (view), its items' heights in order (laid) and their top margins (mt, 0 unless given).
// scroll_to_item scrolls the least that shows the item, and one taller than the list to its
// top, as Herdr does; the items it was asked for go to globalThis.herdr.scrolls.
const L = () => (globalThis.herdr.list ??= { y: 0, view: 1000, heights: {}, laid: [] });
export const ScrollHandle = { new: () => ({
  offset: () => ({ x: 0, y: L().y }),
  viewport_size: () => ({ width: 300, height: L().view }),
  scroll_to_item: (i) => {
    (globalThis.herdr.scrolls ??= []).push(i);
    const { laid, view, mt = [] } = L();
    const top = laid.slice(0, i).reduce((sum, x, j) => sum + (mt[j] ?? 0) + x + 8, mt[i] ?? 0);
    if (top < L().y || laid[i] > view) L().y = top;
    else if (top + laid[i] > L().y + view) L().y = top + laid[i] - view;
  },
}) };
// A text field's state: its value, its handlers by event, and whether it was focused.
export const InputState = { new: (o = {}) => {
  const s = { text: o.value ?? "", placeholder: o.placeholder, handlers: {}, focused: false, released: false };
  Object.assign(s, { value: () => s.text, set_value: (v) => (s.text = v), focus: () => (s.focused = true),
    release: () => (s.released = true), on: (ev, f) => ((s.handlers[ev] = f), true) });
  return s;
} };
export const Input = { new: (state) => { const p = el(); els.at(-1).input = state; return p; } };
export const div = el, image = el, svg = el, h_flex = el, v_flex = el;
EOF
  local mod
  for mod in bercail-shep bercail-spaces; do
    sed -e 's|from "herdr"|from "./herdr.mjs"|' -e 's|from "gpui-kit"|from "./gpui.mjs"|' \
      -e 's|from "gpui-base"|from "./gpui.mjs"|' "$ROOT/bercail/mods/$mod/main.js" >"$BATS_TEST_TMPDIR/$mod.mjs"
  done
  cp "$ROOT/bercail/layouts/bercail.json" "$BATS_TEST_TMPDIR/layout.json"
  cp "$ROOT/bercail/keys.json" "$BATS_TEST_TMPDIR/keys.json"
  cat >"$BATS_TEST_TMPDIR/prelude.mjs" <<'EOF'
import { readFileSync } from "node:fs";
import Shep, { find, viewOf, stackPlan, focusPlan, withView, loadDecisions, cardWords, answerable, takes, routineWords } from "./bercail-shep.mjs";
import Spaces from "./bercail-spaces.mjs";
import { els } from "./gpui.mjs";

const shipped = JSON.parse(readFileSync(new URL("./layout.json", import.meta.url)));
const keys = JSON.parse(readFileSync(new URL("./keys.json", import.meta.url)))["layout:bercail"];
const fail = (msg) => { console.error(`FAIL: ${msg}`); process.exit(1); };
const calls = (name) => globalThis.herdr.calls.filter(([n]) => n === name);
const tick = () => new Promise((r) => setImmediate(r));
const SHEP = (address, state = "live") => ({ address, state, labels: { "bercail.role": "shep" } });
const DESK = (address, space) => ({ address, state: "live", labels: { "bercail.role": "agent", "bercail.space": space } });
const SPACES = [{ id: "s1", tabs: [{ id: "tab1", active: true }] }, { id: "s2", tabs: [{ id: "tab2", active: true }] }];
const PANES = [{ pane: "p1", tab: "tab1", terminal: "t1" }, { pane: "p2", tab: "tab2", terminal: "t2" }];
globalThis.localStorage = { getItem: () => null, setItem: () => {} };

// hc exec finds bercail; hc run starts.
const okExec = () => ({ code: 0, stdout: "", stderr: "" });
function setup(state = {}) {
  globalThis.herdr = {
    layout: structuredClone(shipped), calls: [], execs: [], spaces: SPACES, panes: PANES,
    focused: { space: "s1", pane: "p1", terminal: "t1" }, terminals: [],
    exec: okExec, ...state,
  };
}
const cx = {
  spawn: (f) => f(cx), notify: () => {}, stop_propagation: () => {},
  timer: { every: (_ms, f) => (globalThis.herdr.timers ??= []).push(f) },
  focus_handle: () => ({ focus: () => (globalThis.herdr.panelFocused = true), is_focused: () => Boolean(globalThis.herdr.panelFocused) }),
};
function nav() {
  const v = new Shep();
  v.init({}, cx);
  return v;
}
const runs = () => globalThis.herdr.execs.filter((e) => e[1] === "run");
let v;
const shep = SHEP("t9");
const f = (o) => ({ space: "s1", pane: null, terminal: null, ...o });
const eq = (a, b, label) => { if (JSON.stringify(a) !== JSON.stringify(b)) fail(`${label}: ${JSON.stringify(a)}`); };
// Shep's ledger as `bercail shep question panel` prints it: one card fresh, one stale, one unknown.
const card = (token, extra = {}) => ({
  token, kind: "review", prompt: "LGTM to land it?", options: ["LGTM", "Not yet"],
  brief: "The guard now blocks empty secrets.", recommendation: { choice: "LGTM", why: "tests pass" }, discussed: false,
  createdAt: "2026-11-14T20:58:00.000Z", status: "fresh", reasons: [],
  target: { repo: "/w/bercail/.git", topic: `topic-${token}`, worktree: "/w/bercail.guard", space: "sp1" },
  change: { lines: 347, stakes: "low" }, ...extra,
});
const PANEL_VIEW = { state: "/state/shep", at: "2026-11-14T21:00:00.000Z", cards: [
  card("Q1@1"),
  card("Q2@3", { status: "stale", reasons: ["stagedTree changed", "base changed"], change: { lines: 347, stakes: "high" },
    warnings: ["desk t9 is gone or not live at its recorded address"] }),
  card("Q3@1", { kind: "planning", prompt: "Which job first?", options: [], change: null,
    target: { repo: "/w/app/.git", topic: "plan", worktree: "/w/app", space: null },
    status: "unavailable", reasons: ["policy unavailable; not checked"] }),
] };
// bash -lc SCRIPT bercail-shep ARGS: the panel answers with the view; anything else succeeds.
const panelExec = (view, answer = { accepted: true }) => (cmd, args) =>
  cmd === "bash" && /question panel/.test(args[1]) ? { code: 0, stdout: JSON.stringify(view), stderr: "" }
  : cmd === "bash" && /question answer/.test(args[1]) ? { code: 0, stdout: JSON.stringify(answer), stderr: "" }
  : cmd === "hc" && args[0] === "run" ? { code: 0, stdout: '{"address":"t30","state":"live"}', stderr: "" }
  : okExec();
// Routines as `bercail routine list --json` prints them: one that emitted, one paused after
// its failures, one running, and a bad entry.
const ROUTINE = (name, extra = {}) => ({
  name, run: null, command: ["~/bin/q"], at: null, every: "4h", schedule: "every 4h", errors: [], state_error: null,
  paused: false, failures: 0, running: false, next_due: "2026-11-24T12:30:00Z", last: null, found: null, ...extra,
});
const RUN = (outcome, extra = {}) => ({ id: "20261124T073000Z-41", due: "2026-11-24T07:30:00Z", start: "2026-11-24T07:30:00Z",
  end: "2026-11-24T07:30:04Z", outcome, reason: null, counts: null, event: null, error: null, ...extra });
const ROUTINES_VIEW = { at: "2026-11-24T08:00:00Z", loop: { running: true, last_tick: "2026-11-24T07:59:00Z" }, routines: [
  ROUTINE("cleanup", { run: "cleanup", command: null, at: "07:30", every: null, schedule: "at 07:30",
    last: RUN("emitted", { counts: { found: 5, new: 2, changed: 1 } }),
    found: { run: "20261124T073000Z-41", end: "2026-11-24T07:30:04Z", counts: { found: 5, new: 2, changed: 1 }, findings: [
      { key: "a", title: "x's job is closed", status: "new" }, { key: "b", title: "y's desk is done", status: "changed" },
      { key: "c", title: "z", status: "same" }, { key: "d", title: "w's card is old", status: "new" },
      { key: "e", title: "v", status: "same" },
    ] } }),
  ROUTINE("my-check", { paused: true, failures: 3, last: RUN("failed", { error: "exit 2: no such repo" }) }),
  ROUTINE("issues", { running: true, paused: true, last: RUN("skipped", { reason: "quiet", counts: { found: 4, new: 0, changed: 0 } }) }),
  ROUTINE("broken", { schedule: null, errors: ["no run or command"], next_due: null, paused: null, failures: null }),
  ROUTINE("_odd", { schedule: null, errors: ["a name is letters, digits, - and _, at most 64 of them"], next_due: null, paused: null, failures: null }),
] };
// bash -lc SCRIPT bercail-shep ARGS: the routines' list, an ask (ok unless told to fail), else success.
const routinesExec = (view, ask = { code: 0, stdout: "cleanup: your request is in Shep's inbox\n", stderr: "" }) => (cmd, args) =>
  cmd === "bash" && /routine list --json/.test(args[1]) ? { code: 0, stdout: JSON.stringify(view), stderr: "" }
  : cmd === "bash" && /routine ask/.test(args[1]) ? ask
  : okExec();
const asks = () => globalThis.herdr.execs.filter((e) => /routine ask/.test(e[2] ?? ""));
const L = () => (globalThis.herdr.list ??= { y: 0, view: 1000, heights: {}, laid: [] });
// The window: tall enough for the panel unless a test says otherwise.
let windowWidth = 1280;
let windowHeight = 10000;
let windowActive = true;
globalThis.window = { is_window_active: () => windowActive, viewport_size: () => ({ width: windowWidth, height: windowHeight }) };
// A frame: the panel renders, then Herdr lays out its cards (100 px each unless the test
// gives a card's height in globalThis.herdr.list.heights, each title and prompt 40 px) and
// tells each its size, in window px: zoomed by the person's settings.
const draw = (d) => {
  els.length = 0;
  d.render(cx);
  const z = globalThis.herdr.settings?.zoom ?? 1;
  const cards = els.filter((e) => /^decision-Q\d+@\d+$/.test(e.id ?? ""));
  L().laid = cards.map((e) => L().heights[e.id.slice(9)] ?? 100);
  cards.forEach((e, i) => e.resized?.({ width: 300, height: z * L().laid[i] }, cx));
  for (const e of els.filter((x) => /^decision-head-/.test(x.id ?? ""))) e.resized?.({ width: 280, height: z * 40 }, cx);
  els.find((e) => e.id === "decisions-root")?.resized?.({ width: z * 300, height: z * (L().view + 40) }, cx);
};
// Time stands still but for 50 ms per key event, as it passes for a person.
const start = Date.now();
let later = 0;
Date.now = () => start + later;
const root = () => els.find((e) => e.id === "decisions-root");
const down = (d, k, held = false) => {
  later += 50;
  draw(d);
  root().key({ key: k, keystroke: k, is_held: held }, cx);
};
const up = (d, k) => {
  later += 50;
  root().keyUp?.({ key: k, keystroke: k }, cx);
};
// The person's first key in the panel, which only settles it (a press may be a repeat of a
// key held elsewhere until the panel has seen one pressed and released).
const settle = (d) => press(d, "shift");
// A click in the panel, anywhere: it takes the keyboard. clickOn: a click on one element (its
// press reaches the panel after it, its click comes on the release). leave(): the keyboard
// goes elsewhere.
const clickIn = () => {
  root()["on_mouse_down:left"]?.({}, cx);
  root().windowUp?.({}, cx);
};
const clickOn = (id) => {
  const e = els.find((x) => x.id === id);
  e["on_mouse_down:left"]?.({}, cx);
  root()["on_mouse_down:left"]?.({}, cx);
  e.click?.(null, cx);
  root().windowUp?.({}, cx);
};
const leave = () => (globalThis.herdr.panelFocused = false);
// The panel's keyboard: keys pressed and released while it holds focus, and the frame after.
const press = (d, ...keys) => {
  for (const k of keys) {
    down(d, k);
    up(d, k);
  }
  draw(d);
};
// What clicks on the cards: their choices and buttons, not a card itself (a click on it chooses it).
const clicks = () => els.filter((e) => e.click && !/^decision-Q\d+@\d+$/.test(e.id)).map((e) => e.id);
const answers = () => globalThis.herdr.execs.filter((e) => /question answer/.test(e[2] ?? "")).map((e) => JSON.parse(e[4]));
const texts = () => els.flatMap((e) => e.text ?? []);
const copy = (role) => {
  globalThis.herdr.props = { role };
  const c = new Shep();
  c.init({}, cx);
  return c;
};
// Later copies: the first nav() of the app session already launched. A case that
// is that first copy deletes this.
globalThis.bercailShep = { launched: true };
EOF
}

# One case: the shared prelude, then the case on stdin.
mod_case() {
  cat "$BATS_TEST_TMPDIR/prelude.mjs" - >"$BATS_TEST_TMPDIR/test.mjs"
  node "$BATS_TEST_TMPDIR/test.mjs"
}

@test "the shipped layout opens on the Shep view, navigator on the right" {
  mod_case <<'EOF'
// The shipped layout opens on the Shep view: Shep's column shown, the work column hidden,
// the navigator (with its Shep row and bercail's spaces list) beside them.
setup();
if (viewOf(shipped) !== "shep") fail(`the shipped layout opens on ${viewOf(shipped)}`);
if (find(shipped, "shep-nav")?.content?.props?.role !== "nav") fail("no Shep row in the sidebar");
if (find(shipped, "spaces")?.content?.mod !== "bercail-spaces") fail("the sidebar must use bercail-spaces");
if (shipped.children.map((c) => c.id).join() !== "shep,sidebar,work") fail(`root order: ${shipped.children.map((c) => c.id)}`);
EOF
}

@test "launch shows the Shep view and starts Shep once, after the core lists terminals" {
  mod_case <<'EOF'
// Launch: once per app session the space view gives way to the Shep view, and Shep
// starts once the core lists terminals. A second copy (a mod reload) does neither.
delete globalThis.bercailShep;
setup({ terminals: [] });
globalThis.herdr.layout = withView(structuredClone(shipped), "space");
v = nav();
if (calls("layout.show").length) fail("the view changed before layout() was known");
v.sync();
if (viewOf(globalThis.herdr.layout) !== "shep") fail("launch must show the Shep view");
await tick();
if (runs().length) fail("Shep started before the core listed its terminals");
globalThis.herdr.terminals = [{ address: "t1", state: "live", labels: {} }];
v.sync();
await tick();
if (runs().length !== 1) fail(`expected one hc run, got ${JSON.stringify(globalThis.herdr.execs)}`);
const argv = runs()[0];
for (const a of ["--bg", "--no-parent", "--rm", "--name", "bercail-shep", "--label", "bercail.role=shep"]) {
  if (!argv.includes(a)) fail(`hc run lacks ${a}: ${argv}`);
}
if (/--token|--password|--url/.test(argv.join(" "))) fail(`Shep passes credentials: ${argv}`);
const script = argv[argv.indexOf("-lc") + 1];
if (!/exec bercail shep run$/.test(script) || argv.at(-1) !== script) fail(`Shep does not run bercail shep run: ${argv}`);
globalThis.herdr.layout = withView(globalThis.herdr.layout, "space");
globalThis.herdr.execs = [];
v = nav();
v.sync();
v.sync();
await tick();
if (viewOf(globalThis.herdr.layout) !== "space" || runs().length) fail("a second copy must not switch the view or start Shep");
EOF
}

@test "one Shep: a live one is reused, a racing start is quiet, no bercail starts nothing" {
  mod_case <<'EOF'
// A live Shep is found by its label: no second start. A start that races one the list
// doesn't show yet (hc: name_taken) is no error. Missing bercail starts nothing.
for (const [label, state, wantRun, wantNote] of [
  ["live", { terminals: [SHEP("t9")] }, false, false],
  ["name_taken", { exec: (c, a) => a[0] === "run" ? { code: 1, stdout: "", stderr: '{"error":{"kind":"name_taken"}}' } : okExec(c, a) }, true, false],
  ["missing", { exec: (_c, a) => ({ code: a[0] === "exec" ? 1 : 0, stdout: "", stderr: "" }) }, false, false],
]) {
  delete globalThis.bercailShep;
  setup({ terminals: [{ address: "t1", state: "live", labels: {} }], ...state });
  v = nav();
  v.sync();
  await tick();
  if (Boolean(runs().length) !== wantRun) fail(`${label}: hc run ${JSON.stringify(globalThis.herdr.execs)}`);
  if (Boolean(globalThis.herdr.notes?.length) !== wantNote) fail(`${label}: notes ${JSON.stringify(globalThis.herdr.notes)}`);
}
EOF
}

@test "Start Shep runs bercail shep run (Pi), with no runtime choice" {
  mod_case <<'EOF'
// Stopped, the view offers Start Shep alone and says it runs on Pi; it reads no
// config and passes nothing to bercail shep run. `script` is the launch command,
// captured here because this case does not share the launch case's process.
delete globalThis.bercailShep;
setup({ terminals: [{ address: "t1", state: "live", labels: {} }] });
v = nav();
v.sync();
await tick();
const launched = runs()[0];
const script = launched[launched.indexOf("-lc") + 1];
if (!/exec bercail shep run$/.test(script)) fail(`launch script: ${script}`);
delete globalThis.bercailShep;
setup({ terminals: [{ address: "t1", state: "live", labels: {} }], props: { role: "empty" } });
const empty = new Shep();
empty.init({}, cx);
await tick();
els.length = 0;
empty.render(cx);
if (els.some((e) => e.id === "shep-setup") || !els.some((e) => e.text?.includes("Runs Shep on Pi, in its own session."))) {
  fail(`stopped view: ${JSON.stringify(els.filter((e) => e.id || e.text))}`);
}
els.find((e) => e.id === "shep-start").click(null, cx);
await tick();
if (runs().at(-1)?.at(-1) !== script) fail(`Start Shep ran ${JSON.stringify(runs())}`);
EOF
}

@test "with a backend, Shep is looked for and started on it, in its home" {
  mod_case <<'EOF'
// [herdr] backend = "box": hc asks box whether bercail is there and starts Shep there,
// with no --cwd (hc uses box's home; this computer's home means nothing there). A Shep
// on this computer is not that one; a live box/ Shep is reused.
const BOX = { "/home/me/.config/bercail/config.toml": '[herdr]\nbackend = "box" # bercail runs there\n' };
delete globalThis.bercailShep;
setup({ files: BOX, terminals: [SHEP("t9"), { address: "box/t1", state: "live", labels: {} }] });
v = nav();
v.sync();
for (let i = 0; i < 4; i++) await tick();
const probe = globalThis.herdr.execs.find((e) => e[1] === "exec");
eq(probe?.slice(0, 5), ["hc", "exec", "--on", "box", "bash"], "bercail is looked for on box");
const argv = runs()[0] ?? [];
if (argv[argv.indexOf("--on") + 1] !== "box") fail(`Shep must start on box: ${argv}`);
if (argv.includes("--cwd")) fail(`no --cwd from this computer: ${argv}`);
delete globalThis.bercailShep;
setup({ files: BOX, terminals: [SHEP("box/t4")] });
v = nav();
v.sync();
for (let i = 0; i < 4; i++) await tick();
if (runs().length) fail(`box's Shep is live: ${JSON.stringify(runs())}`);
// box answers that it has no bercail: the view says where it looked.
delete globalThis.bercailShep;
setup({ files: BOX, terminals: [], props: { role: "empty" }, exec: () => ({ code: 1, stdout: "", stderr: "" }) });
const empty = new Shep();
empty.init({}, cx);
for (let i = 0; i < 4; i++) await tick();
els.length = 0;
empty.render(cx);
if (!els.some((e) => e.text?.includes("bercail is not installed on box"))) fail("the missing view must name box");
EOF
}

@test "a desk on the backend: the keyboard comes back to it, and Show in space finds its space" {
  mod_case <<'EOF'
// box/t5's bercail.space=sp1 is written on box: here its space is box/sp1.
const DESKBOX = DESK("box/t5", "sp1");
const SP = [{ id: "box/sp1", name: "far", tabs: [{ id: "box/tab1", active: true }] }];
setup({ spaces: SP, panes: [{ pane: "box/p1", tab: "box/tab1", terminal: "box/t1" }],
  terminals: [shep, DESKBOX], focused: f({ space: "box/sp1", terminal: "box/t5" }) });
globalThis.herdr.layout = withView(globalThis.herdr.layout, "space");
v = nav();
v.sync();
v.sync();
globalThis.herdr.layout = withView(globalThis.herdr.layout, "shep");
globalThis.herdr.focused = f({ space: "box/sp1", pane: "box/p1" });
v.sync();
globalThis.herdr.layout = withView(globalThis.herdr.layout, "space");
globalThis.herdr.calls = [];
v.sync();
eq(calls("pane.focus").at(-1)?.[1], { terminal: "box/t5" }, "back on box's desk");
setup({ spaces: SP, terminals: [DESKBOX], props: { role: "modal", terminal: "box/t5", overlay: "o1" } });
v = nav();
els.length = 0;
v.render(cx);
const show = els.find((e) => e.id === "modal-space");
if (!show) fail("the desk's dialog has no Show in space");
show.click();
eq(calls("space.select")[0]?.[1], { id: "box/sp1" }, "Show in space");
EOF
}

@test "a failed start keeps its error under Start Shep when another copy checks for bercail" {
  mod_case <<'EOF'
// hc run refuses; the stopped view says why. A copy that opens later checks for bercail
// again, which must not wipe that error.
delete globalThis.bercailShep;
setup({ terminals: [{ address: "t1", state: "live", labels: {} }], props: { role: "empty" },
  exec: (_c, a) => (a[0] === "run" ? { code: 1, stdout: "", stderr: "no room for Shep" } : okExec()) });
const empty = new Shep();
empty.init({}, cx);
await tick();
els.length = 0;
empty.render(cx);
els.find((e) => e.id === "shep-start").click(null, cx);
for (let i = 0; i < 4; i++) await tick();
new Shep().init({}, cx);
for (let i = 0; i < 4; i++) await tick();
els.length = 0;
empty.render(cx);
if (!els.some((e) => e.text?.includes("no room for Shep"))) fail("the start's error is gone after another copy checked");
EOF
}

@test "Shep's block is added once, selected after, dropped when Shep ends" {
  mod_case <<'EOF'
// Shep's block: added once (already shown), selected after, dropped when Shep ends,
// never added again for the same terminal.
setup({ terminals: [SHEP("t9")] });
let added = new Set();
let tree = structuredClone(shipped);
let plan = stackPlan(tree, SHEP("t9"), added);
const stack = (t) => find(t, "shep-stack");
if (!plan.set || stack(plan.set).active !== "shep-t9" || find(plan.set, "shep-t9")?.content?.terminal !== "t9") fail(`add: ${JSON.stringify(plan)}`);
added.add(plan.added);
tree = plan.set;
if (Object.keys(stackPlan(structuredClone(tree), SHEP("t9"), added)).length) fail("a shown block must not change again");
stack(tree).active = "shep-empty";
if (stackPlan(structuredClone(tree), SHEP("t9"), added).select !== "shep-t9") fail("a hidden block must be selected");
plan = stackPlan(structuredClone(tree), null, added);
if (!plan.set || stack(plan.set).children.map((c) => c.id).join() !== "shep-empty" || stack(plan.set).active !== "shep-empty") fail(`drop: ${JSON.stringify(plan)}`);
const dropped = structuredClone(shipped);
if (Object.keys(stackPlan(dropped, SHEP("t9"), added)).length) fail("a block the app dropped must not be added again");
plan = stackPlan(structuredClone(shipped), SHEP("t10"), added);
if (find(plan.set, "shep-t10")?.content?.terminal !== "t10") fail("a new Shep gets its block");
EOF
}

@test "adding Shep's block keeps a view switch on its way" {
  mod_case <<'EOF'
// A layout.set while a view switch is on its way carries that view.
setup({ terminals: [SHEP("t9")] });
v = nav();
v.show("space");
globalThis.herdr.layout = withView(globalThis.herdr.layout, "shep"); // the switch hasn't landed
v.sync();
const [[, set]] = calls("layout.set");
if (viewOf(set.layout) !== "space") fail("layout.set undid a view switch on its way");
EOF
}

@test "the keyboard follows the view and comes back where it was" {
  mod_case <<'EOF'
// The keyboard: into Shep in the Shep view (once its block is there); back where it
// was in the space when the space view comes back, else the shown tab's first pane.
setup();
eq(focusPlan("shep", "space", f({ pane: "p1" }), shep, true, null, PANES, SPACES[0]), { terminal: "t9" }, "into Shep");
eq(focusPlan("shep", "space", f({ pane: "p1" }), shep, false, null, PANES, SPACES[0]), null, "not before its block");
eq(focusPlan("shep", "shep", f({ terminal: "t9" }), shep, true, null, PANES, SPACES[0]), null, "already on Shep");
eq(focusPlan("space", "shep", f({ terminal: "t9" }), shep, true, { terminal: "t5" }, PANES, SPACES[0]), { terminal: "t5" }, "back to the desk");
eq(focusPlan("space", "shep", f({ pane: "p1" }), shep, true, { terminal: "t5" }, PANES, SPACES[0]), { terminal: "t5" }, "over the app's own pick");
eq(focusPlan("space", "shep", f({ terminal: "t9" }), shep, true, { pane: "gone" }, PANES, SPACES[0]), { pane: "p1" }, "a closed pane");
eq(focusPlan("space", "shep", f({ pane: "p1" }), shep, true, { pane: "p1" }, PANES, SPACES[0]), null, "already there");
eq(focusPlan("space", "space", f({ pane: "p1" }), shep, true, { terminal: "t5" }, PANES, SPACES[0]), null, "the person moved it");
EOF
}

@test "a round trip through Shep puts the keyboard back on the desk" {
  mod_case <<'EOF'
// The nav copy remembers where the keyboard was in each space, desks too, while the
// space view stays.
setup({ terminals: [shep, DESK("t5", "s1")], focused: f({ terminal: "t5" }) });
globalThis.herdr.layout = withView(globalThis.herdr.layout, "space");
v = nav();
v.sync();
v.sync();
globalThis.herdr.layout = withView(globalThis.herdr.layout, "shep");
globalThis.herdr.focused = f({ pane: "p1" }); // the app moved it
v.sync();
globalThis.herdr.layout = withView(globalThis.herdr.layout, "space");
globalThis.herdr.calls = [];
v.sync();
eq(calls("pane.focus").at(-1)?.[1], { terminal: "t5" }, "desk restored after a round trip");
EOF
}

@test "Ctrl+Shift+H toggles the views; the Shep row comes back to Shep" {
  mod_case <<'EOF'
// Keys: toggle flips the views; the Shep row's click shows Shep.
setup({ terminals: [shep] });
v = nav();
await v.command("toggle");
if (viewOf(globalThis.herdr.layout) !== "space") fail("toggle from Shep");
await v.command("toggle");
if (viewOf(globalThis.herdr.layout) !== "shep") fail("toggle back");
globalThis.herdr.layout = withView(globalThis.herdr.layout, "space");
els.length = 0;
v.render(cx);
els.find((e) => e.id === "shep-row").click();
if (viewOf(globalThis.herdr.layout) !== "shep") fail("the Shep row must show Shep");
if (!els.some((e) => e.text?.includes("Ctrl+Shift+H"))) fail("the Back to Shep row must hint Ctrl+Shift+H");
if (keys["ctrl-shift-h"] !== "bercail-shep.toggle") fail("Ctrl+Shift+H must toggle the views");
EOF
}

@test "every bercail key reaches one shown mod copy in the Shep view and in the space view" {
  mod_case <<'EOF'
// Every mod key reaches exactly one shown copy that takes commands, in both views: a
// hidden copy gets no keys (the desk's header is in the hidden work column in the Shep
// view; its `keys` copy in the Shep column takes them there).
const shown = (n, out = []) => {
  if (!n || n.hidden) return out;
  if (n.content?.mod) out.push(n.content);
  for (const c of n.children ?? []) if (n.type !== "stack" || c.id === n.active) shown(c, out);
  return out;
};
const TAKES = { "bercail-desk": ["header", "keys"], "bercail-shep": ["nav"], "bercail-review": [] };
for (const view of ["shep", "space"]) {
  const copies = shown(withView(structuredClone(shipped), view));
  for (const [key, action] of Object.entries(keys)) {
    const mod = action.split(".")[0];
    if (!(mod in TAKES)) continue;
    const n = copies.filter((c) => c.mod === mod && TAKES[mod].includes(c.props?.role ?? (mod === "bercail-shep" ? "nav" : "header"))).length;
    if (n !== 1) fail(`${view} view: ${key} (${action}) reaches ${n} copies of ${mod}`);
  }
}
// Ctrl(+Shift)+Up/Down stay the program's: Pi jumps between prompts with them.
for (const k of ["ctrl-up", "ctrl-down", "ctrl-shift-up", "ctrl-shift-down"]) if (keys[k]) fail(`${k} is bound: ${keys[k]}`);
EOF
}

@test "a desk key in the Shep view shows the space view, then reaches the desk after the keyboard" {
  mod_case <<'EOF'
// A desk key from the Shep view shows the space view, then replays to the desk once the
// keyboard is back in the space, so a key that moves it (an agent) has the last word.
setup({ terminals: [shep], focused: f({ terminal: "t9" }) });
globalThis.herdr.layout = withView(globalThis.herdr.layout, "shep");
v = nav();
v.sync();
v.view = "shep";
v.back.s1 = { pane: "p1" };
globalThis.herdr.calls = [];
await v.command("desk:agent-next");
if (viewOf(globalThis.herdr.layout) !== "space") fail("a desk key must show the space view");
if (calls("bercail-desk.agent-next").length) fail("the desk key went out before the space view showed");
v.sync();
const order = globalThis.herdr.calls.map(([n]) => n).filter((n) => n === "pane.focus" || n.startsWith("bercail-desk."));
eq(order, ["pane.focus", "bercail-desk.agent-next"], "keyboard back, then the key");
v.sync();
if (calls("bercail-desk.agent-next").length !== 1) fail("the key was replayed twice");
// In the space view the key goes straight on; a switch that never showed drops it.
globalThis.herdr.calls = [];
await v.command("desk:space-prev");
eq(globalThis.herdr.calls.map(([n]) => n), ["bercail-desk.space-prev"], "space view: straight to the desk");
globalThis.herdr.layout = withView(globalThis.herdr.layout, "shep");
v.sync();
await v.command("desk:review");
globalThis.herdr.layout = withView(globalThis.herdr.layout, "shep"); // the switch never landed
v.pending.at -= 3000;
v.sync();
globalThis.herdr.layout = withView(globalThis.herdr.layout, "space");
v.sync();
if (calls("bercail-desk.review").length) fail("a key whose view switch never showed must not replay later");
EOF
}

@test "Ctrl+Space opens Herdr's Go to… search; from Shep, over the space view" {
  mod_case <<'EOF'
// Ctrl+Space opens Herdr's own Go to… search (the picker mod), never Shep. In the space
// view at once; from the Shep view over the space view, after the keyboard is back,
// so the space picked there is the one that shows.
if (keys["ctrl-space"] !== "bercail-shep.goto") fail(`Ctrl+Space is ${keys["ctrl-space"]}`);
setup({ terminals: [shep], focused: f({ pane: "p1" }) });
globalThis.herdr.layout = withView(globalThis.herdr.layout, "space");
v = nav();
v.sync();
globalThis.herdr.calls = [];
await v.command("goto");
eq(globalThis.herdr.calls, [["mod.open", { name: "picker" }]], "space view: the picker at once");
globalThis.herdr.layout = withView(globalThis.herdr.layout, "shep");
globalThis.herdr.focused = f({ terminal: "t9" });
v.sync();
globalThis.herdr.calls = [];
await v.command("goto");
if (viewOf(globalThis.herdr.layout) !== "space") fail("Ctrl+Space from Shep must leave the Shep view");
if (calls("mod.open").length) fail("the picker opened before the space view showed");
v.sync();
eq(globalThis.herdr.calls.map(([n]) => n).filter((n) => n === "pane.focus" || n === "mod.open"), ["pane.focus", "mod.open"], "keyboard back, then the picker");
eq(calls("mod.open")[0][1], { name: "picker" }, "the native picker");
EOF
}

@test "the dialog's bar closes back to where the keyboard was, or shows the space" {
  mod_case <<'EOF'
// The agent dialog's bar: close puts the keyboard back; "Show in space" goes there.
setup({ terminals: [{ address: "t6", state: "live", labels: {} }], spaces: [{ id: "s2", name: "two", tabs: [] }],
  props: { role: "modal", terminal: "t6", overlay: "o1", back: { pane: "p1", terminal: "t1" } } });
v = nav();
await v.close();
eq(calls("pane.focus").at(-1)?.[1], { pane: "p1" }, "close restores");
globalThis.herdr.calls = [];
globalThis.herdr.terminals[0].labels = { "bercail.space": "s2" };
els.length = 0;
v.render(cx);
els.find((e) => e.id === "modal-space").click();
await v.close();
const names = globalThis.herdr.calls.map(([n]) => n).join();
if (names !== "closeOverlay,space.select,layout.hide,layout.show,agent.focus") fail(`Show in space ran ${names}`);
if (viewOf(globalThis.herdr.layout) !== "space") fail("Show in space must show the space view");
EOF
}

@test "clicking a space shows it in the space view; other layouts only select" {
  mod_case <<'EOF'
// bercail-spaces: a click on a space selects it and shows the space view; while Shep
// shows, no space reads as selected.
setup({ spaces: [{ id: "s1", name: "one", tabs: [], active: true, machine: null }] });
const sp = new Spaces();
sp.init({}, cx);
els.length = 0;
sp.render(cx);
const rowEl = els.find((e) => e.id === "space-s1");
rowEl["on_mouse_down:left"]();
rowEl["on_mouse_up:left"](null, cx);
if (calls("space.select")[0]?.[1]?.id !== "s1" || viewOf(globalThis.herdr.layout) !== "space") fail(`space click: ${JSON.stringify(globalThis.herdr.calls)}`);
// Herdr's own layouts have no Shep view: the click only selects.
setup({ layout: { id: "root", children: [{ id: "sidebar", size: { px: 268 } }] } });
rowEl["on_mouse_down:left"]();
rowEl["on_mouse_up:left"](null, cx);
if (calls("layout.hide").length || calls("layout.show").length) fail("a layout without the views got layout commands");
EOF
}

@test "the Decisions panel shows each decision's brief, Shep's pick, its state and times, with a picker only when fresh" {
  mod_case <<'EOF'
// Cards from a fixed ledger: the space as Herdr names it, size and stakes, the ask, Shep's
// brief and recommendation, the choices, stale and unknown said plainly, and the times.
setup({ exec: panelExec(PANEL_VIEW), spaces: [{ id: "sp1", name: "Guard-empty-secret_Bercail", tabs: [] }] });
const d = copy("decisions");
await tick();
settle(d);
els.length = 0;
d.render(cx);
const all = texts();
for (const want of [
  "Guard-empty-secret_Bercail, 347 lines, high-stakes", "LGTM to land it?", "The guard now blocks empty secrets.",
  "Shep recommends LGTM: tests pass", "1 LGTM ★", "2 Not yet", "Answer LGTM",
  "open", "stale", "Changed since Shep asked: the staged change, the base. Shep must ask again.",
  "Warning: desk t9 is gone or not live at its recorded address.",
  "app", "unknown", "Can't check it now: the repo's policy could not be read.", "No choices: answer Shep in chat.",
]) if (!all.includes(want)) fail(`missing "${want}" in ${JSON.stringify(all)}`);
if (!all.some((x) => x.startsWith("3 waiting on you"))) fail(`no count in ${JSON.stringify(all)}`);
if (!all.some((x) => /^asked (2026-11-14 )?\d\d:\d\d$/.test(x)) || !all.some((x) => /^checked (2026-11-14 )?\d\d:\d\d$/.test(x)))
  fail(`no asked/checked times in ${JSON.stringify(all)}`);
// Tokens are the ledger's keys, never something to read.
if (all.some((x) => /Q\d+@\d+/.test(x))) fail(`a token is shown: ${all.filter((x) => /Q\d+@/.test(x))}`);
// Only the fresh card's choices and answer click; a stale card discusses, asks again or closes, an unknown one discusses or closes.
eq(clicks(), ["decision-choice-Q1@1-0", "decision-choice-Q1@1-1", "decision-discuss-Q1@1", "decision-close-Q1@1", "decision-accept-Q1@1",
  "decision-discuss-Q2@3", "decision-reask-Q2@3", "decision-close-Q2@3", "decision-discuss-Q3@1", "decision-close-Q3@1"], "card buttons");
// A space Herdr no longer shows is said so.
eq(cardWords(card("Q4@1", { change: { lines: 347, stakes: "high" } }), []).title, "bercail.guard (its space is closed), 347 lines, high-stakes", "closed space");
// A desk problem is a warning on a card that can still be answered.
const warned = card("Q5@1", { warnings: ["no desk: bound to the repo and issue only"] });
eq([cardWords(warned).word, cardWords(warned).warnings, answerable(warned)],
  ["open", ["Warning: no desk: bound to the repo and issue only."], true], "a warned card");
EOF
}

@test "a card bound to a trail links the trail's page; a card bound to a beads issue has no link" {
  mod_case <<'EOF'
const url = "https://entire.com/et/lab/-/trails/7";
const view = { ...PANEL_VIEW, cards: [card("Q1@1", { target: { ...card("Q1@1").target, url } }), card("Q2@1")] };
setup({ terminals: [shep], exec: panelExec(view) });
const d = copy("decisions");
await tick();
settle(d);
els.length = 0;
d.render(cx);
eq(els.filter((e) => e.id?.startsWith("decision-trail-")).map((e) => e.id), ["decision-trail-Q1@1"], "trail links");
const opened = [];
els.find((e) => e.id === "decision-trail-Q1@1").click(null, { ...cx, open_url: (u) => opened.push(u) });
eq(opened, [url], "Open trail");
eq(answers(), [], "opening the trail answers nothing");
EOF
}

@test "a land card the person shipped shows how far its chain got, offers no choice, and counts as waiting on no one" {
  mod_case <<'EOF'
const land = (token, landing) => card(token, { kind: "land", options: ["Ship it", "Not yet"], status: "landing", landing });
const view = { ...PANEL_VIEW, cards: [land("Q1@1", { step: null, detail: null, at: null }),
  land("Q2@1", { step: "ci", detail: "waiting for CI (1 of 2 runs passed)", at: "2026-11-14T12:00:00Z" }), card("Q3@1")] };
setup({ terminals: [shep], exec: panelExec(view) });
const d = copy("decisions");
await tick();
settle(d);
els.length = 0;
d.render(cx);
const all = texts();
for (const want of ["You shipped it. Picked; waiting for its worker to start.",
  "You shipped it. Landing, at its ci step: waiting for CI (1 of 2 runs passed). Shep tells you how it ends."])
  if (!all.includes(want)) fail(`missing "${want}" in ${JSON.stringify(all)}`);
eq(cardWords(view.cards[1]).word, "landing", "its state");
eq(answerable(view.cards[1]), false, "no pick on a landing card");
eq(clicks().filter((id) => /Q[12]@1/.test(id) && !id.includes("discuss")), [],
  "no choice or answer button on a landing card");
if (!all.some((x) => x.startsWith("1 waiting on you"))) fail(`a landing card counts as waiting: ${JSON.stringify(all)}`);
EOF
}

@test "a push question's card names the choice that approves the push, its remote and its refs" {
  mod_case <<'EOF'
const push = { approves: "Push it", remote: "origin", refs: ["refs/heads/master"], url: "git@example.invalid:team/app.git" };
const view = { ...PANEL_VIEW, cards: [card("Q1@1", { push }), card("Q2@1")] };
setup({ terminals: [shep], exec: panelExec(view) });
const d = copy("decisions");
await tick();
settle(d);
els.length = 0;
d.render(cx);
const line = 'Picking "Push it" lets Shep push the answered commit to origin (git@example.invalid:team/app.git): refs/heads/master, once.';
eq(texts().filter((x) => x.startsWith("Picking ")), [line], "only the push card says what it approves");
eq(cardWords(card("Q2@1")).push, null, "no push line without a push");
// A push of a policy change says it trusts the new file, by its hash.
const trusts = cardWords(card("Q3@1", { push: { ...push, policyTrust: "ab".repeat(32) } })).push;
eq(trusts, `${line} Once it is on the trunk, it trusts the commit's .bercail/policy.toml, sha256 ${"ab".repeat(32)}, as bercail policy trust would.`,
  "the trust it carries");
// A release card names the one commit it pushes, whatever its checkout's HEAD.
const commit = "c".repeat(40);
eq(cardWords(card("Q4@1", { push: { ...push, refs: ["refs/tags/v1.0.0"], commit } })).push,
  `Picking "Push it" lets Shep push commit ${commit} to origin (git@example.invalid:team/app.git): refs/tags/v1.0.0, once.`,
  "the commit a release card tags");
EOF
}

@test "Enter answers with Shep's pick, keys move between cards and choices, and a stale card answers nothing" {
  mod_case <<'EOF'
setup({ terminals: [shep], exec: panelExec(PANEL_VIEW) });
const d = copy("decisions");
await tick();
settle(d);
// A click on a choice selects it and puts the keyboard in the panel; it records nothing.
els.length = 0;
d.render(cx);
els.find((e) => e.id === "decision-choice-Q1@1-1").click(null, cx);
if (!globalThis.herdr.panelFocused) fail("a click in the panel must give it the keyboard");
eq(answers(), [], "a choice click alone");
press(d, "1", "enter");
await tick();
press(d, "right", "enter");
await tick();
press(d, "left", "2", "enter");
await tick();
eq(answers().map((a) => [a.token, a.choice, a.source]), [
  ["Q1@1", "LGTM", "panel picker"], ["Q1@1", "Not yet", "panel picker"], ["Q1@1", "Not yet", "panel picker"],
], "answers");
if (new Set(answers().map((a) => a.requestId)).size !== 3) fail("each pick needs its own request id");
// The stale card and the card with no choices: Enter and number keys record nothing.
globalThis.herdr.execs = [];
press(d, "down", "1", "enter", "down", "enter");
await tick();
eq(answers(), [], "answers from a stale or choiceless card");
// d discusses the card the keys are on.
press(d, "d");
await tick();
const run = globalThis.herdr.execs.find((e) => e[0] === "hc" && e[1] === "run");
if (!run?.includes("bercail.question=Q3@1")) fail(`d did not discuss the selected card: ${JSON.stringify(run)}`);
// A refused pick says why on the panel.
setup({ terminals: [shep], exec: panelExec(PANEL_VIEW, { accepted: false, reason: "question is answered" }) });
const d2 = copy("decisions");
await tick();
settle(d2);
press(d2, "down", "enter");
for (let i = 0; i < 5; i++) await tick();
els.length = 0;
d2.render(cx);
if (!texts().includes("Not recorded: question is answered.")) fail(`no refusal shown: ${JSON.stringify(texts())}`);
EOF
}

@test "the Decisions panel shows when it has the keyboard and lists only the keys the selected card takes; Esc gives the keyboard to Shep" {
  mod_case <<'EOF'
Date.now = () => Date.parse("2026-11-14T21:00:00.000Z") + later; // the default's deadline has passed
const past = "2026-11-14T20:30:00.000Z";
const view = { ...PANEL_VIEW, cards: [
  card("Q1@1"),
  card("Q2@3", { status: "stale", reasons: ["base changed"] }),
  card("Q4@1", { kind: "planning", deadline: past, defaulted: { choice: "LGTM", at: past } }),
  card("Q5@1", { kind: "guard", options: ["Allow", "Deny"], recommendation: null, status: "stale", guard: { expires: past, defaults: false } }),
  card("Q6@1", { kind: "planning", options: [...Array(10)].map((_, i) => `o${i + 1}`), recommendation: { choice: "o1", why: "first" } }),
] };
setup({ terminals: [shep], exec: panelExec(view) });
const d = copy("decisions");
await tick();
const shown = () => {
  els.length = 0;
  d.render(cx);
  const by = (id) => els.find((e) => e.id === id).border;
  return { root: by("decisions-root"), q1: by("decision-Q1@1"), q2: by("decision-Q2@3"), texts: texts() };
};
const hint = (first, label) => {
  const all = shown().texts;
  const want = [first, "d discuss · x close · ↑↓ card · Esc Shep"].filter(Boolean);
  const at = all.indexOf("keys");
  eq(all.slice(at + 2, at + 2 + want.length), want, label); // after "keys" and the checked time
};
// Without the keyboard: no accent, no solid card border, and how to get the keys.
let s = shown();
eq([s.root, s.q1, s.q2], ["background", "border", "border"], "borders without the keyboard");
if (!s.texts.includes("Click a card to use keys") || s.texts.some((x) => /Esc|Enter /.test(x))) fail(`unfocused hint: ${JSON.stringify(s.texts)}`);
// A click in the panel gives it the keyboard and redraws it at once.
let redraws = 0;
const counting = { ...cx, notify: () => redraws++ };
const look = () => globalThis.herdr.timers.forEach((f) => f(counting));
look();
eq(redraws, 0, "a redraw with nothing changed");
els.find((e) => e.id === "decisions-root")["on_mouse_down:left"]({}, counting);
eq([globalThis.herdr.panelFocused, redraws], [true, 0], "a press in the panel: nothing moves yet");
look();
eq(redraws, 0, "no redraw while the button is down");
els.find((e) => e.id === "decisions-root").windowUp({}, counting);
eq(redraws, 1, "the release");
// With it: an accent top edge, the chosen card solid (the first key only settles the
// panel; ↓ chooses Q1), and its keys, then any card's.
settle(d);
press(d, "down");
s = shown();
eq([s.root, s.q1, s.q2], ["accent", "solid", "border"], "borders with the keyboard");
if (!s.texts.includes("keys") || s.texts.includes("Click a card to use keys")) fail(`focused header: ${JSON.stringify(s.texts)}`);
// Enter names no choice: a label can be any length, and the card shows the pick.
hint("Enter answer · 1-2 choice", "a fresh card");
// A stale card takes no pick, only Ask again.
press(d, "down");
s = shown();
eq([s.q1, s.q2], ["border", "solid"], "the selection moved");
hint("a ask again", "a stale card");
press(d, "down");
hint("1-2 choice · o OK · r reverse", "a fresh default");
// A stale guard card: Enter on Deny only.
press(d, "down");
hint("1-2 choice", "a guard card on no choice");
press(d, "2");
hint("Enter answer · 1-2 choice", "a guard card on Deny");
press(d, "1");
hint("1-2 choice", "a guard card on Allow");
// Past nine choices, the digits reach the first nine and the arrows the rest.
press(d, "down");
hint("Enter answer · ←→ 1-9 choice", "ten choices");
// While a record is on its way, nothing else records.
press(d, "enter");
s = shown().texts;
if (!s.includes("←→ 1-9 choice") || !s.includes("d discuss · ↑↓ card · Esc Shep") || s.some((x) => x.startsWith("Enter")))
  fail(`hint while recording: ${JSON.stringify(s)}`);
for (let i = 0; i < 5; i++) await tick();
// Esc puts the keyboard in Shep's terminal, as the Shep view does.
globalThis.herdr.calls = [];
press(d, "escape");
eq(calls("pane.focus"), [["pane.focus", { terminal: "t9" }]], "Esc");
// Herdr does not redraw a mod the keyboard left (a click in Shep, Esc): the panel looks.
redraws = 0;
look();
eq(redraws, 0, "a redraw while the panel still has the keyboard");
globalThis.herdr.panelFocused = false;
look();
eq(redraws, 1, "no redraw once the keyboard left");
if (!shown().texts.includes("Click a card to use keys")) fail("the cue stays after the keyboard left");
// With no Shep, Esc has nowhere to go and is not offered.
globalThis.herdr.terminals = [];
globalThis.herdr.panelFocused = true;
globalThis.herdr.calls = [];
press(d, "escape");
eq(calls("pane.focus"), [], "Esc with no Shep");
if (shown().texts.some((x) => x.includes("Esc"))) fail("Esc offered with no Shep");
EOF
}

@test "a card with no recommendation waits for a pick before Enter answers" {
  mod_case <<'EOF'
const view = { ...PANEL_VIEW, cards: [card("Q1@1", { recommendation: null })] };
setup({ terminals: [shep], exec: panelExec(view) });
const d = copy("decisions");
await tick();
settle(d);
press(d, "down", "enter");
await tick();
eq(answers(), [], "Enter with nothing picked");
els.length = 0;
d.render(cx);
if (!texts().includes("Pick a choice") || els.some((e) => e.id === "decision-accept-Q1@1" && e.click))
  fail("the answer button must wait for a pick");
press(d, "2", "enter");
await tick();
eq(answers().map((a) => a.choice), ["Not yet"], "the picked choice");
EOF
}

@test "no card is chosen until the person chooses one, and when the chosen card leaves none is" {
  mod_case <<'EOF'
const guard = card("Q2@1", { kind: "guard", options: ["Allow", "Deny"], recommendation: null, change: null,
  guard: { expires: "2099-01-01T00:00:00.000Z", defaults: false } });
const view = { ...PANEL_VIEW, cards: [card("Q1@1"), guard] };
setup({ terminals: [shep], exec: panelExec(view) });
const d = copy("decisions");
await tick();
settle(d);
press(d, "enter", "x");
await tick();
eq(answers(), [], "keys with no card chosen");
// Q1 is chosen, then leaves on a reload: the keys do not move on to the guard card.
press(d, "down");
globalThis.herdr.exec = panelExec({ ...view, cards: [guard] });
await loadDecisions();
press(d, "1", "enter", "x");
await tick();
eq(answers(), [], "keys after the chosen card left");
EOF
}

@test "a card above the chosen one leaving keeps the keys on it; moved out of view, Enter reveals it first" {
  mod_case <<'EOF'
const plan = (token, choice) => card(token, { kind: "planning", prompt: `Plan ${token}?`, options: [choice, "Not yet"],
  recommendation: { choice, why: "it unblocks the rest" }, change: null });
const view = { ...PANEL_VIEW, cards: [plan("Q1@1", "auth"), plan("Q2@1", "search"), plan("Q3@1", "deploy")] };
setup({ terminals: [shep], exec: panelExec(view), list: { y: 0, view: 300, heights: { "Q1@1": 200, "Q2@1": 200, "Q3@1": 200 }, laid: [] } });
const d = copy("decisions");
await tick();
settle(d);
press(d, "down", "down");
// Q1 leaves on a reload. Q2 moves up, above where the list is scrolled.
globalThis.herdr.exec = panelExec({ ...view, cards: view.cards.slice(1) });
await loadDecisions();
globalThis.herdr.scrolls = [];
press(d, "enter");
await tick();
eq([answers(), globalThis.herdr.scrolls], [[], [0]], "the first Enter after Q1 left");
press(d, "enter");
await tick();
eq(answers().map((a) => [a.token, a.choice]), [["Q2@1", "search"]], "the second Enter");
EOF
}

@test "a move reveals the card it reaches; a recording key on a card out of view reveals it and records nothing" {
  mod_case <<'EOF'
const view = { ...PANEL_VIEW, cards: [card("Q1@1"), card("Q2@1"), card("Q3@1")] };
setup({ terminals: [shep], exec: panelExec(view), list: { y: 0, view: 300, heights: { "Q1@1": 200, "Q2@1": 200, "Q3@1": 200 }, laid: [] } });
const d = copy("decisions");
await tick();
settle(d);
// ↓ chooses the first card, then the next, and asks Herdr to show each one.
press(d, "down", "down", "enter");
await tick();
eq([globalThis.herdr.scrolls, globalThis.herdr.list.y, answers().map((a) => a.token)], [[0, 1], 108, ["Q2@1"]], "↓ ↓ Enter");
// The wheel or the scrollbar moves the list off Q2: Enter, x, o, r and a only reveal it.
for (const k of ["enter", "x", "o", "r", "a"]) {
  globalThis.herdr.execs = [];
  globalThis.herdr.scrolls = [];
  globalThis.herdr.list.y = 0;
  press(d, k);
  await tick();
  eq([answers(), globalThis.herdr.scrolls, globalThis.herdr.list.y], [[], [1], 108], `${k} with Q2 out of view`);
}
press(d, "enter");
await tick();
eq(answers().map((a) => a.token), ["Q2@1"], "Enter once Q2 shows");
EOF
}

@test "a card taller than the list shows once its title and prompt do; a window that cuts the panel off shows none" {
  mod_case <<'EOF'
const view = { ...PANEL_VIEW, cards: [card("Q1@1"), card("Q2@1"), card("Q3@1")] };
setup({ terminals: [shep], exec: panelExec(view), list: { y: 0, view: 300, heights: { "Q1@1": 200, "Q2@1": 500, "Q3@1": 200 }, laid: [] } });
const d = copy("decisions");
await tick();
settle(d);
// ↓ to the tall Q2 brings its top to the top: its title and prompt show, so Enter records.
press(d, "down", "down", "enter");
await tick();
eq([globalThis.herdr.list.y, answers().map((a) => a.token)], [208, ["Q2@1"]], "the tall Q2 from its top");
globalThis.herdr.execs = [];
globalThis.herdr.list.y = 400;
press(d, "enter");
await tick();
eq([answers(), globalThis.herdr.list.y], [[], 208], "Enter with the tall Q2's top scrolled away");
// A list too short for the tall Q2's title and prompt (40 px under its 10 px padding):
// Enter records nothing however often it is pressed, until the list grows.
globalThis.herdr.list.view = 45;
press(d, "enter", "enter");
await tick();
eq(answers(), [], "Enter with the list 45 px tall");
globalThis.herdr.list.view = 300;
// A window shorter or narrower than the panel cuts it off, whatever the list says.
windowHeight = 200;
press(d, "enter");
await tick();
windowHeight = 10000;
windowWidth = 100;
press(d, "enter");
await tick();
eq(answers(), [], "Enter in a window that cuts the panel off");
windowWidth = 1280;
press(d, "enter");
await tick();
eq(answers().map((a) => a.token), ["Q2@1"], "Enter once the list is 300 px again");
EOF
}

@test "zoomed in, a key records on a card that shows: the cards' window px are unzoomed before they meet the scroll" {
  mod_case <<'EOF'
const view = { ...PANEL_VIEW, cards: [card("Q1@1"), card("Q2@1"), card("Q3@1")] };
// Three 100 px cards in a 320 px list: the last ends at 316, in view.
setup({ terminals: [shep], exec: panelExec(view), settings: { zoom: 1.2 }, list: { y: 0, view: 320, heights: {}, laid: [] } });
let d = copy("decisions");
await tick();
settle(d);
press(d, "down", "down", "down", "enter");
await tick();
eq([globalThis.herdr.list.y, answers().map((a) => a.token)], [0, ["Q3@1"]], "↓ ↓ ↓ Enter on the last card, in view");
// A card taller than the list, scrolled to its top: its title and prompt (40 px under its
// 10 px padding) fit a 55 px list.
setup({ terminals: [shep], exec: panelExec(view), settings: { zoom: 1.2 },
  list: { y: 0, view: 300, heights: { "Q1@1": 200, "Q2@1": 500 }, laid: [] } });
d = copy("decisions");
await tick();
settle(d);
press(d, "down", "down");
globalThis.herdr.list.view = 55;
press(d, "enter");
await tick();
eq([globalThis.herdr.list.y, answers().map((a) => a.token)], [208, ["Q2@1"]], "Enter on the tall Q2 in a 55 px list");
EOF
}

@test "a press anywhere on a card chooses it and gives the panel the keyboard; nothing moves before the release" {
  mod_case <<'EOF'
const view = { ...PANEL_VIEW, cards: [card("Q1@1", { recommendation: { choice: "Not yet", why: "CI is red" } }), card("Q2@1")] };
setup({ terminals: [shep], exec: panelExec(view) });
const d = copy("decisions");
await tick();
settle(d);
press(d, "down", "down");
// A press on Q1's text, not a chip or a button, chooses Q1 then. The first key after it
// only settles the panel.
clickOn("decision-Q1@1");
if (!globalThis.herdr.panelFocused) fail("a press on a card must give the panel the keyboard");
settle(d);
press(d, "enter");
await tick();
eq(answers().map((a) => [a.token, a.choice]), [["Q1@1", "Not yet"]], "Enter after the press");
// From Shep's terminal, a click on Q2's chip 2: while the button is down, no redraw (the
// cue) and no scroll move the chip. The first key after it only settles the panel.
leave();
draw(d);
globalThis.herdr.execs = [];
globalThis.herdr.scrolls = [];
let redraws = 0;
const counting = { ...cx, notify: () => redraws++ };
const chip = els.find((e) => e.id === "decision-choice-Q2@1-1");
const before = texts();
els.find((e) => e.id === "decision-Q2@1")["on_mouse_down:left"]({}, counting);
root()["on_mouse_down:left"]({}, counting);
for (const f of globalThis.herdr.timers) f(counting);
// A reload lands while the button is down, with a new card above: the panel draws as before.
globalThis.herdr.exec = panelExec({ ...view, cards: [card("Q0@1"), ...view.cards] });
await loadDecisions();
draw(d);
eq([redraws, globalThis.herdr.scrolls, texts()], [0, [], before], "while the button is down");
chip.click(null, counting);
root().windowUp({}, counting);
draw(d);
eq(globalThis.herdr.scrolls, [2], "Q2 revealed after the release, under the new card");
if (!texts().includes("keys")) fail(`no cue after the release: ${JSON.stringify(texts())}`);
settle(d);
press(d, "enter");
await tick();
eq(answers().map((a) => [a.token, a.choice]), [["Q2@1", "Not yet"]], "Enter after the chip");
EOF
}

@test "a held key does nothing: marked held, pressed again with no release, or right after its release" {
  mod_case <<'EOF'
const view = { ...PANEL_VIEW, cards: ["Q1@1", "Q2@1", "Q3@1", "Q4@1", "Q5@1"].map((t) => card(t)) };
setup({ terminals: [shep], exec: panelExec(view) });
const d = copy("decisions");
await tick();
settle(d);
const ticks = async () => { for (let i = 0; i < 5; i++) await tick(); };
// One press held: Herdr marks a repeat held; under X11 a repeat is another press with no
// release, or a release and a press at once.
const held = async (k) => {
  down(d, k);
  await ticks();
  down(d, k, true);
  await ticks();
  down(d, k);
  await ticks();
  root().keyUp?.({ key: k, keystroke: k }, cx);
  root().key({ key: k, keystroke: k, is_held: false }, cx);
  await ticks();
  up(d, k);
  draw(d);
};
press(d, "down");
// A repeat of a key held since before the panel had the keyboard.
down(d, "enter", true);
await ticks();
up(d, "enter");
await held("down");
await held("enter");
eq(answers().map((a) => a.token), [], "↓ and Enter, each held");
// A fresh press after a release still acts.
press(d, "down", "enter");
await ticks();
eq(answers().map((a) => a.token), ["Q3@1"], "a press after the held keys");
EOF
}

@test "a key that records acts on its release, after one short press in the panel, on the card it was pressed for" {
  mod_case <<'EOF'
const view = { ...PANEL_VIEW, cards: [card("Q1@1"), card("Q2@1")] };
setup({ terminals: [shep], exec: panelExec(view) });
const d = copy("decisions");
await tick();
settle(d);
const ticks = async () => { for (let i = 0; i < 5; i++) await tick(); };
press(d, "down");
// Enter held in Shep's terminal; a click on Q2's text brings its repeats here, unmarked.
leave();
clickOn("decision-Q2@1");
for (let i = 0; i < 4; i++) {
  down(d, "enter");
  await ticks();
}
up(d, "enter");
await ticks();
eq(answers(), [], "Enter held into the panel");
// The same with one repeat only: it looks like a press, and the first after the click
// does nothing. So does one repeat of ↑, which would move to Q1.
for (const k of ["enter", "up"]) {
  leave();
  clickIn();
  down(d, k);
  up(d, k);
  draw(d);
}
await ticks();
eq(answers(), [], "one repeat after the click");
// The window loses the keyboard and gets it back: the same.
windowActive = false;
for (const f of globalThis.herdr.timers) f(cx);
windowActive = true;
down(d, "enter");
up(d, "enter");
await ticks();
eq(answers(), [], "one repeat after the window came back");
// Pressed down here, then held for a while with no repeat seen: nothing.
down(d, "enter");
later += 400;
up(d, "enter");
await ticks();
eq(answers(), [], "a long press");
// Shift+Enter, Shift released first: the press was not Enter, so nothing.
root().key({ key: "enter", keystroke: "shift-enter", is_held: false }, cx);
up(d, "enter");
await ticks();
eq(answers(), [], "Shift+Enter released as Enter");
// Enter down on Q2, ↑ to Q1, Enter up: the press was for Q2, so nothing.
down(d, "enter");
press(d, "up");
up(d, "enter");
await ticks();
eq(answers(), [], "Enter released on another card");
// Enter down does nothing yet; its release answers Q1, the card it was pressed for.
down(d, "enter");
await ticks();
eq(answers(), [], "Enter down");
up(d, "enter");
await ticks();
eq(answers().map((a) => a.token), ["Q1@1"], "Enter released");
EOF
}

@test "a card whose pick is hard to undo starts on no choice, its star still shown, and Enter waits for a pick" {
  mod_case <<'EOF'
const push = { approves: "Push it", remote: "origin", refs: ["refs/tags/v1.0.0"], url: "git@example.invalid:team/app.git" };
const weighty = [
  card("Q1@1", { kind: "action", options: ["Push it", "Not yet"], recommendation: { choice: "Push it", why: "CI is green" }, push, change: null }),
  card("Q2@1", { kind: "guard", options: ["Allow", "Deny"], recommendation: { choice: "Allow", why: "it reads local" }, change: null,
    guard: { expires: "2099-01-01T00:00:00.000Z", defaults: true } }),
  card("Q3@1", { kind: "land", options: ["Ship it", "Not yet"], recommendation: { choice: "Ship it", why: "reviewed" } }),
  card("Q4@1", { change: { lines: 347, stakes: "high" } }),
  card("Q5@1", { change: null }),
];
const view = { ...PANEL_VIEW, cards: [...weighty, card("Q6@1")] };
setup({ terminals: [shep], exec: panelExec(view) });
const d = copy("decisions");
await tick();
settle(d);
els.length = 0;
d.render(cx);
const label = (token) => els.find((e) => e.id === `decision-accept-${token}`)?.text?.[0];
eq(view.cards.map((c) => label(c.token)), ["Pick a choice", "Pick a choice", "Pick a choice", "Pick a choice", "Pick a choice", "Answer LGTM"], "answer buttons");
for (const star of ["1 Push it ★", "1 Allow ★", "1 Ship it ★", "1 LGTM ★"]) if (!texts().includes(star)) fail(`no ${star}: ${JSON.stringify(texts())}`);
// Enter on each records nothing; 1 then Enter records the person's pick.
press(d, "down", "enter", ...Array(4).fill(["down", "enter"]).flat());
await tick();
eq(answers(), [], "Enter on a weighty card before a pick");
press(d, "1", "enter");
await tick();
eq(answers().map((a) => [a.token, a.choice]), [["Q5@1", "LGTM"]], "1 then Enter");
EOF
}

@test "a two-way door counts down on its card and ticks; a defaulted one says so, offers OK, and is counted apart" {
  mod_case <<'EOF'
const at = (min) => new Date(Date.now() + min * 60000).toISOString();
const plan = { kind: "planning", prompt: "Which desk first?", options: ["auth", "search"], change: null,
  recommendation: { choice: "auth", why: "it unblocks search" } };
const view = { ...PANEL_VIEW, cards: [
  card("Q1@1", { ...plan, deadline: at(29.5), defaulted: null }),
  card("Q2@1", { deadline: null, defaulted: null }),
  card("Q3@1", { ...plan, deadline: at(-1), defaulted: null }),
  card("Q4@1", { ...plan, deadline: at(-1), defaulted: null, status: "stale", reasons: ["worktree changed"] }),
  card("Q5@1", { ...plan, deadline: at(-5), defaulted: { choice: "auth", at: at(-4) } }),
  card("Q6@1", { ...plan, deadline: at(65.5), defaulted: null }),
  card("Q7@1", { ...plan, deadline: at(0.5), defaulted: null }),
] };
setup({ terminals: [shep], exec: panelExec(view) });
const d = copy("decisions");
const h = copy("header");
await tick();
settle(d);
const render = () => { els.length = 0; d.render(cx); return texts(); };
const timers = (all) => all.filter((x) => x.startsWith("two-way door: ") && !x.includes("nobody picked"));
eq(timers(render()), [
  "two-way door: defaults to auth in 29 min",
  "two-way door: defaults to auth at Shep's next check",
  "two-way door: past its deadline; it waits for you while it is stale",
  "two-way door: defaults to auth in 1 h 5 min",
  "two-way door: defaults to auth in under a minute",
], "timers (none on the card with no deadline)");
const all = texts();
if (!all.includes("defaulted")) fail(`no defaulted word in ${JSON.stringify(all)}`);
if (!all.some((x) => /^two-way door: nobody picked by (\d{4}-\d\d-\d\d )?\d\d:\d\d, so it took Shep's recommendation, auth\. OK keeps it as your pick; Reverse tells Shep to undo it; Close leaves it Shep's default\.$/.test(x)))
  fail(`no defaulted line in ${JSON.stringify(all)}`);
// Past its deadline a fresh card takes no pick: only Discuss and Close click.
eq(clicks().filter((id) => id.includes("Q3@1")), ["decision-discuss-Q3@1", "decision-close-Q3@1"], "overdue card controls");
// The defaulted card: its choices (to reverse to), Discuss, Close, Reverse and OK, no answer button; counted apart from the 6 waiting on you.
eq(els.filter((e) => e.id?.includes("Q5@1") && !["decision-Q5@1", "decision-head-Q5@1"].includes(e.id)).map((e) => e.id),
  ["decision-choice-Q5@1-0", "decision-choice-Q5@1-1", "decision-discuss-Q5@1", "decision-close-Q5@1", "decision-reverse-Q5@1", "decision-ok-Q5@1"], "defaulted card controls");
if (!all.includes("OK auth")) fail(`no OK button: ${JSON.stringify(all)}`);
if (!all.includes("6 waiting on you · 1 defaulted")) fail(`panel count: ${JSON.stringify(all)}`);
els.length = 0;
h.render(cx);
if (!texts().includes("Decisions 6 · 1 defaulted")) fail(`header: ${JSON.stringify(texts())}`);
// Ten minutes on, the next draw counts down.
const now = Date.now;
Date.now = () => now() + 10 * 60000;
if (!timers(render()).includes("two-way door: defaults to auth in 19 min")) fail(`no tick: ${JSON.stringify(timers(texts()))}`);
Date.now = now;
// Its Discuss bar says it defaulted, not that /pick answers.
globalThis.herdr.props = { role: "discuss", token: "Q5@1" };
const bar = new Shep();
bar.init({}, cx);
els.length = 0;
bar.render(cx);
if (!texts().includes("read-only branch · it defaulted; /pick OKs or reverses it, closing tells Shep")) fail(`discuss bar: ${JSON.stringify(texts())}`);
EOF
}

@test "a guard card's timer says whether nobody answering counts as an Allow or a Deny, and its Deny is offered whatever its check says" {
  mod_case <<'EOF'
const at = (min) => new Date(Date.now() + min * 60000).toISOString();
const guard = { kind: "guard", options: ["Allow", "Deny"], recommendation: null, deadline: null, defaulted: null, change: null };
eq([
  cardWords({ ...card("Q1@1"), ...guard, guard: { expires: at(42.5), defaults: true } }, []).timer,
  cardWords({ ...card("Q2@1"), ...guard, guard: { expires: at(42.5), defaults: false } }, []).timer,
  cardWords({ ...card("Q3@1"), ...guard, guard: { expires: at(-1), defaults: true } }, []).timer,
  cardWords({ ...card("Q4@1"), ...guard, guard: { expires: at(-1), defaults: false } }, []).timer,
], [
  "defaults to Allow in 42 min, if it still reads private or local",
  "waits for you: a Deny in 42 min",
  "past its deadline: it defaults to Allow if it still reads private or local",
  "past its deadline: it counts as a Deny",
], "guard timers");
// Its Deny is taken whatever the live check says; its Allow only on a fresh card.
const stale = { ...card("Q5@1"), ...guard, status: "stale", reasons: ["expired"], guard: { expires: at(-1), defaults: true } };
eq([takes(stale, "Deny"), takes(stale, "Allow"), takes({ ...stale, status: "fresh", guard: { expires: at(9), defaults: true } }, "Allow")],
  [true, false, true], "a guard card's Deny and Allow");
// On the panel: Allow on the stale card records nothing, Deny is sent.
setup({ terminals: [shep], exec: panelExec({ ...PANEL_VIEW, cards: [stale] }) });
const d = copy("decisions");
await tick();
settle(d);
press(d, "down", "1", "enter");
await tick();
eq(answers(), [], "Allow on a stale guard card");
press(d, "2", "enter");
await tick();
eq(answers().map((a) => a.choice), ["Deny"], "Deny on a stale guard card");
EOF
}

@test "o or OK records the person's OK on a fresh default only, and a default alone counts in the header" {
  mod_case <<'EOF'
const plan = { kind: "planning", prompt: "Which desk first?", options: ["auth", "search"], change: null,
  recommendation: { choice: "auth", why: "it unblocks search" }, deadline: "2026-11-14T20:30:00.000Z" };
const view = { ...PANEL_VIEW, cards: [
  card("Q1@1", { ...plan, defaulted: { choice: "auth", at: "2026-11-14T20:31:00.000Z" } }),
  card("Q2@1", { ...plan, defaulted: { choice: "auth", at: "2026-11-14T20:31:00.000Z" }, status: "stale", reasons: ["head changed"] }),
  card("Q3@1", { deadline: null, defaulted: null }),
] };
setup({ terminals: [shep], exec: panelExec(view) });
const d = copy("decisions");
await tick();
settle(d);
// o on the fresh default records an OK, with no choice; Enter and the number keys pick nothing on it.
press(d, "down", "2", "enter", "o");
await tick();
eq(answers().map(({ requestId, ...a }) => a), [{ token: "Q1@1", outcome: "ok", source: "panel picker" }], "the OK");
// A stale default says why and takes no OK; o on a card that did not default records nothing.
globalThis.herdr.execs = [];
press(d, "down", "o", "down", "o");
await tick();
eq(answers(), [], "an OK on a stale default or a pending card");
els.length = 0;
d.render(cx);
if (!texts().some((x) => x.endsWith("Changed since: new commits. Nothing to confirm: OK and Reverse need it unchanged. Close leaves it Shep's default.")))
  fail(`stale default: ${JSON.stringify(texts())}`);
if (els.find((e) => e.id === "decision-ok-Q2@1")?.click) fail("a stale default's OK must not click");
// The OK button records the same as o.
els.find((e) => e.id === "decision-ok-Q1@1").click(null, cx);
await tick();
eq(answers().map((a) => [a.token, a.outcome]), [["Q1@1", "ok"]], "the button's OK");
// With only defaults left, the header still counts them.
setup({ terminals: [shep], exec: panelExec({ ...view, cards: view.cards.slice(0, 2) }) });
const h = copy("header");
await tick();
els.length = 0;
h.render(cx);
if (!texts().includes("Decisions 2 defaulted")) fail(`header: ${JSON.stringify(texts())}`);
EOF
}

@test "r reverses a fresh default, to the picked choice or none; a reversed card waits on Shep and is not counted" {
  mod_case <<'EOF'
const plan = { kind: "planning", prompt: "Which desk first?", options: ["auth", "search"], change: null,
  recommendation: { choice: "auth", why: "it unblocks search" }, deadline: "2026-11-14T20:30:00.000Z" };
const defaulted = { choice: "auth", at: "2026-11-14T20:31:00.000Z" };
const view = { ...PANEL_VIEW, cards: [
  card("Q1@1", { ...plan, defaulted }),
  card("Q2@1", { ...plan, defaulted, status: "stale", reasons: ["head changed"] }),
  card("Q3@1", { ...plan, defaulted, reversed: { choice: "search", at: "2026-11-14T20:40:00.000Z" } }),
] };
setup({ terminals: [shep], exec: panelExec(view) });
const d = copy("decisions");
const h = copy("header");
await tick();
settle(d);
// On the default's own choice, r reverses with no other choice; on another, to it.
press(d, "down", "r");
await tick();
press(d, "2");
els.length = 0;
d.render(cx);
if (!texts().includes("Reverse to search")) fail(`reverse button: ${JSON.stringify(texts())}`);
press(d, "r");
await tick();
eq(answers().map(({ requestId, ...a }) => a), [
  { token: "Q1@1", outcome: "reversed", source: "panel picker" },
  { token: "Q1@1", outcome: "reversed", choice: "search", source: "panel picker" },
], "the reverses");
// A stale default and a reversed one take no Reverse or OK.
globalThis.herdr.execs = [];
press(d, "down", "r", "o", "down", "1", "r", "o");
await tick();
eq(answers(), [], "a Reverse on a stale or reversed card");
els.length = 0;
d.render(cx);
const all = texts();
if (!all.includes("reversed")) fail(`no reversed word: ${JSON.stringify(all)}`);
if (!all.includes("You reversed its default, auth, to search. Shep undoes what it did on it; the card leaves once Shep has."))
  fail(`reversed line: ${JSON.stringify(all)}`);
eq(els.filter((e) => e.id?.includes("Q3@1") && !["decision-Q3@1", "decision-head-Q3@1"].includes(e.id)).map((e) => e.id), ["decision-discuss-Q3@1", "decision-close-Q3@1"], "reversed card controls");
// The header counts the two defaults still waiting on you, not the reversed one.
els.length = 0;
h.render(cx);
if (!texts().includes("Decisions 2 defaulted")) fail(`header: ${JSON.stringify(texts())}`);
EOF
}

@test "x or Close takes any card off the panel, whatever its state, except a land card whose chain runs" {
  mod_case <<'EOF'
const plan = { kind: "action", prompt: "Commit it?", options: ["Commit it", "Not yet"], change: null,
  recommendation: { choice: "Commit it", why: "tests pass" }, deadline: "2026-11-14T20:30:00.000Z" };
const defaulted = { choice: "Commit it", at: "2026-11-14T20:31:00.000Z" };
const view = { ...PANEL_VIEW, cards: [
  card("Q1@1", { ...plan, defaulted, status: "stale", reasons: ["branch changed", "head changed"] }),
  card("Q2@1", { ...plan, defaulted, status: "unavailable", reasons: ["policy unavailable; not checked"] }),
  card("Q3@1", { ...plan, defaulted, reversed: { choice: null, at: "2026-11-14T20:40:00.000Z" } }),
  card("Q4@1", { deadline: null, defaulted: null }),
  card("Q5@1", { deadline: null, defaulted: null, status: "stale", reasons: ["head changed"] }),
  card("Q6@1", { ...plan, defaulted }),
  card("Q7@1", { kind: "land", deadline: null, defaulted: null, landing: { step: "ci", detail: null, at: null } }),
] };
setup({ terminals: [shep], exec: panelExec(view) });
const d = copy("decisions");
await tick();
settle(d);
els.length = 0;
d.render(cx);
// The default its own commit moved says there is nothing to confirm, and Close is what clicks.
if (!texts().some((x) => x.endsWith("Changed since: the branch, new commits. Nothing to confirm: OK and Reverse need it unchanged. Close leaves it Shep's default.")))
  fail(`stale default: ${JSON.stringify(texts())}`);
eq(clicks().filter((id) => id.includes("Q1@1")), ["decision-discuss-Q1@1", "decision-close-Q1@1"], "stale default controls");
if (els.find((e) => e.id === "decision-close-Q7@1")) fail("a land card whose chain runs has no Close");
// x on each card: all but the landing one are closed.
press(d, "down", "x", ...Array(6).fill(["down", "x"]).flat());
await tick();
eq(answers().map(({ requestId, ...a }) => a),
  ["Q1@1", "Q2@1", "Q3@1", "Q4@1", "Q5@1", "Q6@1"].map((token) => ({ token, outcome: "closed", source: "panel picker" })),
  "the closes");
// The button records the same as x.
globalThis.herdr.execs = [];
els.length = 0;
d.render(cx);
els.find((e) => e.id === "decision-close-Q4@1").click(null, cx);
await tick();
eq(answers().map((a) => [a.token, a.outcome]), [["Q4@1", "closed"]], "the button's Close");
EOF
}

@test "a stale card offers Ask again beside Close, which sends Shep a reask and answers nothing" {
  mod_case <<'EOF'
const stale = { status: "stale", reasons: ["base changed"], deadline: null, defaulted: null };
const view = { ...PANEL_VIEW, cards: [
  card("Q1@1", stale),
  card("Q2@1", { ...stale, kind: "planning" }),
  card("Q3@1", { deadline: null, defaulted: null }),
  card("Q4@1", { ...stale, defaulted: { choice: "LGTM", at: "2026-11-14T20:31:00.000Z" } }),
  card("Q5@1", { ...stale, kind: "guard", options: ["Allow", "Deny"], guard: { expires: "2026-11-14T22:00:00.000Z", defaults: false } }),
  card("Q6@1", { ...stale, kind: "land", options: ["Ship it", "Not yet"] }),
  card("Q7@1", { ...stale, status: "unavailable", reasons: ["policy unavailable; not checked"] }),
] };
setup({ terminals: [shep], exec: panelExec(view) });
const d = copy("decisions");
await tick();
settle(d);
els.length = 0;
d.render(cx);
// Ask again sits next to Close on a pending stale card Shep revises in place, and on no other:
// not fresh or unknown, not a default, not a guard or land card.
const ids = els.filter((e) => /^decision-(reask|close)-/.test(e.id ?? "")).map((e) => e.id);
eq(ids.filter((id) => id.startsWith("decision-reask-")), ["decision-reask-Q1@1", "decision-reask-Q2@1"], "Ask again buttons");
eq(ids.indexOf("decision-reask-Q1@1") + 1, ids.indexOf("decision-close-Q1@1"), "Ask again beside Close");
// The click sends the reask through the answer op, with no choice, and says it answered nothing.
els.find((e) => e.id === "decision-reask-Q1@1").click(null, cx);
for (let i = 0; i < 5; i++) await tick();
eq(answers().map(({ requestId, ...a }) => a), [{ token: "Q1@1", outcome: "reask", source: "panel picker" }], "the button's Ask again");
els.length = 0;
d.render(cx);
if (!texts().includes("Shep was asked to refresh the card and ask again; this answered nothing."))
  fail(`no note after Ask again: ${JSON.stringify(texts())}`);
// a on the keys does the same, and only on the cards that offer it.
globalThis.herdr.execs = [];
press(d, "down", "a", ...Array(6).fill(["down", "a"]).flat());
await tick();
eq(answers().map((a) => [a.token, a.outcome]), [["Q1@1", "reask"], ["Q2@1", "reask"]], "a on each card");
// A refusal from the backend's live check says why, and no note claims Shep was asked.
setup({ terminals: [shep], exec: panelExec(view, { accepted: false, reason: "it is fresh: only a stale card is asked again" }) });
const d2 = copy("decisions");
await tick();
settle(d2);
press(d2, "down", "a");
for (let i = 0; i < 5; i++) await tick();
els.length = 0;
d2.render(cx);
const all = texts();
if (!all.includes("Not recorded: it is fresh: only a stale card is asked again.") || all.some((x) => x.startsWith("Shep was asked")))
  fail(`refused Ask again: ${JSON.stringify(all)}`);
EOF
}

@test "a card Shep was asked again says it is refreshing, and a second Ask again says it is already asked" {
  mod_case <<'EOF'
const refreshing = { since: "2026-11-14T20:31:00.000Z", onto: "677f99f4a1b2c3d4e5f60718293a4b5c6d7e8f90" };
const view = { ...PANEL_VIEW, cards: [
  card("Q1@1", { status: "stale", reasons: ["base changed"], deadline: null, defaulted: null, refreshing }),
] };
const w = cardWords(view.cards[0], []);
eq(w.word, "refreshing", "its state");
if (!/^Changed since Shep asked: the base\. You asked again at (2026-11-14 )?\d\d:\d\d: Shep is refreshing it, with the desk rebasing onto 677f99f, then revises or withdraws this card\.$/.test(w.why))
  fail(`refreshing why: ${w.why}`);
setup({ terminals: [shep], exec: panelExec(view, { accepted: false, reason: "already asked again: Shep is refreshing it" }) });
const d = copy("decisions");
await tick();
settle(d);
els.length = 0;
d.render(cx);
if (!texts().includes("Asked again")) fail(`no Asked again button: ${JSON.stringify(texts())}`);
// A second press still reaches the backend, which says it is already asked.
els.find((e) => e.id === "decision-reask-Q1@1").click(null, cx);
for (let i = 0; i < 5; i++) await tick();
eq(answers().map((a) => [a.token, a.outcome]), [["Q1@1", "reask"]], "the second press");
els.length = 0;
d.render(cx);
const all = texts();
if (!all.includes("Not recorded: already asked again: Shep is refreshing it.") || all.some((x) => x.startsWith("Shep was asked")))
  fail(`second Ask again: ${JSON.stringify(all)}`);
EOF
}

@test "a new decision changes the header's count and nothing else" {
  mod_case <<'EOF'
// Data never moves the view, the panel, or the keyboard: only the count changes.
setup({ terminals: [shep], exec: panelExec({ ...PANEL_VIEW, cards: PANEL_VIEW.cards.slice(0, 1) }) });
const h = copy("header");
await tick();
els.length = 0;
h.render(cx);
if (!texts().includes("Decisions 1")) fail(`header: ${JSON.stringify(texts())}`);
globalThis.herdr.exec = panelExec(PANEL_VIEW);
await loadDecisions();
els.length = 0;
h.render(cx);
if (!texts().includes("Decisions 3")) fail(`header after a new decision: ${JSON.stringify(texts())}`);
eq(globalThis.herdr.calls, [], "commands run by a data change");
if (!find(globalThis.herdr.layout, "shep-decisions")?.hidden) fail("the panel must start hidden");
EOF
}

@test "focus follows the mouse into Shep's block: on entering it, or on a move there while a pane has the keyboard, never over a panel left of it" {
  mod_case <<'EOF'
let active = true;
globalThis.window = { is_window_active: () => active };
const CONFIG = "/home/me/.config/bercail/config.toml";
// The Shep view with Shep's block shown, and the header copy, once it read config.toml.
async function header(text, focus) {
  setup({ terminals: [shep], exec: panelExec(PANEL_VIEW), files: text ? { [CONFIG]: text } : {}, focused: focus });
  const stack = find(globalThis.herdr.layout, "shep-stack");
  stack.children.push({ id: "shep-t9", type: "block", content: { terminal: "t9" } });
  stack.active = "shep-t9";
  const h = copy("header");
  await tick();
  return h;
}
// The header block's bounds, as Herdr reports them with every pointer move in the window.
const head = { x: 8, y: 8, width: 1000, height: 32 };
const moveOver = (h, x, y, extra = {}) => {
  globalThis.herdr.calls = [];
  els.length = 0;
  h.render(cx);
  els.find((e) => e.id === "shep-head").windowMove({ position: { x, y }, bounds: head, ...extra }, cx);
  return calls("pane.focus").map(([, a]) => a.terminal).join(" ") || "none";
};
const h = await header("[layout]\nfocus_follows_mouse = true\n", f({ terminal: "t9" }));
const move = (x, y, extra) => moveOver(h, x, y, extra);
// Entering takes the keyboard back even while Herdr reports Shep focused (the Decisions panel had it).
eq(move(100, 300), "t9", "entering Shep's block");
eq(move(120, 320), "none", "a move within it, Shep focused");
globalThis.herdr.focused = f({ pane: "p1", terminal: "t1" });
eq(move(130, 330), "t9", "a move within it while a pane has the keyboard");
eq(move(130, 330), "none", "a still pointer");
eq(move(100, 20), "none", "the header itself");
eq(move(100, 300), "t9", "entering again");
eq(move(1200, 300), "none", "beside the column");
eq(move(110, 310, { pressed_button: "left" }), "none", "a drag");
active = false;
eq(move(140, 340), "none", "another app active");
active = true;

// A panel in the column left of Shep's block: nothing until it says where it ends, then only right of it.
const panel = (role, bounds) => {
  const p = copy(role);
  els.length = 0;
  p.render(cx);
  els.find((e) => e.id === `${role}-root`).windowMove({ position: { x: 100, y: 600 }, bounds }, cx);
};
find(globalThis.herdr.layout, "shep-side").hidden = false;
find(globalThis.herdr.layout, "shep-decisions").hidden = false;
eq(move(600, 300), "none", "a shown panel that has not said where it ends");
panel("decisions", { x: 9, y: 41, width: 400, height: 380 });
eq(move(300, 300), "none", "over the panel");
eq(move(600, 300), "t9", "right of the panel");
find(globalThis.herdr.layout, "shep-routines").hidden = false;
eq(move(300, 600), "none", "over a second panel that has not said where it ends");
eq(move(600, 600), "none", "right of it");
panel("routines", { x: 9, y: 422, width: 400, height: 389 });
eq(move(300, 610), "none", "over the second panel");
eq(move(600, 610), "t9", "right of both panels");
// The panels' column hidden: they take no room, whatever their own blocks say.
find(globalThis.herdr.layout, "shep-side").hidden = true;
eq(move(100, 300), "t9", "where the panels were");
find(globalThis.herdr.layout, "shep-side").hidden = false;

find(globalThis.herdr.layout, "shep-stack").active = "shep-empty";
eq(move(300, 650), "none", "out over the panel");
eq(move(600, 300), "none", "the stack not showing Shep");
EOF
}

@test "focus does not follow the mouse into Shep's block without [layout] focus_follows_mouse = true" {
  local text
  # One process each: every copy shares the config.toml the first one read.
  for text in "" $'[layout]\nfocus_follows_mouse = false\n' $'[policy."~/w"]\nrules = """\n[layout]\nfocus_follows_mouse = true\n"""\n' \
    $'# Policy strings use """.\n[policy."~/w"]\nrules = """\n[layout]\nfocus_follows_mouse = true\n"""\n'; do
    CONFIG_TEXT="$text" mod_case <<'EOF' || fail "config: $text"
globalThis.window = { is_window_active: () => true };
const text = process.env.CONFIG_TEXT;
setup({ terminals: [shep], exec: panelExec(PANEL_VIEW), files: text ? { "/home/me/.config/bercail/config.toml": text } : {},
  focused: f({ pane: "p1", terminal: "t1" }) });
const stack = find(globalThis.herdr.layout, "shep-stack");
stack.children.push({ id: "shep-t9", type: "block", content: { terminal: "t9" } });
stack.active = "shep-t9";
const h = copy("header");
await tick();
els.length = 0;
h.render(cx);
els.find((e) => e.id === "shep-head").windowMove({ position: { x: 100, y: 300 }, bounds: { x: 8, y: 8, width: 1000, height: 32 } }, cx);
eq(calls("pane.focus"), [], "a move into Shep's block");
EOF
  done
}

@test "the header's Decisions toggle shows and hides the panel on a click" {
  mod_case <<'EOF'
setup({ terminals: [shep], exec: panelExec(PANEL_VIEW) });
const h = copy("header");
await tick();
const toggle = () => {
  els.length = 0;
  h.render(cx);
  return els.find((e) => e.id === "shep-decisions-toggle");
};
let stopped = false;
toggle()["on_mouse_down:left"](null, { stop_propagation: () => (stopped = true) });
if (!stopped) fail("a press on the toggle must not drag the window");
toggle().click();
if (find(globalThis.herdr.layout, "shep-decisions").hidden) fail("a click must show the panel");
toggle().click();
if (!find(globalThis.herdr.layout, "shep-decisions").hidden) fail("a second click must hide it");
eq(globalThis.herdr.calls.map(([n, a]) => `${n} ${a.id}`),
  ["layout.show shep-decisions", "layout.show shep-side", "layout.hide shep-decisions", "layout.hide shep-side"], "toggle commands");
EOF
}

@test "Decisions and Routines share a column left of Shep's terminal, shown with the first panel and hidden with the last" {
  mod_case <<'EOF'
const body = find(shipped, "shep-body");
eq([body?.type, ...(body?.children ?? []).map((c) => c.id)], ["row", "shep-side", "shep-stack"], "Shep's body: the panels' column, then Shep");
const side = find(shipped, "shep-side");
eq([side.type, side.hidden, ...side.children.map((c) => `${c.id} ${c.hidden}`)],
  ["column", true, "shep-decisions true", "shep-routines true"], "the panels' column");
if (!(side.min >= 280) || "px" in side.size) fail(`the column takes a share of the width, with a min that keeps cards readable: ${JSON.stringify(side)}`);
setup({ terminals: [shep], exec: panelExec(PANEL_VIEW) });
const h = copy("header");
await tick();
const click = (id) => {
  els.length = 0;
  h.render(cx);
  els.find((e) => e.id === `shep-${id}-toggle`).click();
};
const shown = () => ["shep-side", "shep-decisions", "shep-routines"].filter((id) => !find(globalThis.herdr.layout, id).hidden).join(" ");
click("decisions");
eq(shown(), "shep-side shep-decisions", "Decisions shown");
click("routines");
eq(shown(), "shep-side shep-decisions shep-routines", "both shown");
click("decisions");
eq(shown(), "shep-side shep-routines", "Routines left");
click("routines");
eq(shown(), "", "neither: Shep takes the full width");
// A panel left shown in a hidden column (an install that showed it under Shep) counts as hidden:
// one click on its toggle shows it, and a click on the other toggle shows only that one.
find(globalThis.herdr.layout, "shep-routines").hidden = false;
click("routines");
eq(shown(), "shep-side shep-routines", "one click shows it");
click("routines");
find(globalThis.herdr.layout, "shep-routines").hidden = false;
click("decisions");
eq(shown(), "shep-side shep-decisions", "the other toggle shows only its panel");
EOF
}

@test "Discuss opens the question's branch in a dialog; closing it ends the branch and tells Shep" {
  mod_case <<'EOF'
setup({ terminals: [shep], exec: panelExec(PANEL_VIEW) });
const d = copy("decisions");
await tick();
settle(d);
globalThis.herdr.execs = [];
els.length = 0;
d.render(cx);
els.find((e) => e.id === "decision-discuss-Q2@3").click(null, cx);
for (let i = 0; i < 5; i++) await tick();
const run = globalThis.herdr.execs.find((e) => e[0] === "hc");
eq(run.slice(1, 16), ["run", "--bg", "--json", "--no-parent", "--no-notify", "--rm", "--name", "shep-discuss-q2-3",
  "--cwd", "/home/me", "--label", "bercail.role=shep-discuss", "--label", "bercail.question=Q2@3", "bash"], "the branch's terminal");
if (!/exec bercail shep discuss "\$1"$/.test(run[17]) || run[19] !== "Q2@3") fail(`Discuss ran ${run.slice(16)}`);
const [, dialog] = calls("openOverlay")[0];
eq([dialog.kind, dialog.modal], ["dialog", true], "a dialog a click beside it does not close");
const [bar, term] = dialog.layout.children;
eq(term.content, { terminal: "t30" }, "the dialog shows the branch's terminal");
eq([bar.content.props.role, bar.content.props.token, bar.content.props.terminal], ["discuss", "Q2@3", "t30"], "bar");
// A branch still running is reopened, not started twice.
globalThis.herdr.terminals = [shep, { address: "t31", state: "live", labels: { "bercail.role": "shep-discuss", "bercail.question": "Q2@3" } }];
globalThis.herdr.execs = [];
els.length = 0;
d.render(cx);
els.find((e) => e.id === "decision-discuss-Q2@3").click(null, cx);
for (let i = 0; i < 5; i++) await tick();
if (globalThis.herdr.execs.some((e) => e[1] === "run")) fail("a second branch started");
eq(calls("openOverlay")[1][1].layout.children[1].content, { terminal: "t31" }, "reopened on the running branch");
// The bar: ✕ closes the dialog; the close ends the branch's Pi, tells Shep, and the keyboard goes back.
globalThis.herdr.props = { ...bar.content.props, overlay: "o9" };
const b = new Shep();
b.init({}, cx);
els.length = 0;
b.render(cx);
if (!texts().includes("Discuss") || !texts().includes("LGTM to land it?")) fail(`bar: ${JSON.stringify(texts())}`);
els.find((e) => e.id === "discuss-close").click();
eq(calls("closeOverlay").at(-1), ["closeOverlay", "o9"], "✕ closes the dialog");
globalThis.herdr.execs = [];
globalThis.herdr.calls = [];
await b.close();
eq(globalThis.herdr.execs[0].slice(0, 3), ["hc", "kill", "t30"], "the branch's Pi ends");
const told = globalThis.herdr.execs.find((e) => /question closed/.test(e[2] ?? ""));
eq(told?.slice(3), ["bercail-shep", "Q2@3", bar.content.props.opening], "Shep is told of this close");
if (!/^[A-Za-z0-9_-]+$/.test(bar.content.props.opening)) fail(`opening ${bar.content.props.opening}`);
eq(calls("pane.focus"), [["pane.focus", { pane: "p1" }]], "the keyboard goes back");
EOF
}

@test "the panel keeps reloading after Discuss closes, and Shep is told while the branch's Pi still runs" {
  mod_case <<'EOF'
// Herdr drops a dialog's copy as it closes: a call that copy started may never settle
// (hanging). Seen in Herdr 0.1.18: a load started there stayed in flight, so no later load ran.
setup({ terminals: [shep] });
find(globalThis.herdr.layout, "shep-side").hidden = false;
find(globalThis.herdr.layout, "shep-decisions").hidden = false;
let hanging = null;
const serve = panelExec(PANEL_VIEW);
globalThis.herdr.exec = (cmd, args) => (hanging?.(cmd, args) ? new Promise(() => {}) : serve(cmd, args));
copy("decisions");
for (let i = 0; i < 5; i++) await tick();
const panels = () => globalThis.herdr.execs.filter((e) => /question panel/.test(e[2] ?? "")).length;
const bar = (token) => {
  globalThis.herdr.props = { role: "discuss", terminal: "t30", token, opening: "o1", back: { pane: "p1" }, overlay: "o9" };
  const b = new Shep();
  b.init({}, cx);
  return b;
};
const told = (token) => globalThis.herdr.execs.some((e) => /question closed/.test(e[2] ?? "") && e[4] === token);
// Its Pi ended after /pick: hc kill and the close answer at once, and a load it starts hangs.
const b1 = bar("Q1@1");
hanging = (_cmd, args) => /question panel/.test(args[1]);
b1.close();
for (let i = 0; i < 5; i++) await tick();
hanging = null;
if (!told("Q1@1")) fail("Shep was not told of the close");
const before = panels();
for (const f of globalThis.herdr.timers) f(cx); // the panel's own 30-second look
for (let i = 0; i < 5; i++) await tick();
if (panels() <= before) fail("the panel stopped reloading after Discuss closed");
// ✕ while its Pi still runs: hc kill hangs too, and Shep is still told.
const b2 = bar("Q2@3");
hanging = () => true;
b2.close();
for (let i = 0; i < 5; i++) await tick();
hanging = null;
if (!told("Q2@3")) fail("Shep was not told of the close while the branch's Pi ran");
EOF
}

@test "no scripted command (keys.json, the palette, herdr-app do) answers or opens the Decisions panel" {
  mod_case <<'EOF'
// keys.json, the palette, herdr-app do and toasts all arrive through nextCommand. The nav
// copy takes them; none, made up or real, runs a question command or opens the panel.
setup({ terminals: [shep], exec: panelExec(PANEL_VIEW) });
let waits = 0;
globalThis.herdr.nextCommand = () => (waits++, new Promise(() => {}));
copy("decisions");
copy("header");
if (waits) fail("a Decisions or header copy waits for commands");
globalThis.herdr.props = {};
v = nav();
if (waits !== 1) fail(`the nav copy must wait for commands (${waits})`);
for (let i = 0; i < 5; i++) await tick(); // the copies' first loads
globalThis.herdr.execs = [];
globalThis.herdr.calls = [];
const made = ["answer:Q1@1:LGTM", "decisions", "discuss:Q1@1", "reply:Q1@1 yes", "thread:topic-Q1@1", "desk:discuss"];
for (const c of [...Object.values(keys).filter((a) => a.startsWith("bercail-shep.")).map((a) => a.slice(13)), ...made])
  await v.command(c);
if (globalThis.herdr.execs.some((e) => e.join(" ").includes("question"))) fail(`a command ran ${JSON.stringify(globalThis.herdr.execs)}`);
if (globalThis.herdr.calls.some(([, a]) => a?.id === "shep-decisions")) fail("a command opened the panel");
EOF
}

@test "a ledger change during a load is read by one more load" {
  mod_case <<'EOF'
// A question written while a load runs may not be in what it read: the count must not
// stay behind until some later write.
setup({ terminals: [shep] });
let release;
globalThis.herdr.exec = () => new Promise((r) => (release = () => r({ code: 0, stdout: JSON.stringify({ ...PANEL_VIEW, cards: [] }), stderr: "" })));
const h = copy("header");
for (let i = 0; i < 5; i++) await tick(); // its first load reaches exec
loadDecisions(); // the watch saw questions.json change mid-load
globalThis.herdr.exec = panelExec(PANEL_VIEW);
release();
for (let i = 0; i < 5; i++) await tick();
const loads = globalThis.herdr.execs.filter((e) => /question panel/.test(e[2] ?? "")).length;
if (loads !== 2) fail(`expected two loads, got ${loads}`);
els.length = 0;
h.render(cx);
if (!texts().includes("Decisions 3")) fail(`the count stayed behind: ${JSON.stringify(texts())}`);
EOF
}

@test "with a backend, the Decisions panel reads, answers and discusses on it" {
  mod_case <<'EOF'
// [herdr] backend = "box": Shep's ledger is on box, so the panel and Discuss run there,
// a card finds box's space as box/sp1, and box's state path is never watched here.
setup({
  files: { "/home/me/.config/bercail/config.toml": '[herdr]\nbackend = "box"\n' },
  terminals: [SHEP("box/t9")], exec: panelExec(PANEL_VIEW),
  spaces: [{ id: "sp1", name: "a local space", tabs: [] }, { id: "box/sp1", name: "Guard-empty-secret_Bercail", tabs: [] }],
});
const d = copy("decisions");
for (let i = 0; i < 5; i++) await tick();
settle(d);
const panels = () => globalThis.herdr.execs.filter((e) => /question panel/.test(e[2] ?? ""));
if (!panels().length || panels().some((e) => e.on !== "box")) fail(`panel ran on ${panels().map((e) => e.on)}`);
if ((globalThis.herdr.watched ?? []).length) fail(`watched ${globalThis.herdr.watched} here`);
els.length = 0;
d.render(cx);
if (!texts().includes("Guard-empty-secret_Bercail, 347 lines, high-stakes")) fail(`no box space name: ${JSON.stringify(texts())}`);
// Hidden, the count still follows box's ledger on the timer.
const before = panels().length;
for (const f of globalThis.herdr.timers) f(cx);
for (let i = 0; i < 5; i++) await tick();
if (panels().length !== before + 1) fail("the timer did not look at box's ledger with the panel hidden");
// A pick is recorded where the ledger is. (The timers ran with the panel unfocused, so it
// settles again.)
settle(d);
press(d, "down", "enter");
for (let i = 0; i < 5; i++) await tick();
const answer = globalThis.herdr.execs.find((e) => /question answer/.test(e[2] ?? ""));
if (answer?.on !== "box") fail(`the answer ran on ${answer?.on}`);
// The branch runs on box, in its home; its box address shows here as box/t30.
globalThis.herdr.execs = [];
els.length = 0;
d.render(cx);
els.find((e) => e.id === "decision-discuss-Q1@1").click(null, cx);
for (let i = 0; i < 5; i++) await tick();
const run = globalThis.herdr.execs.find((e) => e[0] === "hc" && e[1] === "run");
if (!run || run.on !== null || run[run.indexOf("--on") + 1] !== "box" || run.includes("--cwd")) fail(`hc run: ${JSON.stringify(run)}`);
const props = calls("openOverlay").at(-1)[1].layout.children[0].content.props;
eq(props.terminal, "box/t30", "the branch's address here");
globalThis.herdr.props = props;
const b = new Shep();
b.init({}, cx);
globalThis.herdr.execs = [];
await b.close();
const closed = globalThis.herdr.execs.find((e) => /question closed/.test(e[2] ?? ""));
if (closed?.on !== "box") fail(`the close was told on ${closed?.on}`);
eq(globalThis.herdr.execs[0].slice(0, 3), ["hc", "kill", "box/t30"], "the branch ends on box");
EOF
}

@test "the Routines panel shows each routine's schedule, state, next and last run, and what its last run found" {
  mod_case <<'EOF'
setup({ exec: routinesExec(ROUTINES_VIEW) });
const r = copy("routines");
for (let i = 0; i < 3; i++) await tick();
els.length = 0;
r.render(cx);
const all = texts();
// As the mod's clock(): HH:MM today, else with its date.
const at = (iso) => {
  const d = new Date(iso), pad = (n) => String(n).padStart(2, "0");
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? time : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
};
for (const want of [
  "Routines", "5 routines · 2 paused · 1 running · 2 invalid", `scheduler ticked ${at("2026-11-24T07:59:00Z")}`,
  "cleanup", "at 07:30", "active", `next ${at("2026-11-24T12:30:00Z")}`,
  `last run ${at("2026-11-24T07:30:04Z")}: emitted, 2 new and 1 changed of 5`,
  "new  x's job is closed", "changed  y's desk is done", "new  w's card is old",
  "my-check", "every 4h", "paused", "paused after 3 failures in a row",
  `last run ${at("2026-11-24T07:30:04Z")}: failed: exit 2: no such repo`,
  "issues", "running, paused", `last run ${at("2026-11-24T07:30:04Z")}: skipped (quiet), 4 found, nothing new or changed`,
  "broken", "invalid", "no run or command",
]) if (!all.includes(want)) fail(`missing "${want}" in ${JSON.stringify(all)}`);
// Only what was new or changed, and a paused routine has no next run.
if (all.some((x) => /^same /.test(x))) fail(`a same finding is listed: ${JSON.stringify(all)}`);
if (all.filter((x) => x.startsWith("next ")).length !== 1) fail(`next runs: ${all.filter((x) => x.startsWith("next "))}`);
// The panel's actions are Show and Ask Shep, on each routine Shep's inbox can name; it never runs a routine.
eq(els.filter((e) => e.click).map((e) => e.id),
  ["routines-show", "routine-ask-cleanup", "routine-ask-my-check", "routine-ask-issues", "routine-ask-broken"], "buttons");
eq(routineWords(ROUTINE("new")).last, "never run", "a routine that never ran");
// Findings from an earlier run than the last are dated; past 3, the rest are counted.
const many = routineWords(ROUTINE("many", { last: RUN("skipped", { id: "later", reason: "quiet", counts: { found: 4, new: 0, changed: 0 } }),
  found: { run: "20261124T073000Z-41", end: "2026-11-24T07:30:04Z", counts: { found: 4, new: 4, changed: 0 },
    findings: ["a", "b", "c", "d"].map((key) => ({ key, title: key, status: "new" })) } }));
eq(routineWords(ROUTINE("old", { found: { run: "r1", end: null, counts: { found: 1, new: 1, changed: 0 },
  findings: [{ key: "a", title: "A", status: "new" }] } })).found, "found in an earlier run", "a run whose line is gone");
eq([many.found, many.findings.length, many.more], [`found ${at("2026-11-24T07:30:04Z")}`, 3,
  "and 1 more: bercail routine show many --run 20261124T073000Z-41"], "older and more findings");
eq(routineWords(ROUTINE("x", { state_error: "cannot read it" })).word, "unreadable", "a state it cannot read");
// A list that fails says why; a stopped scheduler and no routines are said so.
setup({ exec: () => ({ code: 1, stdout: "", stderr: "error: boom" }) });
const bad = copy("routines");
for (let i = 0; i < 3; i++) await tick();
els.length = 0;
bad.render(cx);
if (!texts().includes("Can't read the routines: error: boom")) fail(`no error: ${JSON.stringify(texts())}`);
setup({ exec: routinesExec({ ...ROUTINES_VIEW, loop: { running: false, last_tick: null }, routines: [] }) });
const none = copy("routines");
for (let i = 0; i < 3; i++) await tick();
els.length = 0;
none.render(cx);
for (const want of ["the scheduler is not running: bercail routine start", "No routines. Declare one as [routine.<name>] in ~/.config/bercail/config.toml."])
  if (!texts().includes(want)) fail(`missing "${want}" in ${JSON.stringify(texts())}`);
EOF
}

@test "the header's Routines toggle shows and hides the panel and reads the routines when it opens" {
  mod_case <<'EOF'
const block = find(shipped, "shep-routines");
if (block?.content?.mod !== "bercail-shep" || block.content.props?.role !== "routines" || !block.hidden)
  fail(`shep-routines: ${JSON.stringify(block)}`);
setup({ terminals: [shep], exec: routinesExec(ROUTINES_VIEW) });
const h = copy("header");
await tick();
const toggle = () => {
  els.length = 0;
  h.render(cx);
  return els.find((e) => e.id === "shep-routines-toggle");
};
let stopped = false;
toggle()["on_mouse_down:left"](null, { stop_propagation: () => (stopped = true) });
if (!stopped) fail("a press on the toggle must not drag the window");
const lists = () => globalThis.herdr.execs.filter((e) => /routine list --json/.test(e[2] ?? "")).length;
const before = lists();
toggle().click();
for (let i = 0; i < 3; i++) await tick();
if (find(globalThis.herdr.layout, "shep-routines").hidden) fail("a click must show the panel");
if (lists() !== before + 1) fail(`opening the panel must read the routines: ${before} then ${lists()}`);
toggle().click();
if (!find(globalThis.herdr.layout, "shep-routines").hidden) fail("a second click must hide it");
eq(globalThis.herdr.calls.map(([n, a]) => `${n} ${a.id}`),
  ["layout.show shep-routines", "layout.show shep-side", "layout.hide shep-routines", "layout.hide shep-side"], "toggle commands");
EOF
}

@test "Ask Shep sends the person's words about one routine to bercail routine ask, on the backend, and runs nothing else" {
  mod_case <<'EOF'
setup({ files: { "/home/me/.config/bercail/config.toml": '[herdr]\nbackend = "box"\n' }, exec: routinesExec(ROUTINES_VIEW) });
const r = copy("routines");
for (let i = 0; i < 5; i++) await tick();
const render = () => { els.length = 0; r.render(cx); };
const el = (id) => (render(), els.find((e) => e.id === id));
globalThis.herdr.scrolls = [];
el("routine-ask-my-check").click(null, cx);
render();
// my-check's field is item 2, after its card.
eq(globalThis.herdr.scrolls, [2], "Ask Shep scrolls its field into view");
el("routine-ask-cleanup").click(null, cx);
const field = (render(), els.find((e) => e.input));
if (!field?.input.focused) fail("Ask Shep must open a field with the keyboard in it");
// Nothing to send yet: Send waits for words.
el("routine-send-cleanup").click?.(null, cx);
await tick();
eq(asks().length, 0, "an empty request is not sent");
field.input.set_value("  run it at 08:00 instead ");
field.input.handlers.submit({}, cx);
for (let i = 0; i < 5; i++) await tick();
eq(asks().map((e) => [e.slice(3), e.on]), [[["bercail-shep", "cleanup", "run it at 08:00 instead"], "box"]], "the ask");
if (!/exec bercail routine ask "\$1" <<<"\$2"$/.test(asks()[0][2])) fail(`ask script: ${asks()[0][2]}`);
render();
if (els.some((e) => e.input)) fail("the field must close once sent");
if (!field.input.released) fail("the field's state must be released");
if (!texts().some((x) => /^Sent to Shep at \d\d:\d\d$/.test(x))) fail(`no note: ${JSON.stringify(texts())}`);
// A failed ask keeps the words and says why.
globalThis.herdr.exec = routinesExec(ROUTINES_VIEW, { code: 1, stdout: "", stderr: "error: no Shep inbox yet\n" });
el("routine-ask-my-check").click(null, cx);
const again = (render(), els.find((e) => e.input));
again.input.set_value("resume it");
el("routine-send-my-check").click(null, cx);
for (let i = 0; i < 5; i++) await tick();
render();
if (!texts().includes("Not sent: error: no Shep inbox yet")) fail(`no error: ${JSON.stringify(texts())}`);
if (els.find((e) => e.input)?.input.value() !== "resume it") fail("a failed ask must keep the words");
// Cancel closes the field and sends nothing.
el("routine-cancel-my-check").click(null, cx);
render();
if (els.some((e) => e.input)) fail("Cancel must close the field");
// Nothing but the list and the asks ran: no pause, resume or run.
const ran = globalThis.herdr.execs.filter((e) => e[0] === "bash" && !/routine (list --json|ask)|command -v bercail/.test(e[2] ?? ""));
eq(ran, [], "other commands");
EOF
}

@test "the Routines panel names the routines that need a look, and Show reveals each in turn" {
  mod_case <<'EOF'
setup({ exec: routinesExec(ROUTINES_VIEW) });
const r = copy("routines");
for (let i = 0; i < 3; i++) await tick();
const render = () => { els.length = 0; r.render(cx); };
// The routines read afresh, as the 30 s reload does: every copy shares the list.
const reload = async (routines) => {
  globalThis.herdr.exec = routinesExec({ ...ROUTINES_VIEW, routines });
  copy("routines");
  for (let i = 0; i < 3; i++) await tick();
  render();
};
render();
// A pause after failures and the invalid entries need a look; issues, paused by hand, does not.
if (!texts().includes("Needs a look: my-check, broken and _odd")) fail(`no look line: ${JSON.stringify(texts())}`);
// Its tooltip gives each one's problem, for a column too narrow for the line.
eq(els.find((e) => e.id === "routines-look")?.tooltip, "my-check, paused after 3 failures in a row\nbroken, no run or command\n" +
  "_odd, a name is letters, digits, - and _, at most 64 of them", "the line's tooltip");
const show = () => (render(), els.find((e) => e.id === "routines-show"));
globalThis.herdr.scrolls = [];
for (let i = 0; i < 4; i++) { show().click(null, cx); render(); }
// my-check, broken and _odd are cards 1, 3 and 4 in config order; then my-check again.
eq(globalThis.herdr.scrolls, [1, 3, 4, 1], "Show reveals each in turn");
render();
eq(globalThis.herdr.scrolls.length, 4, "a render without Show scrolls nothing");
// One routine is named with its problem; none, no line and no Show.
const [cleanup, myCheck, issues] = ROUTINES_VIEW.routines;
await reload([cleanup, myCheck, issues]);
if (!texts().includes("Needs a look: my-check, paused after 3 failures in a row")) fail(`one: ${JSON.stringify(texts())}`);
await reload([cleanup, issues]);
if (texts().some((x) => x.startsWith("Needs a look")) || els.some((e) => e.id === "routines-show"))
  fail(`a look line with nothing to look at: ${JSON.stringify(texts())}`);
EOF
}

@test "a reload that changes the routines' states keeps config order and the open Ask Shep field on its card" {
  mod_case <<'EOF'
setup({ exec: routinesExec(ROUTINES_VIEW) });
const r = copy("routines");
for (let i = 0; i < 3; i++) await tick();
const render = () => { els.length = 0; r.render(cx); };
const isCard = (e) => /^routine-/.test(e.id ?? "") && !/^routine-(list|ask-|send-|cancel-)/.test(e.id);
render();
els.find((e) => e.id === "routine-ask-issues").click(null, cx);
// cleanup is paused after failures now and issues fails: neither moves up.
const [cleanup, myCheck, issues, ...rest] = ROUTINES_VIEW.routines;
globalThis.herdr.exec = routinesExec({ ...ROUTINES_VIEW, routines: [
  { ...cleanup, paused: true, failures: 3 }, myCheck, { ...issues, running: false, paused: false, failures: 1 }, ...rest] });
copy("routines");
for (let i = 0; i < 3; i++) await tick();
render();
if (!texts().includes("failed 1 time in a row")) fail(`not reloaded: ${JSON.stringify(texts())}`);
eq(els.filter(isCard).map((e) => e.id),
  ["routine-cleanup", "routine-my-check", "routine-issues", "routine-broken", "routine-_odd"], "order");
const field = els.findIndex((e) => e.input);
eq(els.slice(0, field).findLast(isCard)?.id, "routine-issues", "the field's card");
EOF
}

@test "Esc in Ask Shep's field cancels it and sends nothing" {
  mod_case <<'EOF'
setup({ exec: routinesExec(ROUTINES_VIEW) });
const r = copy("routines");
for (let i = 0; i < 3; i++) await tick();
const render = () => { els.length = 0; r.render(cx); };
render();
els.find((e) => e.id === "routine-ask-cleanup").click(null, cx);
render();
const field = els.find((e) => e.input).input;
field.set_value("run it at 08:00");
// The row around the field hears its keys: a letter is the field's, Esc is Cancel.
let stopped = 0;
const kx = { ...cx, stop_propagation: () => stopped++ };
els.find((e) => e.key)?.key({ key: "a", keystroke: "a" }, kx);
render();
if (!els.some((e) => e.input) || stopped) fail("a letter must stay with the field");
els.find((e) => e.key)?.key({ key: "escape", keystroke: "escape" }, kx);
render();
if (els.some((e) => e.input)) fail("Esc must close the field");
if (!field.released || stopped !== 1) fail(`released ${field.released}, stopped ${stopped}`);
eq(asks().length, 0, "asks");
EOF
}

@test "Esc in Ask Shep's field gives the keyboard to a live Shep, but not while the ask is sending" {
  mod_case <<'EOF'
const esc = (r) => {
  els.length = 0;
  r.render(cx);
  els.find((e) => e.key).key({ key: "escape", keystroke: "escape" }, cx);
};
const open = (r, name) => {
  els.length = 0;
  r.render(cx);
  els.find((e) => e.id === `routine-ask-${name}`).click(null, cx);
};
// No Shep: the field closes and nothing else moves.
setup({ exec: routinesExec(ROUTINES_VIEW) });
let r = copy("routines");
for (let i = 0; i < 3; i++) await tick();
open(r, "cleanup");
esc(r);
eq(calls("pane.focus"), [], "no Shep");
// A live Shep takes the keyboard back.
setup({ exec: routinesExec(ROUTINES_VIEW), terminals: [SHEP("t9")] });
r = copy("routines");
for (let i = 0; i < 3; i++) await tick();
open(r, "cleanup");
esc(r);
eq(calls("pane.focus").map(([, a]) => a), [{ terminal: "t9" }], "Esc gives Shep the keyboard");
// While the ask is on its way the field stays, and so does the keyboard.
open(r, "issues");
els.length = 0;
r.render(cx);
els.find((e) => e.input).input.set_value("pause it");
els.find((e) => e.id === "routine-send-issues").click(null, cx);
esc(r);
eq(calls("pane.focus").length, 1, "Esc while sending");
await tick();
eq(asks().length, 1, "the ask still went");
EOF
}

@test "Cancel, and a Send that closes the field, give the keyboard to a live Shep; a failed Send, or one the person pressed away from, does not" {
  mod_case <<'EOF'
const render = (r) => { els.length = 0; r.render(cx); };
const el = (r, id) => (render(r), els.find((e) => e.id === id));
const open = (r, name, words) => {
  el(r, `routine-ask-${name}`).click(null, cx);
  render(r);
  els.find((e) => e.input).input.set_value(words);
};
const settled = async () => { for (let i = 0; i < 5; i++) await tick(); };
const moves = () => calls("pane.focus").map(([, a]) => a);
// No Shep: Cancel and Send close the field, and nothing else moves.
setup({ exec: routinesExec(ROUTINES_VIEW) });
let r = copy("routines");
await settled();
open(r, "cleanup", "x");
el(r, "routine-cancel-cleanup").click(null, cx);
open(r, "cleanup", "run it at noon");
el(r, "routine-send-cleanup").click(null, cx);
await settled();
eq([asks().length, moves()], [1, []], "no Shep");
// A live Shep takes the keyboard on Cancel, and once a Send lands, by the button or Enter.
setup({ exec: routinesExec(ROUTINES_VIEW), terminals: [SHEP("t9")] });
r = copy("routines");
await settled();
open(r, "cleanup", "x");
el(r, "routine-cancel-cleanup").click(null, cx);
eq(moves(), [{ terminal: "t9" }], "Cancel");
open(r, "cleanup", "run it at noon");
el(r, "routine-send-cleanup").click(null, cx);
eq(moves().length, 1, "Send before it lands");
await settled();
eq(moves().length, 2, "Send once it lands");
open(r, "issues", "pause it");
els.find((e) => e.input).input.handlers.submit({}, cx);
await settled();
eq([asks().length, moves().length], [2, 3], "Enter");
// A failed Send keeps the field, and the keyboard in it.
globalThis.herdr.exec = routinesExec(ROUTINES_VIEW, { code: 1, stdout: "", stderr: "error: no Shep inbox yet\n" });
open(r, "my-check", "resume it");
el(r, "routine-send-my-check").click(null, cx);
await settled();
eq(moves().length, 3, "a failed Send");
// A press outside the field while the ask is on its way (the Decisions panel, say) keeps the
// keyboard where it went. It counts for that send only: the retry, left alone, gives it to Shep.
el(r, "routine-send-my-check").click(null, cx);
els.find((e) => e.downOut).downOut({}, cx);
await settled();
globalThis.herdr.exec = routinesExec(ROUTINES_VIEW);
el(r, "routine-send-my-check").click(null, cx);
await settled();
eq([asks().length, moves().length], [5, 4], "a retry after a failed Send the person pressed away from");
open(r, "cleanup", "run it at one");
el(r, "routine-send-cleanup").click(null, cx);
els.find((e) => e.downOut).downOut({}, cx);
await settled();
eq([asks().length, moves().length], [6, 4], "a Send the person pressed away from");
EOF
}

@test "a reload that grows a card above the open Ask Shep field keeps the field in view, even on a card taller than the list and zoomed; one scrolled away stays away" {
  mod_case <<'EOF'
// Zoomed in: Herdr gives sizes in window px, the scroll in the px a script writes. An invalid
// routine named __proto__ in my-check's place is still a card with a height.
const [cleanup, , ...rest] = ROUTINES_VIEW.routines;
const proto = ROUTINE("__proto__", { schedule: null, errors: ["a name is letters, digits, - and _, at most 64 of them"],
  next_due: null, paused: null, failures: null });
const VIEW = { ...ROUTINES_VIEW, routines: [cleanup, proto, ...rest] };
setup({ exec: routinesExec(VIEW), settings: { zoom: 1.2 } });
const r = copy("routines");
for (let i = 0; i < 3; i++) await tick();
// A frame: Herdr lays out the list's items (the field flush against its card, over the gap),
// the panel renders, then each item hears its height, zoomed.
const H = Object.assign(Object.create(null), { cleanup: 100, issues: 300, field: 40, broken: 60, _odd: 60 });
H.__proto__ = 60;
const names = VIEW.routines.map((x) => x.name);
const withField = ["cleanup", "__proto__", "issues", "field", "broken", "_odd"];
const frame = (items) => {
  Object.assign(L(), { laid: items.map((k) => H[k]), mt: items.map((k) => (k === "field" ? -8 : 0)) });
  els.length = 0;
  r.render(cx);
  for (const e of els.filter((x) => x.resized))
    e.resized({ width: 300, height: 1.2 * H[/^ask-field-/.test(e.id) ? "field" : e.id.slice(8)] }, cx);
};
const reload = async (routines) => {
  globalThis.herdr.exec = routinesExec({ ...VIEW, routines });
  copy("routines");
  for (let i = 0; i < 3; i++) await tick();
  frame(withField);
};
// The field's place in the list: below cleanup, __proto__ and issues' 300 px card.
const fieldShows = () => {
  const top = H.cleanup + H.__proto__ + H.issues + 16;
  return top >= L().y && top + H.field <= L().y + L().view;
};
Object.assign(L(), { y: 0, view: 300 });
frame(names);
els.find((e) => e.id === "routine-ask-issues").click(null, cx);
frame(withField);
// issues' card is taller than the list: Ask Shep shows its field, not its top.
if (!fieldShows()) fail(`Ask Shep left the field out of view at ${L().y}`);
// cleanup fails now, a line taller: the field, in view, stays in view.
H.cleanup = 160;
await reload([{ ...cleanup, failures: 1 }, proto, ...rest]);
if (!fieldShows()) fail(`the grown card pushed the field out of view: scrolled to ${L().y}`);
// Show clicked with the field in view, and a reload lands before the next frame: Show wins.
els.find((e) => e.id === "routines-show").click(null, cx);
await reload([{ ...cleanup, failures: 1 }, proto, ...rest]);
eq([globalThis.herdr.scrolls.at(-1), L().y], [0, 0], "Show to cleanup, the first to need a look");
// The person reads cleanup, the field out of view: a reload, even one that changes the
// routines, leaves them there.
const before = globalThis.herdr.scrolls.length;
await reload([{ ...cleanup, failures: 2 }, proto, ...rest]);
eq([globalThis.herdr.scrolls.length - before, L().y], [0, 0], "a reload with the field scrolled away");
EOF
}

@test "an invalid routine named __proto__ draws as one named otherwise, with no note" {
  mod_case <<'EOF'
const odd = ROUTINES_VIEW.routines.at(-1);
setup({ exec: routinesExec({ ...ROUTINES_VIEW, routines: [{ ...odd, name: "__proto__" }, odd] }) });
const r = copy("routines");
for (let i = 0; i < 3; i++) await tick();
els.length = 0;
r.render(cx);
const at = (name) => els.findIndex((e) => e.id === `routine-${name}`);
eq(at("_odd") - at("__proto__"), els.length - at("_odd"), "elements in __proto__'s card and in _odd's");
EOF
}

@test "the open Ask Shep field's id stays unique beside a routine named field-<the routine>" {
  mod_case <<'EOF'
const [cleanup] = ROUTINES_VIEW.routines;
setup({ exec: routinesExec({ ...ROUTINES_VIEW, routines: [cleanup, ROUTINE("field-cleanup")] }) });
const r = copy("routines");
for (let i = 0; i < 3; i++) await tick();
els.length = 0;
r.render(cx);
els.find((e) => e.id === "routine-ask-cleanup").click(null, cx);
els.length = 0;
r.render(cx);
const ids = els.map((e) => e.id).filter(Boolean);
eq(ids.filter((id, i) => ids.indexOf(id) !== i), [], "ids drawn twice");
EOF
}
