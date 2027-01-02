// The bercail-shep mod (Home, Shep and space views) and bercail-spaces' click, against
// tests/herdr-stub.ts and the shipped layout. Each case loads the mods afresh: Shep's
// module keeps its config, ledger and routines between copies, as in the app.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { type El, type HerdrState, all as under, elementRecord, setHerdr, text } from "./herdr-stub.ts";

const repo = join(import.meta.dirname, "..");
const shipped = JSON.parse(readFileSync(join(repo, "bercail/layouts/bercail.json"), "utf8"));
const keys = JSON.parse(readFileSync(join(repo, "bercail/keys.json"), "utf8"))["layout:bercail"];

let Shep: any, Spaces: any;
let find: any, viewOf: any, stackPlan: any, focusPlan: any, withView: any;
let loadDecisions: any, cardWords: any, briefShown: any, answerable: any, takes: any, routineWords: any;
let herdr: HerdrState;
let v: any;
// Time stands still but for 50 ms per key event, as it passes for a person.
let start: number;
let later: number;
let clock: () => number;
// The window: tall enough for the panel unless a test says otherwise.
let windowWidth: number;
let windowHeight: number;
let windowActive: boolean;

beforeEach(async () => {
  vi.resetModules();
  // @ts-expect-error Herdr loads this mod as plain JavaScript.
  const shepMod = await import("../bercail/mods/bercail-shep/main.js");
  ({
    default: Shep,
    find,
    viewOf,
    stackPlan,
    focusPlan,
    withView,
    loadDecisions,
    cardWords,
    briefShown,
    answerable,
    takes,
    routineWords,
  } = shepMod);
  // @ts-expect-error Herdr loads this mod as plain JavaScript.
  ({ default: Spaces } = await import("../bercail/mods/bercail-spaces/main.js"));
  start = Date.now();
  later = 0;
  clock = () => start + later;
  vi.spyOn(Date, "now").mockImplementation(() => clock());
  windowWidth = 1280;
  windowHeight = 10000;
  windowActive = true;
  vi.stubGlobal("window", {
    is_window_active: () => windowActive,
    viewport_size: () => ({ width: windowWidth, height: windowHeight }),
  });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  // Later copies: the first nav() of the app session already launched. A case that
  // is that first copy calls firstCopy().
  vi.stubGlobal("bercailShep", { launched: true });
  setup();
  expect.hasAssertions();
});
afterEach(() => {
  vi.restoreAllMocks();
});
const firstCopy = () => vi.stubGlobal("bercailShep", undefined);

const calls = (name: string) => herdr.calls.filter(([n]) => n === name);
const tick = () => new Promise((r) => setImmediate(r));
const SHEP = (address: string, state = "live") => ({ address, state, labels: { "bercail.role": "shep" } });
const DESK = (address: string, space: string, issue?: string) => ({
  address,
  state: "live",
  labels: { "bercail.role": "agent", "bercail.space": space, ...(issue && { "bercail.issue": issue }) },
});
function showDesk(terminal: string) {
  const stack = find(herdr.layout, "agent-stack");
  stack.active = `desk-${terminal}`;
  stack.children.push({ id: stack.active, type: "block", content: { terminal } });
}
const SPACES = [
  { id: "s1", tabs: [{ id: "tab1", active: true }] },
  { id: "s2", tabs: [{ id: "tab2", active: true }] },
];
const PANES = [
  { pane: "p1", tab: "tab1", terminal: "t1" },
  { pane: "p2", tab: "tab2", terminal: "t2" },
];
// An element's text children.
const strings = (e: El) => e.kids.filter((k): k is string => typeof k === "string");

// bercail is found; hc run starts.
const okExec = (..._args: any[]) => ({ code: 0, stdout: "", stderr: "" });
// What an hc exec ran (the words after --), and where: the mods run bercail in the core's
// environment.
const coreArgv = (e: any[]) => (e[0] === "hc" && e[1] === "exec" ? e.slice(e.indexOf("--") + 1) : []);
const coreOn = (e: any[]) => (e.includes("--on") ? e[e.indexOf("--on") + 1] : null);
// hc's answer when it can't start a program.
const spawnFailed = (what: string) => ({
  code: 1,
  stdout: "",
  stderr: `{"error":{"kind":"spawn_failed","message":"cannot start ${what}"}}`,
});
// No bercail on the core's PATH (hc can't start it), nor on the one env -S gives (127).
const noBercail = (cmd: string, args: string[] = []) => {
  const [program] = coreArgv([cmd, ...args]);
  if (program === "bercail") return spawnFailed("bercail");
  return { code: program === "/usr/bin/env" ? 127 : 0, stdout: "", stderr: "" };
};
function setup(state: Partial<HerdrState> = {}) {
  herdr = setHerdr({
    layout: withView(structuredClone(shipped), "shep"),
    spaces: SPACES,
    panes: PANES,
    focused: { space: "s1", pane: "p1", terminal: "t1" },
    terminals: [],
    exec: okExec,
    ...state,
  });
}
const cx: any = {
  bind_keys: () => {},
  spawn: (f: any) => f(cx),
  notify: () => {},
  stop_propagation: () => {},
  timer: {
    every: (_ms: number, f: any) => (herdr.timers ??= []).push(f),
    after: (_ms: number, f: () => void) => queueMicrotask(f),
  },
  focus_handle: () => ({ focus: () => (herdr.panelFocused = true), is_focused: () => Boolean(herdr.panelFocused) }),
};
function nav() {
  const v = new Shep();
  v.init({}, cx);
  return v;
}
const runs = () => herdr.execs.filter((e) => e[1] === "run");
const shep = SHEP("t9");
const f = (o: any) => ({ space: "s1", pane: null, terminal: null, ...o });
// Shep's ledger as `bercail shep question panel` prints it: one card fresh, one stale, one unknown.
const card = (token: any, extra = {}) => ({
  token,
  kind: "review",
  prompt: "LGTM to land it?",
  options: ["LGTM", "Not yet"],
  brief: "The guard now blocks empty secrets.",
  recommendation: { choice: "LGTM", why: "tests pass" },
  discussed: false,
  createdAt: "2026-11-14T20:58:00.000Z",
  status: "fresh",
  reasons: [],
  target: { repo: "/w/bercail/.git", topic: `topic-${token}`, worktree: "/w/bercail.guard", space: "sp1" },
  change: { lines: 347, stakes: "low" },
  ...extra,
});
const PANEL_VIEW = {
  state: "/state/shep",
  at: "2026-11-14T21:00:00.000Z",
  cards: [
    card("Q1@1"),
    card("Q2@3", {
      status: "stale",
      reasons: ["stagedTree changed", "base changed"],
      change: { lines: 347, stakes: "high" },
      warnings: ["desk t9 is gone or not live at its recorded address"],
    }),
    card("Q3@1", {
      kind: "planning",
      prompt: "Which job first?",
      options: [],
      change: null,
      target: { repo: "/w/app/.git", topic: "plan", worktree: "/w/app", space: null },
      status: "unavailable",
      reasons: ["policy unavailable; not checked"],
    }),
  ],
};
// What a bercail call ran, as words: "shep question panel", or "" for anything else.
const said = (e: any[]) => {
  const [program, ...args] = coreArgv(e);
  return program === "bercail" ? args.join(" ") : "";
};
// The panel answers with the view; anything else succeeds.
const panelExec =
  (view: any, answer: any = { accepted: true }) =>
  (cmd: any, args: any) =>
    said([cmd, ...args]) === "shep question panel"
      ? { code: 0, stdout: JSON.stringify(view), stderr: "" }
      : said([cmd, ...args]).startsWith("shep question answer ")
        ? { code: 0, stdout: JSON.stringify(answer), stderr: "" }
        : cmd === "hc" && args[0] === "run"
          ? { code: 0, stdout: '{"address":"t30","state":"live"}', stderr: "" }
          : okExec();
// Routines as `bercail routine list --json` prints them: one that emitted, one paused after
// its failures, one running, and a bad entry.
const ROUTINE = (name: any, extra = {}) => ({
  name,
  run: null,
  command: ["~/bin/q"],
  at: null,
  every: "4h",
  schedule: "every 4h",
  errors: [],
  state_error: null,
  paused: false,
  failures: 0,
  running: false,
  next_due: "2026-11-24T12:30:00Z",
  last: null,
  found: null,
  ...extra,
});
const RUN = (outcome: any, extra = {}) => ({
  id: "20261124T073000Z-41",
  due: "2026-11-24T07:30:00Z",
  start: "2026-11-24T07:30:00Z",
  end: "2026-11-24T07:30:04Z",
  outcome,
  reason: null,
  counts: null,
  event: null,
  error: null,
  ...extra,
});
const ROUTINES_VIEW = {
  at: "2026-11-24T08:00:00Z",
  loop: { running: true, last_tick: "2026-11-24T07:59:00Z" },
  routines: [
    ROUTINE("cleanup", {
      run: "cleanup",
      command: null,
      at: "07:30",
      every: null,
      schedule: "at 07:30",
      last: RUN("emitted", { counts: { found: 5, new: 2, changed: 1 } }),
      found: {
        run: "20261124T073000Z-41",
        end: "2026-11-24T07:30:04Z",
        counts: { found: 5, new: 2, changed: 1 },
        findings: [
          { key: "a", title: "x's job is closed", status: "new" },
          { key: "b", title: "y's desk is done", status: "changed" },
          { key: "c", title: "z", status: "same" },
          { key: "d", title: "w's card is old", status: "new" },
          { key: "e", title: "v", status: "same" },
        ],
      },
    }),
    ROUTINE("my-check", { paused: true, failures: 3, last: RUN("failed", { error: "exit 2: no such repo" }) }),
    ROUTINE("issues", {
      running: true,
      paused: true,
      last: RUN("skipped", { reason: "quiet", counts: { found: 4, new: 0, changed: 0 } }),
    }),
    ROUTINE("broken", { schedule: null, errors: ["no run or command"], next_due: null, paused: null, failures: null }),
    ROUTINE("_odd", {
      schedule: null,
      errors: ["a name is letters, digits, - and _, at most 64 of them"],
      next_due: null,
      paused: null,
      failures: null,
    }),
  ],
};
// The routines' list, an ask (ok unless told to fail), else success.
const routinesExec =
  (view: any, ask = { code: 0, stdout: "cleanup: your request is in Shep's inbox\n", stderr: "" }) =>
  (cmd: any, args: any) =>
    said([cmd, ...args]) === "routine list --json"
      ? { code: 0, stdout: JSON.stringify(view), stderr: "" }
      : said([cmd, ...args]).startsWith("routine ask ")
        ? ask
        : okExec();
const asks = () => herdr.execs.filter((e) => said(e).startsWith("routine ask "));
const L = () => (herdr.list ??= { y: 0, view: 1000, heights: {}, laid: [] });
// A frame: the panel renders, then Herdr lays out its cards (100 px each unless the test
// gives a card's height in herdr.list.heights, each title and prompt 40 px) and
// tells each its size, in window px: zoomed by the person's settings.
const draw = (d: any) => {
  herdr.els.length = 0;
  d.render(cx);
  const z = herdr.settings?.zoom ?? 1;
  const body: El = el("home-body");
  if (body) {
    L().laid = body.kids.map((child) => L().heights[elementRecord(child).id!] ?? 100);
    body.kids.forEach((child, i) =>
      elementRecord(child).on.on_size_change?.({ width: 316, height: z * L().laid[i] }, cx),
    );
    for (const button of herdr.els.filter((e) => e.id?.startsWith("home-answer-")))
      button.on.on_size_change?.({ width: 282, height: z * 32 }, cx);
    return;
  }
  const cards = herdr.els.filter((e) => /^decision-Q\d+@\d+$/.test(e.id ?? ""));
  L().laid = cards.map((e) => L().heights[e.id!.slice(9)] ?? 100);
  cards.forEach((e, i) => e.on.on_size_change?.({ width: 300, height: z * L().laid[i] }, cx));
  for (const e of herdr.els.filter((x) => (x.id ?? "").startsWith("decision-head-")))
    e.on.on_size_change?.({ width: 280, height: z * 40 }, cx);
  herdr.els
    .find((e) => e.id === "decisions-root")
    ?.on.on_size_change?.({ width: z * 300, height: z * (L().view + 40) }, cx);
};
const root = (): El => herdr.els.find((e) => e.id === "decisions-root")!;
// Nav takes the keys for Home; the Decisions panel takes its own.
const keyboard = () => (el("home-body") ? under(v.render(cx))[0] : root());
const down = (d: any, k: string, held = false) => {
  later += 50;
  draw(d);
  keyboard().on.on_key_down({ key: k, keystroke: k, is_held: held }, cx);
};
const up = (_d: any, k: string) => {
  later += 50;
  keyboard().on.on_key_up?.({ key: k, keystroke: k }, cx);
};
// The person's first key in the panel, which only settles it (a press may be a repeat of a
// key held elsewhere until the panel has seen one pressed and released).
const settle = (d: any) => press(d, "shift");
// A click in the panel, anywhere: it takes the keyboard. clickOn: a click on one element (its
// press reaches the panel after it, its click comes on the release). leave(): the keyboard
// goes elsewhere.
const clickIn = () => {
  root().on["on_mouse_down:left"]?.({}, cx);
  root().on.on_window_mouse_up?.({}, cx);
};
const clickOn = (id: string) => {
  const e = herdr.els.find((x) => x.id === id)!;
  e.on["on_mouse_down:left"]?.({}, cx);
  root().on["on_mouse_down:left"]?.({}, cx);
  e.on.on_click?.(null, cx);
  root().on.on_window_mouse_up?.({}, cx);
};
const leave = () => (herdr.panelFocused = false);
// The panel's keyboard: keys pressed and released while it holds focus, and the frame after.
const press = (d: any, ...keys: string[]) => {
  for (const k of keys) {
    down(d, k);
    up(d, k);
  }
  draw(d);
};
// What clicks on the cards: their choices and buttons, not a card itself (a click on it chooses it).
const clicks = () => herdr.els.filter((e) => e.on.on_click && !/^decision-Q\d+@\d+$/.test(e.id!)).map((e) => e.id);
const answers = () =>
  herdr.execs.filter((e) => said(e).startsWith("shep question answer ")).map((e) => JSON.parse(coreArgv(e)[4]));
const texts = () => herdr.els.flatMap(strings);
// An element of the last frame by its id, and the tooltip on it.
const el = (id: string) => herdr.els.find((e) => e.id === id);
const tip = (id: string) => el(id)?.styles.tooltip?.[0];
// A card's state line, under its title: its words and its tooltip; null when it has none.
const stateLine = (token: string) => {
  const e = el(`decision-state-${token}`);
  return e ? [strings(e)[0], e.styles.tooltip?.[0]] : null;
};
// A card as it reads, top to bottom; and its title row: the title, then its clock when it has one.
const reads = (token: string) => text(el(`decision-${token}`));
const titleRow = (token: string) => text(el(`decision-head-${token}`).kids[0]);
// A time of day as a card says it, in this machine's time zone: with the date when it is not today.
const hhmm = (iso: string) => {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString()
    ? time
    : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
};
const copy = (role: string) => {
  herdr.props = { role };
  const c = new Shep();
  c.init({}, cx);
  return c;
};
// The Decisions panel for a ledger of these cards: loaded, then drawn once.
const shown = async (cards: any[], state: Partial<HerdrState> = {}) => {
  setup({ terminals: [shep], exec: panelExec({ ...PANEL_VIEW, cards }), ...state });
  const d = copy("decisions");
  await tick();
  herdr.els.length = 0;
  d.render(cx);
  return d;
};

const columns = () => herdr.layout.children.filter((c: any) => !c.hidden && c.type === "column").map((c: any) => c.id);

it("the shipped layout opens on Home alone, with the same live Shep behind it", async () => {
  firstCopy();
  setup({ layout: structuredClone(shipped), terminals: [shep] });
  expect(columns()).toEqual(["home"]);
  v = nav();
  v.render(cx);
  expect(herdr.panelFocused, "Herdr forbids focus during render").toBeFalsy();
  await tick();
  expect(herdr.panelFocused, "Home takes the keyboard").toBe(true);
  expect(find(herdr.layout, "shep-stack").active).toBe("shep-t9");
  expect(calls("pane.focus")).toEqual([]);
  expect(runs()).toEqual([]);
});

it("a retained layout without Home still starts and attaches Shep", async () => {
  firstCopy();
  setup({ terminals: [{ address: "t1", state: "live", labels: {} }] });
  herdr.layout = withView(herdr.layout, "space");
  herdr.layout.children = herdr.layout.children.filter((c: any) => c.id !== "home");
  find(herdr.layout, "sidebar").id = "custom-sidebar";
  v = nav();
  v.sync();
  await tick();
  expect(runs()).toHaveLength(1);
  herdr.terminals.push(shep);
  v.sync();
  expect(find(herdr.layout, "shep-stack").active).toBe("shep-t9");
  for (const next of ["space", "shep"]) {
    await v.command("toggle");
    v.sync();
    expect(viewOf(herdr.layout)).toBe(next);
  }
  expect(calls("pane.focus").at(-1)?.[1]).toEqual({ terminal: "t9" });
  await v.command("review-next");
  expect(calls("bercail-spaces.review-next")).toHaveLength(1);
});

it("launch shows Home and starts Shep once, after the core lists terminals", async () => {
  // Launch: once per app session the space view gives way to Home, and Shep
  // starts once the core lists terminals. A second copy (a mod reload) does neither.
  firstCopy();
  setup({ terminals: [] });
  herdr.layout = withView(structuredClone(shipped), "space");
  v = nav();
  expect(calls("layout.show"), "the view changed before layout() was known").toHaveLength(0);
  v.sync();
  expect(columns(), "launch from a saved space view").toEqual(["home"]);
  await tick();
  expect(runs(), "Shep started before the core listed its terminals").toHaveLength(0);
  herdr.terminals = [{ address: "t1", state: "live", labels: {} }];
  v.sync();
  await tick();
  expect(runs(), "hc runs").toHaveLength(1);
  const argv = runs()[0];
  for (const a of ["--bg", "--no-parent", "--rm", "--name", "bercail-shep", "--label", "bercail.role=shep"]) {
    expect(argv, `hc run lacks ${a}: ${argv}`).toContain(a);
  }
  expect(/--token|--password|--url/.test(argv.join(" ")), "Shep passes credentials").toBeFalsy();
  expect(argv.slice(argv.indexOf("--")), "Shep runs bercail shep run, with no shell").toEqual([
    "--",
    "bercail",
    "shep",
    "run",
  ]);
  herdr.layout = withView(herdr.layout, "space");
  herdr.execs = [];
  v = nav();
  v.sync();
  v.sync();
  await tick();
  expect(viewOf(herdr.layout), "a second copy switches no view").toBe("space");
  expect(runs(), "a second copy starts no Shep").toEqual([]);
});

it("one Shep: a live one is reused, a racing start is quiet, no bercail starts nothing", async () => {
  // Missing bercail starts nothing: neither bercail nor env's PATH finds it (first, as
  // a found bercail is kept). A live Shep is found by its label: no second start. A start
  // that races one the list doesn't show yet (hc: name_taken) is no error.
  for (const [label, state, wantRun, wantNote] of [
    ["missing", { exec: noBercail }, false, false],
    ["live", { terminals: [SHEP("t9")] }, false, false],
    [
      "name_taken",
      {
        exec: (c: any, a: any) =>
          a[0] === "run" ? { code: 1, stdout: "", stderr: '{"error":{"kind":"name_taken"}}' } : okExec(c, a),
      },
      true,
      false,
    ],
  ] as [string, Partial<HerdrState>, boolean, boolean][]) {
    firstCopy();
    setup({ terminals: [{ address: "t1", state: "live", labels: {} }], ...state });
    v = nav();
    v.sync();
    await tick();
    expect(Boolean(runs().length), `${label}: hc run ${JSON.stringify(herdr.execs)}`).toBe(wantRun);
    expect(Boolean(herdr.notes?.length), `${label}: notes ${JSON.stringify(herdr.notes)}`).toBe(wantNote);
  }
});

it("Start Shep runs bercail shep run (Pi), with no runtime choice", async () => {
  // Stopped, the view offers Start Shep alone and says it runs on Pi; it reads no
  // config and passes nothing to bercail shep run. `script` is the launch command,
  // captured here because this case does not share the launch case's process.
  firstCopy();
  setup({ terminals: [{ address: "t1", state: "live", labels: {} }] });
  v = nav();
  v.sync();
  await tick();
  const launched = runs()[0];
  const command = launched.slice(launched.indexOf("--"));
  expect(command, "launch command").toEqual(["--", "bercail", "shep", "run"]);
  firstCopy();
  setup({ terminals: [{ address: "t1", state: "live", labels: {} }], props: { role: "empty" } });
  const empty = new Shep();
  empty.init({}, cx);
  await tick();
  herdr.els.length = 0;
  empty.render(cx);
  expect(
    herdr.els.map((e) => e.id),
    "a runtime choice",
  ).not.toContain("shep-setup");
  expect(texts(), "the stopped view").toContain("Runs Shep on Pi, in its own session.");
  herdr.els.find((e) => e.id === "shep-start").on.on_click(null, cx);
  await tick();
  expect(runs().at(-1)?.slice(-4), "Start Shep's command").toEqual(command);
});

it("with a backend, Shep is looked for and started on it, in its home", async () => {
  // [herdr] backend = "box": hc asks box whether bercail is there and starts Shep there,
  // with no --cwd (hc uses box's home; this computer's home means nothing there). A Shep
  // on this computer is not that one; a live box/ Shep is reused.
  const BOX = { "/home/me/.config/bercail/config.toml": '[herdr]\nbackend = "box" # bercail runs there\n' };
  firstCopy();
  setup({ files: BOX, terminals: [SHEP("t9"), { address: "box/t1", state: "live", labels: {} }] });
  v = nav();
  v.sync();
  for (let i = 0; i < 4; i++) await tick();
  const probe = herdr.execs.find((e) => coreArgv(e)[0] === "bercail");
  expect([coreArgv(probe), coreOn(probe), probe?.on], "bercail is looked for on box, by its core").toEqual([
    ["bercail", "version"],
    "box",
    null,
  ]);
  const argv = runs()[0] ?? [];
  expect(argv[argv.indexOf("--on") + 1], "Shep must start on box").toBe("box");
  expect(argv, "no --cwd from this computer").not.toContain("--cwd");
  firstCopy();
  setup({ files: BOX, terminals: [SHEP("box/t4")] });
  v = nav();
  v.sync();
  for (let i = 0; i < 4; i++) await tick();
  expect(runs(), "box's Shep is live").toHaveLength(0);
});

it("a backend with no bercail, or one that is away, says so in the view, and starts nothing", async () => {
  const BOX = { "/home/me/.config/bercail/config.toml": '[herdr]\nbackend = "box"\n' };
  const away = () => ({
    code: 4,
    stdout: "",
    stderr: '{"error":{"kind":"machine_away","message":"box is unreachable"}}',
  });
  for (const [exec, error] of [
    [noBercail, null],
    [away, "box is unreachable"],
  ] as const) {
    firstCopy();
    setup({ files: BOX, terminals: [], props: { role: "empty" }, exec });
    const empty = new Shep();
    empty.init({}, cx);
    for (let i = 0; i < 4; i++) await tick();
    herdr.els.length = 0;
    empty.render(cx);
    expect(texts(), "the missing view must name box").toContain("bercail is not installed on box");
    expect(texts().includes("box is unreachable"), "the view shows why it could not ask").toBe(Boolean(error));
    expect(runs(), "nothing started").toEqual([]);
  }
});

it("a bercail off the core's PATH starts through env -S, with ~/.local/bin and mise's shims first", async () => {
  // A login shell that never reads ~/.bashrc: bercail is not on the core's PATH, though
  // the app's has it. env finds it on the PATH it is given, there; no shell parses that
  // string. Shep and the panels go where hc run goes, never by the app's PATH.
  const viaEnv = (cmd: string, args: string[]) =>
    coreArgv([cmd, ...args])[0] === "bercail" ? spawnFailed("bercail") : okExec(cmd, args);
  firstCopy();
  setup({ terminals: [{ address: "t1", state: "live", labels: {} }], exec: viaEnv });
  v = nav();
  v.sync();
  for (let i = 0; i < 4; i++) await tick();
  const env = ["/usr/bin/env", "-S", "PATH=${HOME}/.local/bin:${HOME}/.local/share/mise/shims:${PATH}", "bercail"];
  expect(coreArgv(herdr.execs.find((e) => coreArgv(e)[0] === "/usr/bin/env")!), "the probe").toEqual([
    ...env,
    "version",
  ]);
  const argv = runs()[0] ?? [];
  expect(argv.slice(argv.indexOf("--") + 1), "Shep's command").toEqual([...env, "shep", "run"]);
  expect(
    herdr.execs.filter(([cmd]) => cmd !== "hc"),
    "nothing ran by the app's PATH",
  ).toEqual([]);
});

it("a desk on the backend: the keyboard comes back to it, and Show in space finds its space", async () => {
  // box/t5's bercail.space=sp1 is written on box: here its space is box/sp1.
  const DESKBOX = DESK("box/t5", "sp1");
  const SP = [{ id: "box/sp1", name: "far", tabs: [{ id: "box/tab1", active: true }] }];
  setup({
    spaces: SP,
    panes: [{ pane: "box/p1", tab: "box/tab1", terminal: "box/t1" }],
    terminals: [shep, DESKBOX],
    focused: f({ space: "box/sp1", terminal: "box/t5" }),
  });
  showDesk("box/t5");
  herdr.layout = withView(herdr.layout, "space");
  v = nav();
  v.sync();
  v.sync();
  herdr.layout = withView(herdr.layout, "shep");
  herdr.focused = f({ space: "box/sp1", pane: "box/p1" });
  v.sync();
  herdr.layout = withView(herdr.layout, "space");
  herdr.calls = [];
  v.sync();
  expect(calls("pane.focus").at(-1)?.[1], "back on box's desk").toEqual({ terminal: "box/t5" });
  setup({ spaces: SP, terminals: [DESKBOX], props: { role: "modal", terminal: "box/t5", overlay: "o1" } });
  v = nav();
  herdr.els.length = 0;
  v.render(cx);
  const show = herdr.els.find((e) => e.id === "modal-space");
  expect(show, "the desk's dialog has no Show in space").toBeTruthy();
  show.on.on_click();
  expect(calls("space.select")[0]?.[1], "Show in space").toEqual({ id: "box/sp1" });
});

it("a failed start keeps its error under Start Shep when another copy checks for bercail", async () => {
  // hc run refuses; the stopped view says why. A copy that opens later checks for bercail
  // again, which must not wipe that error.
  firstCopy();
  setup({
    terminals: [{ address: "t1", state: "live", labels: {} }],
    props: { role: "empty" },
    exec: (_c, a) => (a[0] === "run" ? { code: 1, stdout: "", stderr: "no room for Shep" } : okExec()),
  });
  const empty = new Shep();
  empty.init({}, cx);
  await tick();
  herdr.els.length = 0;
  empty.render(cx);
  herdr.els.find((e) => e.id === "shep-start").on.on_click(null, cx);
  for (let i = 0; i < 4; i++) await tick();
  new Shep().init({}, cx);
  for (let i = 0; i < 4; i++) await tick();
  herdr.els.length = 0;
  empty.render(cx);
  expect(
    herdr.els.some((e) => strings(e).includes("no room for Shep")),
    "the start's error is gone after another copy checked",
  ).toBeTruthy();
});

it("Shep's block is added once, selected after, dropped when Shep ends", async () => {
  // Shep's block: added once (already shown), selected after, dropped when Shep ends,
  // never added again for the same terminal.
  setup({ terminals: [SHEP("t9")] });
  let added = new Set();
  let tree = structuredClone(shipped);
  let plan = stackPlan(tree, SHEP("t9"), added);
  const stack = (t: any) => find(t, "shep-stack");
  expect(stack(plan.set)?.active, "added, shown").toBe("shep-t9");
  expect(find(plan.set, "shep-t9")?.content?.terminal, "added").toBe("t9");
  added.add(plan.added);
  tree = plan.set;
  expect(
    Object.keys(stackPlan(structuredClone(tree), SHEP("t9"), added)),
    "a shown block must not change again",
  ).toHaveLength(0);
  stack(tree).active = "shep-empty";
  expect(stackPlan(structuredClone(tree), SHEP("t9"), added).select, "a hidden block must be selected").toBe("shep-t9");
  plan = stackPlan(structuredClone(tree), null, added);
  expect(stack(plan.set), "dropped").toMatchObject({ active: "shep-empty", children: [{ id: "shep-empty" }] });
  expect(stack(plan.set).children, "dropped").toHaveLength(1);
  const dropped = structuredClone(shipped);
  expect(
    Object.keys(stackPlan(dropped, SHEP("t9"), added)),
    "a block the app dropped must not be added again",
  ).toHaveLength(0);
  plan = stackPlan(structuredClone(shipped), SHEP("t10"), added);
  expect(find(plan.set, "shep-t10")?.content?.terminal, "a new Shep's block").toBe("t10");
});

it("adding Shep's block keeps a view switch on its way", async () => {
  // A layout.set while a view switch is on its way carries that view.
  setup({ terminals: [SHEP("t9")] });
  v = nav();
  v.show("space");
  herdr.layout = withView(herdr.layout, "shep"); // the switch hasn't landed
  v.sync();
  const [[, set]] = calls("layout.set");
  expect(viewOf(set.layout), "layout.set undid a view switch on its way").toBe("space");
});

it("the keyboard follows the view and comes back where it was", async () => {
  // The keyboard: into Shep in the Shep view (once its block is there); back where it
  // was in the space when the space view comes back, else the shown tab's first pane.
  setup();
  expect(focusPlan("shep", "space", f({ pane: "p1" }), shep, true, null, PANES, SPACES[0]), "into Shep").toEqual({
    terminal: "t9",
  });
  expect(
    focusPlan("shep", "space", f({ pane: "p1" }), shep, false, null, PANES, SPACES[0]),
    "not before its block",
  ).toEqual(null);
  expect(
    focusPlan("shep", "shep", f({ terminal: "t9" }), shep, true, null, PANES, SPACES[0]),
    "already on Shep",
  ).toEqual(null);
  expect(
    focusPlan("space", "shep", f({ terminal: "t9" }), shep, true, { terminal: "t5" }, PANES, SPACES[0]),
    "back to the desk",
  ).toEqual({ terminal: "t5" });
  expect(
    focusPlan("space", "shep", f({ pane: "p1" }), shep, true, { terminal: "t5" }, PANES, SPACES[0]),
    "over the app's own pick",
  ).toEqual({ terminal: "t5" });
  expect(
    focusPlan("space", "shep", f({ terminal: "t9" }), shep, true, { pane: "gone" }, PANES, SPACES[0]),
    "a closed pane",
  ).toEqual({ pane: "p1" });
  expect(
    focusPlan("space", "shep", f({ pane: "p1" }), shep, true, { pane: "p1" }, PANES, SPACES[0]),
    "already there",
  ).toEqual(null);
  expect(
    focusPlan("space", "space", f({ pane: "p1" }), shep, true, { terminal: "t5" }, PANES, SPACES[0]),
    "the person moved it",
  ).toEqual(null);
});

it.each(["agent", "explore"])("a round trip through Shep puts the keyboard back on the space's %s", async (role) => {
  // The nav copy remembers where the keyboard was in each space, desks too, while the
  // space view stays.
  setup({ terminals: [shep, DESK("t5", "s1")], focused: f({ terminal: "t5" }) });
  herdr.terminals[1].labels["bercail.role"] = role;
  showDesk("t5");
  herdr.layout = withView(herdr.layout, "space");
  v = nav();
  v.sync();
  v.sync();
  herdr.layout = withView(herdr.layout, "shep");
  herdr.focused = f({ pane: "p1" }); // the app moved it
  v.sync();
  herdr.layout = withView(herdr.layout, "space");
  herdr.calls = [];
  v.sync();
  expect(calls("pane.focus").at(-1)?.[1], "desk restored after a round trip").toEqual({ terminal: "t5" });
});

it("Ctrl+Shift+H goes Home from a desk or Shep and returns the keyboard to Shep from Home", async () => {
  setup({ terminals: [shep, DESK("t5", "s1")], focused: f({ terminal: "t5" }) });
  herdr.layout = withView(herdr.layout, "space");
  v = nav();
  v.sync();
  const toggle = shepCommand(keys["ctrl-shift-h"]);
  for (const terminal of ["t5", "t9"]) {
    herdr.focused = f({ terminal }); // focused() keeps naming it even when Home takes the keyboard
    leave();
    herdr.calls = [];
    await v.command(toggle);
    v.render(cx);
    await tick();
    expect(columns()).toEqual(["home"]);
    expect(herdr.panelFocused).toBe(true);
    expect(calls("pane.focus")).toEqual([]);
    await v.command(toggle);
    v.sync();
    expect(columns()).toEqual(["shep", "sidebar"]);
    expect(calls("pane.focus")).toEqual([["pane.focus", { terminal: "t9" }]]);
  }
});

function shepCommand(action: string) {
  expect(action).toMatch(/^bercail-shep\./);
  return action.slice("bercail-shep.".length);
}

// Click a rendered control and deliver its command as Herdr does to nextCommand().
async function clickCommand(block: string, id: string) {
  const node = find(herdr.layout, block);
  expect(node?.content?.mod, block).toBe("bercail-shep");
  copy(node.content.props.role).render(cx);
  el(id).on.on_click();
  const [name] = herdr.calls.at(-1)!;
  herdr.send(shepCommand(name));
  await tick();
  v.sync();
}

it.each(["shep", "spaces"])("the sidebar button goes Home and the %s card opens its destination", async (card) => {
  setup({ terminals: [shep, DESK("t5", "s1")], focused: f({ terminal: "t5" }) });
  showDesk("t5");
  herdr.layout = withView(herdr.layout, "space");
  v = nav();
  v.sync();
  v.sync();
  await clickCommand("home-button", "home-row");
  expect(columns()).toEqual(["home"]);
  await clickCommand("home-cards", `home-${card}`);
  if (card === "shep") {
    expect(columns()).toEqual(["shep", "sidebar"]);
    expect(calls("pane.focus")).toEqual([["pane.focus", { terminal: "t9" }]]);
  } else {
    expect(columns()).toEqual(["sidebar", "work"]);
    expect(herdr.calls.slice(-2)).toEqual([
      ["pane.focus", { terminal: "t5" }],
      ["mod.open", { name: "picker" }],
    ]);
  }
});

function stroke(view: any, keystroke: string) {
  const key = keystroke.split("-").at(-1);
  under(view.render(cx))[0].on.on_key_down?.({ key, keystroke }, cx);
}

function homeControl(id: string) {
  draw(copy("home"));
  const button = el(`home-${id}`);
  expect(button?.on.on_click, id).toBeTypeOf("function");
  const stop = vi.fn();
  button.on["on_mouse_down:left"]?.({}, { stop_propagation: stop });
  expect(stop, "pressing a control must not drag the window").toHaveBeenCalledOnce();
  return button;
}

it("Home opens Shep’s board without counting a desk in Needs you or matching another machine or repo", async () => {
  const job = { repo: "/app/.git", project: "/app", issue: "trail:7", title: "On a desk" };
  const other = { ...job, repo: "/fork/.git", project: "/fork", title: "Plan the fork" };
  const group = (machine: string | null, repo: string) => ({
    name: repo,
    repo: JSON.stringify([machine, repo]),
    desks: [{ issue: job.issue, id: "s1", terminal: machine ? "box/t1" : "t1", roles: ["lead"] }],
  });
  const remote = group("box", job.repo);
  setup({
    layout: structuredClone(shipped),
    files: { "/home/me/.config/bercail/config.toml": '[herdr]\nbackend = "box"\n' },
    machines: [{ name: "box", layout: "ready" }],
    shared: { "bercail.desks": [remote, group(null, other.repo)] },
    exec: (cmd, args) =>
      said([cmd, ...args]) === "shep board --json"
        ? { ...okExec(), stdout: JSON.stringify({ jobs: [job, other] }) }
        : panelExec({ cards: [card("Q1@1", { target: job })] })(cmd, args),
  });
  const home = copy("home");
  await tick();
  draw(home);
  expect(texts()).toContain("Without a desk · 1");
  expect(texts()).not.toContain(other.title);
  expect(coreOn(herdr.execs.find((e) => said(e) === "shep board --json")!)).toBe("box");
  el("home-board").on.on_click(null, cx);
  draw(home);
  expect(texts().join(" ")).toContain("trail:7: Plan the fork");
  expect(texts().join(" ")).not.toContain(job.title);
  herdr.shared["bercail.desks"].push(group("box", other.repo));
  draw(home);
  expect(texts()).toContain("No jobs without a desk");
  el("board-back").on.on_click(null, cx);
  draw(home);
  expect(texts()).toContain("Without a desk · 0");
  expect(herdr.calls).toEqual([]);
  expect(herdr.panelFocused).toBeFalsy();
  expect(herdr.execs.every((e) => e[1] === "exec")).toBe(true);
});

it("Home counts a missing folder only against the job Shep matched to that orphaned session", async () => {
  const job = { repo: "/app/.git", project: "/app", issue: "trail:7", title: "Login" };
  const fork = { ...job, repo: "/fork/.git", project: "/fork", title: "Fork" };
  const folder = "/app.gone";
  const orphan = { terminal: "t1", space: "s1", issue: job.issue, folder, project: job.project as string | null };
  const space = { ...SPACES[0], folder };
  setup({
    layout: structuredClone(shipped),
    machines: [{ name: null, layout: "ready" }],
    spaces: [space],
    terminals: [DESK("t1", "s1", job.issue)],
    shared: {},
    exec: (cmd, args, opts) => {
      if (cmd === "git")
        return { code: 128, stdout: "", stderr: `fatal: cannot change to '${opts.cwd}': No such file or directory` };
      if (said([cmd, ...args]) === "shep board --json") {
        return { ...okExec(), stdout: JSON.stringify({ jobs: [job, fork], orphans: [orphan] }) };
      }
      return okExec();
    },
  });
  const home = copy("home");
  const spaces = new Spaces();
  spaces.init({}, cx);
  herdr.timers.forEach((timer: any) => timer(cx));
  await tick();
  spaces.render();
  expect(herdr.execs.some(([cmd]) => cmd === "git")).toBe(true);
  draw(home);
  expect(texts()).toContain("Without a desk · 1");
  el("home-board").on.on_click(null, cx);
  draw(home);
  expect(texts()).toContain("trail:7: Fork");
  expect(texts()).not.toContain("trail:7: Login");
  orphan.project = null;
  later += 30000;
  herdr.timers.forEach((timer: any) => timer(cx));
  await tick();
  draw(home);
  expect(texts()).toContain("trail:7: Login");
  expect(texts()).toContain("trail:7: Fork");
  space.folder = "/app.new";
  spaces.render();
  draw(home);
  expect(texts()).toContain("Jobs unavailable · Checking again soon");
});

it("Home shows unknown on a failed board read or missing desk identity, then refreshes the open board", async () => {
  const job = { repo: "/app/.git", project: "/app", issue: "app-1", title: "Follow up" };
  let result = { ...okExec(), stdout: JSON.stringify({ jobs: [job] }) };
  setup({
    layout: structuredClone(shipped),
    machines: [{ name: null, layout: "ready" }],
    shared: {},
    exec: (cmd, args) => (said([cmd, ...args]) === "shep board --json" ? result : okExec()),
  });
  const home = copy("home");
  await tick();
  const read = () => text(home.render(cx));
  const unknown = "Without a desk · unknown";
  expect(read()).toContain(unknown);
  const group = { repo: null as string | null, desks: [{ issue: job.issue, terminal: "t1", roles: [] }] };
  herdr.shared["bercail.desks"] = [group];
  expect(read()).toContain(unknown);
  group.repo = '[null,"/fork/.git"]';
  expect(read()).toContain("Without a desk · 1");
  const refresh = async (stdout: string, code = 0) => {
    result = { ...okExec(), stdout, code };
    later += 30000;
    herdr.timers.forEach((timer: any) => timer(cx));
    await tick();
  };
  await refresh('{"jobs":[]}', 1);
  expect(read()).toContain(unknown);
  await refresh('{"jobs":[{}]}');
  draw(home);
  expect(texts()).toContain(unknown);
  el("home-board").on.on_click(null, cx);
  expect(read()).toContain("Jobs unavailable · Checking again soon");
  await refresh(JSON.stringify({ jobs: [{ ...job, title: "New plan" }] }));
  expect(read().join(" ")).toContain("app-1: New plan");
  herdr.machines[0].layout = "unavailable";
  expect(read()).toContain("Jobs unavailable · Checking again soon");
  const reads = () => herdr.execs.filter((e) => said(e) === "shep board --json").length;
  const before = reads();
  herdr.layout = withView(herdr.layout, "shep");
  await refresh('{"jobs":[]}');
  expect(reads(), "no reads while Home is hidden").toBe(before);
  herdr.layout = withView(herdr.layout, "home");
  herdr.timers.forEach((timer: any) => timer(cx));
  await tick();
  expect(reads(), "an old count is read again as Home shows").toBe(before + 1);
});

it("Home puts two decisions above live desks without repeating their job or hiding another repo's", async () => {
  const target = { repo: "/app/.git", issue: "app-1" };
  const view = { cards: [card("Q1@1", { target }), card("Q2@1", { target })] };
  const desk = { issue: "app-1", id: "s1", terminal: "t1", title: "Waiting desk", roles: ["lead", "builder"] };
  const groups = [
    { name: "app", repo: '[null,"/app/.git"]', desks: [desk] },
    { name: "fork", repo: '[null,"/fork/.git"]', desks: [{ ...desk, id: "s2", terminal: "t2", title: "Other" }] },
  ];
  setup({ shared: { "bercail.desks": groups }, exec: panelExec(view) });
  const home = copy("home");
  await tick();
  const board = () => text(home.render(cx));
  const first = board();
  expect(first).toEqual(expect.arrayContaining(["Needs you · 2", "Work in progress · 1", "fork", "Other"]));
  expect(first).not.toContain("Waiting desk");
  expect(first.filter((s) => s.includes("app-1"))).toHaveLength(3);
  expect(first.join(" ")).toContain("lead · builder");
  el("home-desk-s2").on.on_click();
  expect(calls("bercail-shep.pick:s2:t2")).toHaveLength(1);
  herdr.exec = () => ({ code: 1, stderr: "unreadable", stdout: "" });
  await loadDecisions();
  expect(board().join(" ")).toMatch(/Decisions unavailable/);
  expect(board()).not.toContain("Waiting desk");
  herdr.exec = panelExec({ cards: [] });
  await loadDecisions();
  expect(board()).toEqual(expect.arrayContaining(["Work in progress · 2", "Waiting desk"]));
});

it("Home withholds an ambiguous job until Git identifies its repo on the ledger's machine", async () => {
  const target = { repo: "/app/.git", issue: "trail:7" };
  const group = (id: string, name: string) => ({
    name,
    repo: null as string | null,
    desks: [{ id, terminal: id, issue: target.issue, title: name, roles: ["lead"] }],
  });
  const remote = group("box/s1", "Remote");
  setup({
    files: { "/home/me/.config/bercail/config.toml": '[herdr]\nbackend = "box"\n' },
    shared: { "bercail.desks": [remote, group("s1", "Local")] },
    exec: panelExec({ cards: [card("Q1@1", { target })] }),
  });
  const home = copy("home");
  await tick();
  const board = () => text(home.render(cx));
  expect(board()).not.toContain("Remote");
  expect(board()).toContain("Local");
  expect(board().join(" ")).toContain("Project unknown");
  remote.repo = '["box","/other/.git"]';
  expect(board()).toContain("Remote");
});

it("Home n follows displayed defaults then oldest waits, keeping the selected revision across a reorder", async () => {
  const due = (minutes: number) => new Date(start + minutes * 60000).toISOString();
  const cards = [
    card("Q1@1", { createdAt: due(-5), target: { topic: "standalone" } }),
    card("Q2@1", { deadline: due(40) }),
    card("Q3@1", { deadline: due(2), status: "stale", createdAt: due(-20) }),
    card("Q4@1", { kind: "guard", guard: { expires: due(10), defaults: true } }),
    card("Q5@1", { kind: "guard", guard: { expires: due(1), defaults: false }, createdAt: due(-8) }),
  ];
  setup({ layout: structuredClone(shipped), terminals: [shep], exec: panelExec({ cards }) });
  v = nav();
  const home = copy("home");
  await tick();
  const order = () =>
    under(home.render(cx))
      .map((e) => e.id)
      .filter((id) => id?.startsWith("home-Q"));
  expect(order()).toEqual(["home-Q4@1", "home-Q2@1", "home-Q3@1", "home-Q5@1", "home-Q1@1"]);
  expect(text(el("home-Q5@1")).join(" ")).toContain(`Deny after ${hhmm(due(1))}`);
  herdr.panelFocused = false;
  stroke(v, "n");
  herdr.panelFocused = true;
  stroke(v, "n");
  const selected = () => under(home.render(cx)).filter((e) => e.id?.startsWith("home-Q") && text(e).includes("Enter"));
  expect(selected().map((e) => e.id)).toEqual(["home-Q4@1"]);
  Object.assign(cards[1], { deadline: due(3) });
  await loadDecisions();
  expect(order().slice(0, 2)).toEqual(["home-Q2@1", "home-Q4@1"]);
  expect(selected().map((e) => e.id)).toEqual(["home-Q4@1"]);
  stroke(v, "n");
  expect(selected().map((e) => e.id)).toEqual(["home-Q3@1"]);
  cards.splice(2, 1);
  await loadDecisions();
  expect(selected()).toEqual([]);
  stroke(v, "enter");
  expect(columns()).toEqual(["home"]);
  stroke(v, "n");
  stroke(v, "enter");
  v.sync();
  herdr.panelFocused = false; // the switch gave Shep the keyboard
  const panel = copy("decisions");
  draw(panel);
  await tick();
  draw(panel);
  expect(chosen()).toEqual(["decision-Q2@1"]);
  expect(answers()).toEqual([]);
});

const browsing = async (cards: any[]) => {
  setup({ layout: structuredClone(shipped), terminals: [shep], exec: panelExec({ cards }) });
  v = nav();
  const home = copy("home");
  await tick();
  herdr.panelFocused = true;
  draw(home);
  return home;
};

const homePlan = (token = "Q1@3", extra = {}) =>
  card(token, {
    kind: "planning",
    target: { action: null },
    prompt: "Start today?",
    options: ["Wait", "Start"],
    recommendation: { choice: "Start", why: "Ready" },
    ...extra,
  });

const boundPlan = () => ({
  ...homePlan("Q2@3"),
  target: { repo: "/w/.git", topic: "plan", issue: "b-1", worktree: "/w/job", desk: "t5", space: "s2", session: "pi" },
  effects: ["Tomorrow", "Now"],
});

async function beside(cards: any[]) {
  const home = await browsing(cards);
  herdr.terminals!.push(DESK("t5", "s2", "b-1"));
  herdr.spaces = [SPACES[0], { ...SPACES[1], folder: "/w/job" }];
  showDesk("t5");
  return home;
}

it("Enter opens a read-only card beside Pi, Hide and Show keep the desk and Answer opens that revision", async () => {
  press(await beside([boundPlan(), homePlan()]), "j", "enter");
  expect(calls("space.select")).toEqual([["space.select", { id: "s2" }]]);
  herdr.focused = { space: "s2", pane: "p2", terminal: "t2" };
  v.sync();
  await tick();
  expect(columns()).toContain("work");
  const panel = find(herdr.layout, "panel");
  expect([panel.hidden, find(panel, "panel-body").active]).toEqual([false, "desk-card"]);
  draw(copy("desk-card"));
  expect(clicks()).toEqual(["card-decisions"]);
  expect(texts()).toEqual(expect.arrayContaining(["Start today?", "Tomorrow", "Now", boundPlan().brief]));
  await clickCommand("card-bar", "card-toggle");
  expect(panel.hidden).toBe(true);
  expect(text(copy("card-bar").render(cx)).join(" ")).toMatch(/outside Shep/);
  await clickCommand("card-bar", "card-toggle");
  await tick();
  expect(panel.hidden).toBe(false);
  await clickCommand("desk-card", "card-decisions");
  const decisions = copy("decisions");
  draw(decisions);
  expect(decisions.sel).toBe("Q2@3");
  expect([answers(), runs()]).toEqual([[], []]);
});

it.each(["no desk", "old layout", "home", "goto"])("card click: %s", async (change) => {
  await beside([boundPlan()]);
  if (change === "old layout") find(herdr.layout, "panel-body").children.pop();
  if (change === "no desk") herdr.terminals = [shep];
  el("home-Q2@3").on.on_click();
  await v.command(shepCommand(herdr.calls.at(-1)![0]));
  if (change === "home" || change === "goto") {
    expect(calls("space.select")).toHaveLength(1);
    await v.command(change);
    v.sync();
    v.sync();
    expect(find(herdr.layout, "panel").hidden).toBe(true);
    expect(find(herdr.layout, "card-bar").hidden).toBe(true);
    if (change === "home") expect(columns()).toEqual(["home"]);
    else expect(calls("mod.open")).toHaveLength(1);
  } else {
    v.sync();
    expect(columns()).toContain("shep");
    const d = copy("decisions");
    draw(d);
    expect(texts().join(" ")).toMatch(/desk|layout/);
    expect(d.sel).toBe("Q2@3");
  }
  expect(answers()).toEqual([]);
});

it.each(["judge", "shell", "files", "changes", "space", "session", "revision", "error", "refresh"])(
  "a card moves once and a late check leaves %s alone",
  async (choice) => {
    const cards = [boundPlan()];
    const home = await beside(cards);
    const labels = { "bercail.role": "bstack-judge", "bercail.space": "s2" };
    herdr.terminals!.push({ address: "t6", state: "live", parent: "t5", labels });
    const active = choice === "judge" ? "t6" : "t5";
    if (active === "t6") showDesk(active);
    herdr.focused = f({ space: "s2", terminal: active });
    const reply = Promise.withResolvers<void>();
    herdr.exec = async (cmd, args = []) => {
      if (said([cmd, ...args]) !== "shep question panel") return okExec();
      await reply.promise;
      return panelExec({ cards: choice === "error" ? null : cards })(cmd, args);
    };
    const reads = () => herdr.execs.filter((e) => said(e) === "shep question panel").length;
    const before = reads();
    press(home, "j", "enter");
    v.sync();
    expect(columns()).toContain("work");
    expect(herdr.calls.some(([name]) => name.startsWith("bercail-desk.visit:"))).toBe(false);
    leave();
    const panel = copy("desk-card");
    draw(panel);
    if (choice === "shell") herdr.focused = f({ space: "s2", pane: "p2", terminal: "t2" });
    if (choice === "space") herdr.focused = f({ pane: "p1", terminal: "t1" });
    if (choice === "files" || choice === "changes") {
      // @ts-expect-error Herdr loads this mod as plain JavaScript.
      const { default: Desk } = await import("../bercail/mods/bercail-desk/main.js");
      const desk = new Desk();
      await desk.command(choice);
      await desk.command(choice);
    }
    const start = herdr.calls.length;
    await tick();
    if (choice === "session") cards[0].target.session = "another";
    if (choice === "revision") cards[0].token = "Q2@4";
    later += 2100;
    v.sync();
    reply.resolve();
    await tick();
    v.sync();
    expect(reads() - before).toBe(1);
    if (choice === "refresh") {
      cards[0].token = "Q2@4";
      await loadDecisions();
      v.sync();
    }
    expect(herdr.panelFocused).toBe(false);
    const actions = herdr.calls.slice(start);
    const cleanup = ["card-bar", "panel"].map((id) => ["layout.hide", { id }]);
    expect(actions).toEqual(choice === "space" ? cleanup : []);
    expect(find(herdr.layout, "agent-stack").active).toBe(`desk-${active}`);
    if (["session", "revision", "error", "refresh"].includes(choice)) {
      draw(panel);
      expect(clicks()).toEqual(["card-decisions"]);
      expect(texts().join(" ")).toMatch(/session|revision|verify/);
    }
  },
);

it("Home wraps with bare keys, ignores choices on a default and opens a timed plan after Esc", async () => {
  const past = new Date(start - 60000).toISOString();
  const home = await browsing([
    homePlan("Q1@1", { deadline: past, defaulted: { choice: "Start", at: past } }),
    homePlan("Q2@3", { deadline: new Date(start + 60000).toISOString() }),
  ]);
  const move = (key: string) => {
    press(home, key);
    return clicks().find((id) => id?.startsWith("home-discuss-"));
  };
  expect(move("up")).toBe("home-discuss-Q1@1");
  expect(text(el("home-Q1@1")).join(" ")).toMatch(/Shep picked.*defaulted to Start/);
  for (const key of ["1", "right", "x", "a", "shift-j", "ctrl-up"]) expect(move(key)).toBe("home-discuss-Q1@1");
  expect(move("down")).toBe("home-discuss-Q2@3");
  expect(move("k")).toBe("home-discuss-Q1@1");
  expect(move("j")).toBe("home-discuss-Q2@3");
  press(home, "2", "left", "x");
  expect(text(el("home-Q2@3")).join(" ")).toMatch(/Enter answer.*Wait.*Esc/);
  press(home, "escape", "enter");
  v.sync();
  await tick();
  expect(columns()).toContain("shep");
  expect(answers()).toEqual([]);
});

it("Home shows plan and write choices at rest, and the consequences, warnings and keys on highlight", async () => {
  const brief = "One\nTwo\nThree\nLast line";
  const deadline = new Date(start + 60000).toISOString();
  const plan = {
    kind: "planning",
    target: { action: null },
    deadline,
    brief,
    options: ["Monthly", "Annual"],
    effects: ["Pay $3 each month", "Pay $25 now"],
    recommendation: { choice: "Monthly", why: "Easy to cancel" },
    warnings: ["desk gone"],
  };
  const push = { approves: "Tag", remote: "origin", url: "example.org/r", refs: ["refs/tags/v1"], commit: "abcd" };
  const home = await browsing([
    card("Q1@1", plan),
    card("Q2@1", { kind: "action", target: { action: "push" }, options: ["Tag"], recommendation: null, push, brief }),
    card("Q3@1", { ...plan, status: "stale", reasons: ["head changed"] }),
    card("Q4@1", { brief }),
  ]);
  const read = (n: number) => text(el(`home-Q${n}@1`)).join(" ");
  expect(read(1)).toMatch(/Monthly.*Annual/);
  expect(read(1)).not.toContain("Pay $3");
  expect(read(2)).toContain(brief);
  expect(read(2)).toContain("Tag");
  expect(read(4)).toContain(brief);
  stroke(v, "n");
  draw(home);
  const highlighted = read(1);
  for (const line of [brief, ...plan.effects, "★ Monthly: Easy to cancel", "Monthly after", "Warning: desk gone."])
    expect(highlighted).toContain(line);
  expect(highlighted).toMatch(/n.*↓.*j.*next.*↑.*k.*previous/);
  expect(highlighted).toMatch(/Enter open.*select.*d Discuss/);
  expect(clicks()).toEqual(expect.arrayContaining(["home-Q1@1", "home-answer-Q1@1", "home-discuss-Q1@1"]));
  expect(clicks()).not.toContain("home-answer-Q2@1");
  stroke(v, "n");
  draw(home);
  expect(read(2)).toContain('Picking "Tag" lets Shep push commit abcd to origin (example.org/r): refs/tags/v1, once.');
  stroke(v, "n");
  draw(home);
  expect(read(3)).toContain("stale: new commits");
});

it("Home directs approvals and defaults to Decisions without turning worker advice into a pick", async () => {
  const past = new Date(start - 60000).toISOString();
  const worker = { options: ["Allow", "Deny"], recommendation: null, advice: { choice: "Deny", why: "Wrong repo" } };
  const action = (action: string, choice = "Commit it") => ({
    kind: "action",
    target: { action },
    options: [choice, "Not yet"],
    recommendation: null,
  });
  const home = await browsing([
    card("Q1@1", { ...worker, kind: "action", target: { action: "guard" } }),
    card("Q2@1", { ...worker, kind: "land" }),
    card("Q3@1"),
    card("Q4@1", action("commit", "LGTM, commit it")),
    card("Q5@1", action("land", "Ship it")),
    card("Q6@1", action("commit")),
    card("Q7@1", { ...action("commit"), target: {} }),
    card("Q8@1", action("merge", "Merge")),
    card("Q9@1", { ...action("merge", "Merge"), deadline: past, defaulted: { choice: "Merge", at: past } }),
  ]);
  for (let i = 1; i <= 9; i++) {
    const read = () => text(el(`home-Q${i}@1`)).join(" ");
    const approval = i !== 6; // The plain commit asks for no LGTM.
    expect(read().includes("Answer in Decisions: Enter")).toBe(approval);
    press(home, "n", "1");
    expect(clicks().includes(`home-choice-Q${i}@1-0`)).toBe(!approval);
    expect(clicks().includes(`home-answer-Q${i}@1`)).toBe(!approval);
    expect(read()).toContain("d Discuss");
    expect(read().includes("Answer in Decisions: Enter")).toBe(approval);
    if (i <= 2) {
      expect(read()).toContain("Shep suggests Deny: Wrong repo");
      expect(read()).not.toContain("★");
    }
  }
  press(home, "n", "2", "enter"); // Only the worker's own card can take a guard answer.
  await tick();
  expect(columns()).toContain("shep");
  expect(answers()).toEqual([]);
});

it("Home shows the whole guard card before and after highlight, without answering", async () => {
  const soon = new Date(start + 42 * 60000).toISOString();
  const brief = `Shep ran: example --hash ${"0123456789abcdef".repeat(4)} --last-arg\n${"-old\n".repeat(60)}+final line`;
  const guard = (token: string, extra: object) =>
    card(token, {
      kind: "guard",
      options: ["Allow", "Deny"],
      recommendation: null,
      deadline: null,
      change: null,
      ...extra,
    });
  const home = await browsing([
    guard("Q1@1", {
      prompt: "Run the command?",
      brief,
      effects: ["Update demo.", "Keep the old value."],
      advice: { choice: "Deny", why: "Wrong repo and target" },
      guard: { expires: soon, defaults: true },
    }),
    guard("Q2@1", { prompt: "Change settings?", brief: "Change demo.", guard: { expires: null, defaults: false } }),
  ]);
  const read = (n: number) => text(el(`home-Q${n}@1`)).join("\n");
  const check = (when: string) => {
    const one = read(1);
    expect(one, `${when}: full brief`).toContain(brief);
    expect(one, `${when}: separate advice`).toContain("Shep suggests Deny: Wrong repo and target");
    expect(one).toContain("Allow: Update demo.");
    expect(one).toContain("Deny: Keep the old value.");
    expect(one, `${when}: conditional Allow clock`).toContain(`Allow after ${hhmm(soon)} if still private or local`);
    expect(one, `${when}: no star`).not.toContain("★");
    const two = read(2);
    expect(two, `${when}: waiting`).toContain("Waiting for you");
    expect(two).toContain("no deadline");
    expect(two).toMatch(/Allow: .+run/i);
    expect(two).toMatch(/Deny: .+not run/i);
    expect(two).not.toContain("Shep suggests");
    expect(homeActions().filter((id) => id.startsWith("home-choice-"))).toHaveLength(4);
  };
  check("before highlight");
  press(home, "n");
  expect(clicks()).not.toContain("home-answer-Q1@1");
  press(home, "right");
  expect(text(el("home-answer-Q1@1"))).toContain("Answer Allow");
  press(home, "left");
  expect(text(el("home-answer-Q1@1"))).toContain("Answer Deny");
  check("after highlight and keys");
  press(home, "escape");
  expect(clicks()).not.toContain("home-answer-Q1@1");
  expect([answers(), columns()], "keys answer nothing").toEqual([[], ["home"]]);
  later = Date.parse(soon) - start;
  draw(home);
  expect(read(1)).toContain("Due · checking default");
  expect(read(1)).not.toMatch(/Shep picked|defaulted to Allow/);
  // A body click opens the card in Decisions, not an answer.
  el("home-Q2@1").on.on_click(null, cx);
  expect(herdr.calls.at(-1)?.[0]).toBe("bercail-shep.decision:Q2@1");
  herdr.send(shepCommand(herdr.calls.at(-1)![0]));
  await tick();
  v.sync();
  herdr.panelFocused = false;
  const panel = copy("decisions");
  draw(panel);
  await tick();
  draw(panel);
  expect([chosen(), answers()]).toEqual([["decision-Q2@1"], []]);
});

const homeClick = (id: string) => {
  const button = el(id);
  expect(button?.on.on_click, id).toBeTypeOf("function");
  const stop = vi.fn();
  button.on["on_mouse_down:left"]?.({}, cx);
  button.on.on_click(null, { ...cx, stop_propagation: stop });
  el("home-root").on.on_window_mouse_up?.({}, cx);
  expect(stop, "don't also open Decisions").toHaveBeenCalled();
};

const homeGuard = (extra = {}) =>
  card("Q1@1", {
    kind: "guard",
    guard: { expires: null, defaults: false },
    options: ["Allow", "Deny"],
    recommendation: null,
    ...extra,
  });

it.each([{ status: "stale" }, { status: "unavailable" }, { brief: "" }])(
  "Home guard keeps only 2 Deny for %j",
  async (extra) => {
    const home = await browsing([homeGuard(extra)]);
    press(home, "n", "1");
    expect(homeActions()).toEqual(["home-choice-Q1@1-1"]);
    expect(texts().join(" ")).toMatch(/Allow unavailable/);
    press(home, "2", "enter");
    await tick();
    expect(answers()).toMatchObject([{ choice: "Deny" }]);
  },
);

it("Home guard rechecks expiry on release without a poll, but still lets a click deny", async () => {
  const home = await browsing([
    homeGuard({ guard: { expires: new Date(start + 60000).toISOString(), defaults: true } }),
  ]);
  press(home, "n", "1");
  later = 59900;
  down(home, "enter");
  up(home, "enter"); // A short press that ends exactly at zero.
  await tick();
  expect(answers()).toEqual([]);
  draw(home);
  expect(homeActions()).toEqual(["home-choice-Q1@1-1"]);
  homeClick("home-choice-Q1@1-1");
  draw(home);
  later += 600;
  homeClick("home-answer-Q1@1");
  await tick();
  expect(answers()).toMatchObject([{ choice: "Deny" }]);
});

it("Home guard clears on blur, ignores repeats on return and never answers a script or across search", async () => {
  const home = await browsing([homeGuard()]);
  press(home, "n", "1");
  expect(clicks()).toContain("home-answer-Q1@1");
  await v.command("answer:Q1@1:Allow");
  await v.command("home");
  v.sync();
  expect(answers()).toEqual([]);
  leave();
  for (const timer of herdr.timers) timer(cx);
  herdr.panelFocused = true;
  draw(home);
  expect(clicks()).not.toContain("home-answer-Q1@1");
  down(home, "1");
  down(home, "1");
  up(home, "1");
  draw(home);
  expect(clicks()).not.toContain("home-answer-Q1@1");
  press(home, "1");
  expect(clicks()).toContain("home-answer-Q1@1");
  down(home, "enter");
  await v.command("search");
  await v.command("search-closed");
  up(home, "enter");
  draw(home);
  expect(clicks()).not.toContain("home-answer-Q1@1");
  expect(answers()).toEqual([]);
});

it("Home guard reveals the measured Answer before submitting a tall card", async () => {
  const home = await browsing([homeGuard()]);
  Object.assign(L(), { heights: { "home-Q1@1": 1200 }, view: 600 });
  press(home, "n", "1");
  L().y = 148; // top: padding, heading and gap
  press(home, "enter");
  await tick();
  expect(answers()).toEqual([]);
  const anchor = elementRecord(el("home-body").kids[2]).styles;
  expect(anchor.top).toEqual([148 + 1200 - 17 - 32]);
  expect(herdr.scrolls.at(-1)).toBe(2);
  L().y = anchor.top[0] + anchor.h[0] - L().view;
  press(home, "enter");
  await tick();
  expect(answers()).toMatchObject([{ choice: "Allow" }]);
});

it("Home guard clears a pick on new advice and a failed panel disables even Deny", async () => {
  const cards = [homeGuard()];
  const home = await browsing(cards);
  press(home, "n", "1");
  expect(clicks()).toContain("home-answer-Q1@1");
  cards[0] = homeGuard({ advice: { choice: "Deny", why: "Wait" } });
  await loadDecisions();
  draw(home);
  expect(clicks()).not.toContain("home-answer-Q1@1");
  press(home, "2");
  herdr.exec = panelExec({ cards: null });
  await loadDecisions();
  draw(home);
  expect(homeActions()).toEqual([]);
});

it("Home answers only the displayed pick on release, then n resumes where the card left", async () => {
  const cards = [homePlan("Q1@1"), homePlan("Q2@3"), homePlan("Q3@1")];
  const home = await browsing(cards);
  press(home, "n", "n");
  expect(clicks()).not.toContain("home-answer-Q2@3");
  press(home, "2", "left");
  expect(text(el("home-Q2@3")).join(" ")).toMatch(/Enter answer.*Wait.*Esc/);
  down(home, "enter");
  await tick();
  expect(answers()).toEqual([]);
  cards.splice(1, 1); // The read after acceptance no longer lists Q2.
  up(home, "enter");
  await tick();
  press(home, "enter");
  expect(columns()).toEqual(["home"]);
  expect(clicks().some((id) => id?.startsWith("home-discuss-"))).toBe(false);
  press(home, "n");
  expect(clicks()).toContain("home-discuss-Q3@1");
  expect(answers()).toMatchObject([{ token: "Q2@3", choice: "Wait", source: "panel picker" }]);
});

it("Home drops a pick on moving or leaving and never borrows a Decisions pick", async () => {
  const home = await browsing([homePlan(), homePlan("Q2@1")]);
  press(home, "n", "1");
  expect(text(el("home-answer-Q1@3"))).toContain("Answer Wait");
  press(home, "n", "k");
  expect(text(el("home-Q1@3")).join(" ")).toContain("Enter open");
  press(home, "2", "c");
  v.sync();
  const panel = copy("decisions");
  await tick();
  settle(panel);
  press(panel, "down", "1");
  expect(reads("Q1@3")).toContain("Answer Wait");
  await v.command("home");
  v.render(cx);
  await tick();
  draw(home);
  if (!clicks().includes("home-discuss-Q1@3")) press(home, "n");
  expect(text(el("home-Q1@3")).join(" ")).toContain("Enter open");
  press(home, "enter");
  expect(columns()).toContain("shep");
  expect(answers()).toEqual([]);
});

it.each(["push", "release", "publish"])(
  "Home requires a %s pick and ignores Answer for half a second",
  async (action) => {
    const write = homePlan("Q1@3", { kind: "action", target: { action } });
    const home = await browsing([write, homePlan("Q2@1")]);
    press(home, "n");
    expect(clicks()).not.toContain("home-answer-Q1@3");
    press(home, "n"); // Click a choice on the card that isn't highlighted.
    expect(clicks()).toContain("home-discuss-Q2@1");
    later += 600;
    homeClick("home-choice-Q1@3-0");
    draw(home);
    expect(text(el("home-answer-Q1@3")).join(" ")).toContain("Wait");
    later += 450;
    homeClick("home-answer-Q1@3");
    await tick();
    expect([answers(), calls("bercail-shep.decision:Q1@3")]).toEqual([[], []]);
    later += 100;
    homeClick("home-answer-Q1@3");
    await tick();
    expect(answers()).toMatchObject([{ token: "Q1@3", choice: "Wait" }]);
  },
);

it("only the timed Home button takes the star, not during a highlight or reorder", async () => {
  const cards = [homePlan("Q1@3", { deadline: new Date(start + 60000).toISOString() })];
  const home = await browsing(cards);
  press(home, "n");
  expect(text(el("home-answer-Q1@3")).join(" ")).toContain("Start");
  homeClick("home-answer-Q1@3");
  later += 600;
  cards.push(homePlan("Q2@1", { deadline: new Date(start + 30000).toISOString() }));
  await loadDecisions();
  draw(home);
  homeClick("home-answer-Q1@3");
  await tick();
  expect(answers()).toEqual([]);
  later += 550;
  homeClick("home-answer-Q1@3");
  await tick();
  expect(answers()).toMatchObject([{ token: "Q1@3", choice: "Start" }]);
});

it("Home ignores marked and unmarked Enter repeats, a long press and a changed selection", async () => {
  const home = await browsing([homePlan()]);
  press(home, "n", "1");
  for (const held of [true, false]) {
    down(home, "enter");
    down(home, "enter", held);
    up(home, "enter");
  }
  down(home, "enter");
  later += 400;
  up(home, "enter");
  down(home, "enter");
  press(home, "right");
  up(home, "enter");
  await tick();
  expect(answers()).toEqual([]);
  press(home, "enter");
  await tick();
  expect(answers()).toMatchObject([{ token: "Q1@3", choice: "Start" }]);
});

it("Home settles on the first key back and reveals an offscreen pick before recording", async () => {
  const home = await browsing([homePlan()]);
  press(home, "n", "1");
  windowActive = false;
  for (const timer of herdr.timers) timer(cx);
  windowActive = true;
  press(home, "enter");
  await tick();
  expect(answers()).toEqual([]);
  L().y = 400;
  herdr.scrolls = [];
  press(home, "enter");
  await tick();
  expect([answers(), herdr.scrolls]).toEqual([[], [1]]);
  press(home, "enter");
  await tick();
  expect(answers()).toMatchObject([{ token: "Q1@3", choice: "Wait" }]);
});

it.each([
  ["superseded", homePlan("Q1@4"), /superseded/],
  ["changed", homePlan("Q1@3", { status: "stale", reasons: ["head changed"] }), /new commits/],
  ["fresh again", homePlan("Q1@3", { status: "stale", reasons: ["head changed"] }), /new commits/],
] as const)("Home refuses a revision %s during Enter, before redraw", async (state, next, reason) => {
  const home = await browsing([homePlan()]);
  press(home, "n", "1");
  down(home, "enter");
  herdr.exec = panelExec({ cards: [next] });
  await loadDecisions();
  if (state === "fresh again") {
    herdr.exec = panelExec({ cards: [homePlan()] });
    await loadDecisions();
  }
  up(home, "enter");
  await tick();
  draw(home);
  expect(answers()).toEqual([]);
  expect(texts().find((s) => s.includes("Not recorded")) ?? "").toMatch(reason);
  expect(clicks()).not.toContain(`home-answer-${next.token}`);
});

it.each([
  ["superseded", homePlan("Q1@4"), /superseded/],
  ["stale", homePlan("Q1@3", { status: "stale", reasons: ["head changed"] }), /new commits/],
] as const)("Home refuses the displayed Enter answer after a %s poll, before key-down", async (_, next, reason) => {
  const home = await browsing([homePlan()]);
  press(home, "n", "1");
  expect(text(el("home-Q1@3")).join(" ")).toContain("Enter answer");
  const nav = keyboard();
  herdr.exec = panelExec({ cards: [next] });
  await loadDecisions();
  // down() would repaint Home before the tap.
  nav.on.on_key_down({ key: "enter", keystroke: "enter", is_held: false }, cx);
  up(home, "enter");
  v.sync();
  await tick();
  draw(home);
  expect(answers()).toEqual([]);
  expect(columns()).toEqual(["home"]);
  expect(texts().find((s) => s.includes("Not recorded")) ?? "").toMatch(reason);
  if (next.token === "Q1@3") {
    expect(text(el("home-Q1@3")).join(" ")).toContain("Enter open");
    press(home, "enter");
    expect(columns()).toContain("shep");
  }
});

it("Home drops the pick at Due and won't apply an old click after Shep picked", async () => {
  const deadline = new Date(start + 850).toISOString();
  const home = await browsing([homePlan("Q1@3", { deadline })]);
  press(home, "n", "1");
  later += 600;
  const button = el("home-answer-Q1@3");
  expect(button?.on.on_click).toBeTypeOf("function");
  button.on["on_mouse_down:left"]({}, cx);
  later += 100;
  draw(home);
  expect(texts().join(" ")).toContain("Due");
  expect(clicks()).not.toContain("home-answer-Q1@3");
  herdr.exec = panelExec({ cards: [homePlan("Q1@3", { deadline, defaulted: { choice: "Start", at: deadline } })] });
  await loadDecisions();
  draw(home);
  button.on.on_click(null, cx);
  el("home-root").on.on_window_mouse_up?.({}, cx);
  await tick();
  draw(home);
  expect(answers()).toEqual([]);
  expect(texts().join(" ")).not.toContain("Enter answer");
});

const homeDefault = (extra = {}) => {
  const deadline = new Date(start - 60000).toISOString();
  return homePlan("Q1@3", { deadline, defaulted: { choice: "Start", at: deadline }, canUndo: true, ...extra });
};
const homeActions = () => clicks().filter((id) => /^home-(ok|undo|answer|choice)-/.test(id));
const homeRecords = () => answers().map(({ requestId: _requestId, ...a }) => a);

it.each([
  ["o", "ok"],
  ["r", "reversed"],
])("Home %s records only on release and never carries a pick past the deadline", async (key, outcome) => {
  const deadline = new Date(start + 500).toISOString();
  const home = await browsing([homePlan("Q1@3", { deadline })]);
  press(home, "n", "1");
  expect(text(el("home-answer-Q1@3"))).toContain("Answer Wait");
  later += 600;
  herdr.exec = panelExec({ cards: [homeDefault({ deadline, defaulted: { choice: "Start", at: deadline } })] });
  await loadDecisions();
  draw(home);
  expect(text(el("home-Q1@3")).join(" ")).toMatch(/o OK.*Start.*r Undo/);
  down(home, key);
  later += 400;
  up(home, key);
  down(home, key);
  await tick();
  expect(answers()).toEqual([]);
  up(home, key);
  press(home, "o", "r"); // Still recording, neither action available.
  expect(homeActions()).toEqual([]);
  await tick();
  expect(homeRecords()).toEqual([{ token: "Q1@3", outcome, source: "panel picker" }]);
});

it.each([
  ["ok", "ok"],
  ["undo", "reversed"],
])("Home %s on a plain commit needs a settled click on the same action", async (button, outcome) => {
  const home = await browsing([homeDefault({ kind: "action", target: { action: "commit" } })]);
  expect(homeActions()).toEqual([]);
  press(home, "n");
  const id = `home-${button}-Q1@3`;
  homeClick(id);
  later += 600;
  el("home-ok-Q1@3").on["on_mouse_down:left"]({}, cx);
  el("home-undo-Q1@3").on.on_click(null, cx);
  el("home-root").on.on_window_mouse_up?.({}, cx);
  await tick();
  expect(answers()).toEqual([]);
  homeClick(id);
  await tick();
  expect(homeRecords()).toEqual([{ token: "Q1@3", outcome, source: "panel picker" }]);
});

it.each([false, undefined])("Home needs explicit permission for Undo, not OK (canUndo: %s)", async (canUndo) => {
  const home = await browsing([homeDefault({ canUndo })]);
  press(home, "n", "r");
  expect(homeActions()).toEqual(["home-ok-Q1@3"]);
  press(home, "o");
  await tick();
  expect(homeRecords()).toEqual([{ token: "Q1@3", outcome: "ok", source: "panel picker" }]);
});

it.each([
  { status: "stale", reasons: ["head changed"] },
  { kind: "guard", guard: { defaults: true } },
  { kind: "review" },
  { kind: "land" },
  { kind: "action", target: { action: "merge" } },
])("Home offers neither OK nor Undo for %j", async (extra) => {
  const home = await browsing([homeDefault()]);
  press(home, "n");
  expect(homeActions()).toEqual(["home-ok-Q1@3", "home-undo-Q1@3"]);
  herdr.exec = panelExec({ cards: [homeDefault(extra)] });
  await loadDecisions();
  draw(home);
  press(home, "o", "r");
  await tick();
  expect(clicks()).toContain("home-discuss-Q1@3");
  expect([homeActions(), answers()]).toEqual([[], []]);
});

it.each(["revision", "topic"])("Home refuses Undo when the %s changes before release", async (change) => {
  const home = await browsing([homeDefault()]);
  const next = change === "revision" ? homePlan("Q1@4") : homeDefault({ canUndo: false });
  press(home, "n");
  down(home, "r");
  herdr.exec = panelExec({ cards: [next] });
  await loadDecisions();
  draw(home);
  up(home, "r");
  await tick();
  draw(home);
  expect(answers()).toEqual([]);
  expect(texts().join(" ")).toMatch(change === "revision" ? /Not recorded.*superseded/ : /Not recorded.*newer card/);
});

it.each(["o", "r"])("Home explains a changed warning or a failed read during %s", async (key) => {
  const cards = [homeDefault()];
  const home = await browsing(cards);
  press(home, "n");
  down(home, key);
  if (key === "o") cards[0] = homeDefault({ warnings: ["desk gone"] });
  else {
    herdr.exec = panelExec({ cards: null });
    await loadDecisions();
    herdr.exec = panelExec({ cards });
  }
  await loadDecisions();
  up(home, key);
  await tick();
  draw(home);
  expect(answers()).toEqual([]);
  expect(texts().find((s) => s.includes("Not recorded"))).toMatch(key === "o" ? /card changed/ : /can't check/);
});

it("Home keeps a refused OK visible after another window reversed it", async () => {
  const home = await browsing([homeDefault()]);
  const cards = [homeDefault({ reversed: { choice: null, at: PANEL_VIEW.at } })];
  herdr.exec = panelExec({ cards }, { accepted: false, reason: "question is reversed" });
  press(home, "n", "o");
  await tick();
  draw(home);
  expect(texts().join(" ")).toContain("Not recorded: question is reversed");
});

it("Home n skips Undoing on first highlight, wrap and resume, but arrows can visit it", async () => {
  const undoing = homeDefault({ reversed: { choice: null, at: PANEL_VIEW.at } });
  const cards = [undoing, homePlan("Q2@1"), homePlan("Q3@1")];
  const home = await browsing(cards);
  press(home, "n");
  expect(clicks()).toContain("home-discuss-Q2@1");
  press(home, "j", "n");
  expect(clicks()).toContain("home-discuss-Q2@1");
  press(home, "j", "1", "enter");
  cards.pop();
  await tick();
  press(home, "n");
  expect(clicks()).toContain("home-discuss-Q2@1");
  press(home, "down");
  expect(clicks()).toContain("home-discuss-Q1@3");
});

it("Home keeps Undoing for Discuss until withdrawal, then the new question starts empty", async () => {
  const reversed = { choice: null, at: new Date(start).toISOString() };
  const cards = [homeDefault({ reversed })];
  const home = await browsing(cards);
  expect(texts().join(" ")).toContain("Undoing");
  press(home, "n");
  expect(clicks()).not.toContain("home-discuss-Q1@3");
  cards[0] = homeDefault({ reversed, status: "stale", reasons: ["head changed"] });
  await loadDecisions();
  press(home, "down", "1", "o", "r", "d");
  expect(texts()).toContain("Needs you · 0");
  await tick();
  expect(text(el("home-Q1@3")).join(" ")).toMatch(/Undoing.*undo “Start”/);
  expect([homeActions(), answers()]).toEqual([[], []]);
  expect(calls("openOverlay").map(([, d]) => d.layout.children[0].content.props.token)).toEqual(["Q1@3"]);
  cards[0] = homePlan("Q2@1");
  await loadDecisions();
  press(home, "n");
  expect(el("home-Q1@3")).toBeUndefined();
  expect(text(el("home-Q2@1")).join(" ")).toContain("Enter open");
  expect(clicks()).not.toContain("home-answer-Q2@1");
});

it.each(["question is answered", "reply lost"])("Home keeps the reason after the card leaves: %s", async (reason) => {
  const home = await browsing([homePlan()]);
  const next = homePlan("Q1@4", { prompt: "Start tomorrow?" });
  const reply = Promise.withResolvers<void>();
  herdr.exec = async (cmd, args) => {
    if (said([cmd, ...args]).startsWith("shep question answer ")) {
      await reply.promise;
      if (reason === "reply lost") throw new Error(reason);
    }
    return panelExec({ cards: [next] }, { accepted: false, reason })(cmd, args);
  };
  press(home, "n", "1", "enter", "enter");
  await loadDecisions();
  reply.resolve();
  await tick();
  await loadDecisions();
  draw(home);
  expect(answers()).toMatchObject([{ token: "Q1@3", choice: "Wait" }]);
  expect(texts().join(" ")).toContain(reason);
  expect(text(el("home-Q1@4")).join(" ")).not.toContain(reason);
  press(home, "n");
  expect(texts().join(" ")).not.toContain(reason);
  expect(text(el("home-Q1@4")).join(" ")).toContain("Enter open");
});

it("Home keeps both refusals when two replies arrive after the cards leave", async () => {
  const cards = [homePlan("Q1@1", { prompt: "First?" }), homePlan("Q2@1", { prompt: "Second?" })];
  const home = await browsing(cards);
  const replies = Promise.withResolvers<void>();
  herdr.exec = async (cmd, args) => {
    if (said([cmd, ...args]).startsWith("shep question answer ")) await replies.promise;
    return panelExec({ cards }, { accepted: false, reason: "already answered" })(cmd, args);
  };
  for (const card of cards) {
    press(home, "n", "1", "enter");
    await tick();
    expect(answers().at(-1)?.token).toBe(card.token);
  }
  cards.splice(0);
  await loadDecisions();
  replies.resolve();
  await tick();
  draw(home);
  for (const prompt of ["First?", "Second?"]) expect(texts().join(" ")).toContain(prompt);
  el("home-dismiss").on.on_click(null, cx);
  draw(home);
  expect(texts().join(" ")).not.toContain("already answered");
});

it("Home Discuss by key and click opens only the displayed revision and reports a failed launch", async () => {
  const home = await browsing([card("Q1@2")]);
  stroke(v, "d");
  stroke(v, "n");
  draw(home);
  const discuss = el("home-discuss-Q1@2");
  expect(discuss?.on.on_click).toBeTypeOf("function");
  herdr.exec = panelExec({ cards: [card("Q1@3")] });
  await loadDecisions(); // The new revision hasn't been drawn yet.
  const reply = Promise.withResolvers<void>();
  herdr.exec = async (cmd, args) => {
    if (cmd === "hc" && args[0] === "run") await reply.promise;
    return panelExec({ cards: [] })(cmd, args);
  };
  stroke(v, "d");
  await tick();
  under(v.render(cx))[0].on.on_key_down({ key: "d", keystroke: "d", is_held: true }, cx);
  discuss.on.on_click(null, cx); // The launch is still pending.
  await tick();
  reply.resolve();
  await tick();
  expect(runs().filter((args) => args.includes("shep-discuss-q1-2"))).toHaveLength(1);
  expect(calls("openOverlay")).toHaveLength(1);
  const stop = vi.fn();
  discuss.on.on_click(null, { ...cx, stop_propagation: stop });
  await tick();
  expect(stop).toHaveBeenCalledOnce();
  expect(calls("bercail-shep.decision:Q1@2")).toEqual([]);
  expect(calls("openOverlay").map(([, d]) => d.layout.children[0].content.props.token)).toEqual(["Q1@2", "Q1@2"]);
  draw(home);
  stroke(v, "n");
  draw(home);
  herdr.exec = () => ({ code: 1, stdout: "", stderr: "cannot start branch" });
  stroke(v, "d");
  await tick();
  expect(text(home.render(cx))).toContain("Discuss did not open: cannot start branch");
  herdr.exec = panelExec({ cards: [card("Q1@3")] });
  stroke(v, "d");
  await tick();
  expect(calls("openOverlay").at(-1)?.[1].layout.children[0].content.props.token).toBe("Q1@3");
  expect(text(home.render(cx))).not.toContain("Discuss did not open: cannot start branch");
  expect(answers()).toEqual([]);
});

it("a zoomed narrow Home scrolls one column of cards, not its controls", () => {
  windowWidth = 800;
  herdr.settings = { zoom: 1.5 };
  const home = copy("home").render(cx);
  const body = under(home).find((e) => e.styles.overflow_y_scrollbar);
  expect(body?.kind).toBe("v_flex");
  expect(
    under(body)
      .filter((e) => e.on.on_click)
      .map((e) => e.id),
  ).toEqual(["home-shep", "home-spaces", "home-search"]);
  expect(text(home)).toEqual(expect.arrayContaining(["Routines", "Settings", "Shep", "c"]));
});

it("resizing an open Home redraws the cards and footer only when crossing the breakpoint", () => {
  const home = copy("home");
  const notify = vi.fn();
  const wide = under(home.render(cx))[0];
  const resize = (root: El, width: number) => {
    windowWidth = width;
    root.on.on_size_change?.({ width, height: 580 }, { notify });
  };
  resize(wide, 1100);
  expect(notify).not.toHaveBeenCalled();
  resize(wide, 422);
  expect(notify).toHaveBeenCalledOnce();
  const narrow = under(home.render(cx))[0];
  expect(narrow.kids.slice(1).map((child: any) => under(child)[0].kind)).toEqual(["v_flex", "v_flex"]);
  resize(narrow, 1100);
  expect(notify).toHaveBeenCalledTimes(2);
});

async function openSettings() {
  herdr.layout = structuredClone(shipped);
  herdr.shared = { layout: "bercail" };
  v = nav();
  v.render(cx);
  await tick();
  const button = homeControl("settings");
  expect(text(button)).toContain("Settings");
  button.on.on_click();
  herdr.send(shepCommand(herdr.calls.at(-1)![0]));
  await tick();
  return calls("openOverlay").at(-1)?.[1];
}

const settingsHost = { mod: "bercail-shep", props: { role: "settings" } };

it("Home Settings embeds Herdr's own frame beside bercail without leaving Home", async () => {
  expect(await openSettings()).toMatchObject({
    kind: "dialog",
    layout: {
      type: "row",
      children: [
        { type: "block", content: settingsHost },
        { type: "block", content: { mod: "frame-settings" } },
      ],
    },
  });
  expect(columns()).toEqual(["home"]);
  expect(calls("app.settings")).toEqual([]);
});

it("Home Settings on another layout still opens Herdr's settings directly", () => {
  setup({ layout: structuredClone(shipped), shared: { layout: "personal" } });
  homeControl("settings").on.on_click();
  expect(herdr.calls).toEqual([["app.settings", undefined]]);
});

it.each([
  [510, 1],
  [1280, 1.5],
])("Settings shows just bercail at width %i and zoom %s", async (width, zoom) => {
  windowWidth = width;
  herdr.settings = { zoom };
  expect(await openSettings()).toMatchObject({ kind: "dialog", ...settingsHost });
});

it("Settings keeps the host when Herdr rejects the embedded frame", async () => {
  herdr.openOverlay = (spec) => {
    if (spec.layout) throw new Error("Unknown frame");
    return "o1";
  };
  expect(await openSettings()).toMatchObject({ kind: "dialog", ...settingsHost });
});

it("Settings falls back to Herdr if the dialog itself fails to open", async () => {
  herdr.openOverlay = () => {
    throw new Error("Cannot open dialog");
  };
  await openSettings();
  expect(calls("app.settings")).toHaveLength(1);
});

function settingsPanel() {
  herdr.shared = { layout: "bercail" };
  herdr.props = { ...settingsHost.props, overlay: "o1" };
  return nav();
}

it("Settings keeps the request while Shep is offline and sends it to the backend on retry", async () => {
  const models = [{ id: "models.lead", value: ["opus", "astra"] }];
  const stdout = JSON.stringify({ layout: [{ id: "layout.auto_review", value: false }], models, rules: [] });
  herdr.files = { "/home/me/.config/bercail/config.toml": '[herdr]\nbackend = "box"\n' };
  herdr.exec = (cmd, args) => (said([cmd, ...args]) === "config settings" ? { ...okExec(), stdout } : okExec());
  const panel = settingsPanel();
  await tick();
  expect(herdr.execs.filter((e) => said(e) === "config settings").map(coreOn)).toEqual(["box"]);
  expect(text(panel.render(cx)).join(" ")).toMatch(/box.*opus.*astra/);
  expect(texts()).toContain("Ask Shep");
  el("settings-models.lead").on.on_click({}, cx);
  draw(panel);
  const field = () => herdr.els.find((e) => e.input).input;
  const words = "put 'astra' first; keep opus";
  field().set_value(words);
  field().handlers.submit({}, cx);
  await tick();
  draw(panel);
  expect(asks()).toEqual([]);
  expect(field().value()).toBe(words);
  herdr.terminals = [SHEP("box/t9")];
  field().handlers.submit({}, cx);
  await tick();
  const sent = asks().map((e) => [coreOn(e), ...coreArgv(e)]);
  expect(sent).toEqual([["box", "bercail", "routine", "ask", "--setting", "models.lead", "--", words]]);
  expect(text(panel.render(cx)).join(" ")).toContain("Sent to Shep");
});

it("Tab in Settings reaches the native command even if the other block never loads", async () => {
  const bind = vi.spyOn(cx, "bind_keys");
  const panel = settingsPanel();
  await tick();
  draw(panel);
  expect(texts()).toContain("Open Herdr Settings");
  const host = el("settings-host");
  const context = host.styles.key_context?.[0];
  expect(context).toBeTruthy();
  const bindings = bind.mock.calls[0][0] as { keystroke: string; context: string; action: string }[];
  const tab = bindings.find((b) => b.keystroke === "tab" && b.context === context)!;
  host.on[`on_action:${tab.action}`]({}, cx);
  stroke(panel, "enter");
  expect(herdr.calls).toEqual([
    ["closeOverlay", "o1"],
    ["app.settings", undefined],
  ]);
});

it("Settings drops the embedded page when a resize leaves too little room", async () => {
  const dialog = await openSettings();
  herdr.props = { ...dialog.layout.children[0].content.props, overlay: "o1" };
  const panel = nav();
  draw(panel);
  windowWidth = 510;
  el("settings-host").on.on_size_change?.({ width: 144, height: 620 }, cx);
  expect(calls("closeOverlay")).toEqual([["closeOverlay", "o1"]]);
  await panel.close();
  herdr.send(shepCommand(herdr.calls.at(-1)![0]));
  await tick();
  expect(calls("openOverlay").at(-1)?.[1]).toMatchObject({ kind: "dialog", ...settingsHost });
});

it("Settings closes on a layout switch without taking the new layout's keyboard", async () => {
  const panel = settingsPanel();
  panel.render(cx);
  expect(herdr.calls).toEqual([]);
  herdr.shared.layout = "main";
  expect(text(panel.render(cx))).toEqual([]);
  await panel.close();
  expect(herdr.calls).toEqual([["closeOverlay", "o1"]]);
});

it.each(["escape", "click"])("closing Settings with %s gives / search back to Home", async (how) => {
  await openSettings();
  leave();
  const panel = settingsPanel();
  await tick();
  draw(panel);
  expect(herdr.panelFocused).toBe(true);
  if (how === "click") el("settings-close").on.on_click({}, cx);
  else stroke(panel, "escape");
  expect(calls("closeOverlay")).toEqual([["closeOverlay", "o1"]]);
  leave();
  await panel.close();
  herdr.send(shepCommand(herdr.calls.at(-1)![0]));
  await tick();
  stroke(v, "/");
  expect(calls("openOverlay").at(-1)?.[1].props).toEqual({ role: "search" });
});

it("Home waits for Shep before showing Routines and reads them afresh even when already open", async () => {
  setup({ layout: structuredClone(shipped), terminals: [shep], exec: routinesExec(ROUTINES_VIEW) });
  v = nav();
  v.sync();
  const lists = () => herdr.execs.filter((e) => said(e) === "routine list --json").length;
  for (const count of [1, 2]) {
    const button = homeControl("routines");
    expect(text(button)).toContain("Routines");
    button.on.on_click();
    herdr.send(shepCommand(herdr.calls.at(-1)![0]));
    await tick();
    find(herdr.layout, "sidebar").hidden = true;
    v.sync();
    await tick();
    expect(lists()).toBe(count - 1);
    find(herdr.layout, "sidebar").hidden = false;
    v.sync();
    await tick();
    expect(columns()).toEqual(["shep", "sidebar"]);
    for (const id of ["shep-side", "shep-routines"]) expect(find(herdr.layout, id).hidden).toBeFalsy();
    expect(lists()).toBe(count);
    await v.command("home");
    v.sync();
  }
});

it("bare c opens Shep only on focused Home, not in search, a terminal or a pending switch", async () => {
  setup({ terminals: [shep] });
  const { dialog } = await searchHome();
  stroke(dialog, "c");
  stroke(v, "c");
  expect(columns()).toEqual(["home"]);
  stroke(dialog, "escape");
  await deliverSearch(dialog);
  for (const key of ["ctrl-c", "shift-c", "alt-c", "escape"]) stroke(v, key);
  expect(columns()).toEqual(["home"]);
  stroke(v, "c");
  v.sync();
  expect(calls("pane.focus")).toEqual([["pane.focus", { terminal: "t9" }]]);
  herdr.focused = f({ terminal: "t9" });
  herdr.calls = [];
  stroke(v, "c");
  expect(herdr.calls).toEqual([]);
  await v.command("home");
  v.sync();
  await v.command("goto");
  find(herdr.layout, "sidebar").hidden = true;
  stroke(v, "c");
  find(herdr.layout, "sidebar").hidden = false;
  v.sync();
  expect(calls("mod.open")).toEqual([["mod.open", { name: "picker" }]]);
  stroke(v, "c");
  expect(columns()).toEqual(["sidebar", "work"]);
});

it.each([true, false])("Home reports Shep's state and compose only opens the view (live: %s)", async (live) => {
  setup({ layout: structuredClone(shipped), terminals: live ? [shep] : [] });
  v = nav();
  v.sync();
  await tick();
  const button = homeControl("compose");
  await tick(); // Home reads the ledger before the click.
  herdr.execs = [];
  expect(texts()).toContain(live ? "running" : "stopped");
  if (!live) expect(herdr.els.find((e) => strings(e).includes("stopped")).styles.text_color).toEqual(["ansi3"]);
  expect(under(button).find((e) => strings(e).includes("c"))?.styles.text_color).toEqual(["ansi6"]);
  button.on.on_click();
  herdr.send(shepCommand(herdr.calls.at(-1)![0]));
  await tick();
  v.sync();
  await tick();
  expect(columns()).toEqual(["shep", "sidebar"]);
  expect(calls("pane.focus")).toEqual(live ? [["pane.focus", { terminal: "t9" }]] : []);
  expect(herdr.execs).toEqual([]);
});

async function searchHome() {
  herdr.layout = withView(herdr.layout, "home");
  v = nav();
  v.render(cx);
  await tick();
  stroke(v, "/");
  const overlay = calls("openOverlay").at(-1)?.[1];
  expect(overlay).toMatchObject({ mod: "bercail-shep", kind: "dialog", props: { role: "search" } });
  leave();
  herdr.props = { ...overlay.props, overlay: "o1" };
  const dialog = nav();
  const input = under(dialog.render(cx)).find((e) => e.input)?.input;
  expect(input?.focused).toBe(true);
  const results = (query?: string) => {
    if (query !== undefined) {
      input.set_value(query);
      input.handlers.change({}, cx);
    }
    return under(dialog.render(cx)).filter((e) => e.on.on_click);
  };
  return { dialog, results, enter: () => input.handlers.submit({}, cx) };
}

async function deliverSearch(dialog: any) {
  expect(calls("closeOverlay")).toEqual([["closeOverlay", "o1"]]);
  await dialog.close();
  herdr.send(shepCommand(herdr.calls.at(-1)![0]));
  await tick();
}

it("only bare / on focused Home opens search, and Esc returns the keyboard for another /", async () => {
  const { dialog } = await searchHome();
  stroke(dialog, "escape");
  await deliverSearch(dialog);
  expect(columns()).toEqual(["home"]);
  expect(herdr.panelFocused).toBe(true);
  expect(calls("pane.focus")).toEqual([]);
  stroke(v, "ctrl-/");
  stroke(v, "shift-/");
  expect(calls("openOverlay")).toHaveLength(1);
  stroke(v, "/");
  expect(calls("openOverlay")).toHaveLength(2);
  leave();
  stroke(v, "/");
  for (const view of ["shep", "space"]) {
    herdr.layout = withView(herdr.layout, view);
    stroke(v, "/");
  }
  expect(calls("openOverlay")).toHaveLength(2);
  expect(text(copy("home").render(cx)).join(" ")).toMatch(/\/.*search/i);
});

it.each(["background click", "header click", "palette dismissal", "hidden pane refocus"])(
  "Home takes the keyboard back after %s without a view switch",
  async (path) => {
    let overlays = path === "palette dismissal" ? ["frame-palette"] : [];
    setup({
      layout: structuredClone(shipped),
      terminals: [shep],
      exec: (cmd, args) =>
        cmd === "herdr-app" && args[0] === "status" ? { ...okExec(), stdout: JSON.stringify({ overlays }) } : okExec(),
    });
    v = nav();
    v.render(cx);
    await tick();
    expect(herdr.panelFocused).toBe(true);
    leave(); // Losing GPUI focus doesn't necessarily cause a render.
    const poll = async () => {
      for (const timer of herdr.timers ?? []) timer(cx);
      await tick();
    };
    if (overlays.length) {
      await poll();
      expect(herdr.panelFocused).toBe(false);
      overlays = [];
    }
    if (path === "hidden pane refocus") {
      herdr.focused = f({ pane: "p2", terminal: "t2" });
      v.render(cx);
    }
    await poll();
    expect(herdr.panelFocused).toBe(true);
    stroke(v, "/");
    expect(calls("openOverlay").at(-1)?.[1].props.role).toBe("search");
    leave();
    await poll();
    expect(herdr.panelFocused).toBe(false);
    expect(calls("pane.focus")).toEqual([]);
  },
);

it.each(["the status fails", "the window is inactive"])("Home leaves the keyboard alone while %s", async (why) => {
  setup({
    layout: structuredClone(shipped),
    terminals: [shep],
    exec: () => ({ ...okExec(), stdout: '{"overlays":[]}', code: why === "the status fails" ? 1 : 0 }),
  });
  v = nav();
  v.render(cx);
  await tick();
  leave();
  windowActive = why !== "the window is inactive";
  for (const timer of herdr.timers) timer(cx);
  await tick();
  expect(herdr.panelFocused).toBe(false);
});

it("Home takes the keyboard back only if a terminal hasn't opened during the check", async () => {
  let finish!: (answer: ReturnType<typeof okExec>) => void;
  setup({
    layout: structuredClone(shipped),
    terminals: [shep],
    exec: (cmd) =>
      cmd === "herdr-app" ? new Promise<ReturnType<typeof okExec>>((resolve) => (finish = resolve)) : okExec(),
  });
  v = nav();
  v.render(cx);
  await tick();
  leave();
  for (const timer of herdr.timers ?? []) timer(cx);
  await tick();
  expect(finish).toBeTypeOf("function");
  await v.command("toggle");
  v.render(cx);
  finish({ ...okExec(), stdout: '{"overlays":[]}' });
  await tick();
  expect(columns()).toEqual(["shep", "sidebar"]);
  expect(herdr.panelFocused).toBe(false);
});

it("Home takes / back when Herdr restores the first pane after launch", async () => {
  firstCopy();
  setup({ layout: structuredClone(shipped), focused: null, exec: () => ({ ...okExec(), stdout: '{"overlays":[]}' }) });
  v = nav();
  v.render(cx);
  await tick();
  leave(); // Herdr focuses the pane as the core attaches.
  herdr.focused = f({ pane: "p1" });
  herdr.terminals = [shep];
  v.render(cx);
  for (const timer of herdr.timers) timer(cx);
  await tick();
  stroke(v, "/");
  expect(calls("openOverlay")).toHaveLength(1);
});

it("restoring the first pane leaves the keyboard in an open search", async () => {
  herdr.focused = null;
  await searchHome();
  herdr.focused = f({ pane: "p1" });
  v.render(cx);
  await tick();
  expect(herdr.panelFocused).toBe(false);
});

it.each(["toggle", "goto"])("%s leaves search behind before moving away from Home", async (command) => {
  await searchHome();
  await v.command(command);
  expect(calls("closeOverlay")).toEqual([["closeOverlay", "o1"]]);
  v.sync();
  expect(columns()).toContain(command === "goto" ? "work" : "shep");
});

it("search joins live desk jobs and shell names only to their own machine's existing spaces", async () => {
  const desk = DESK("box/t5", "s1");
  const shell = { address: "box/t1", state: "live", labels: { "herdr.space": "s1", "bercail.space_name": "Alias" } };
  herdr.spaces = [
    { ...SPACES[0], name: "Notes" },
    { id: "box/s1", machine: "box", name: "Project", tabs: [] },
  ];
  herdr.terminals = [
    {
      ...desk,
      name: "Lead",
      labels: { ...desk.labels, "bercail.issue": "app-58", "bercail.issue_title": "Fix login" },
    },
    shell,
    { ...DESK("t6", "s1"), state: "exited", name: "Ghost" },
    { ...DESK("t7", "gone"), name: "Ghost" },
    { ...shell, address: "t1", state: "exited", labels: { "herdr.space": "s1", "bercail.space_name": "Ghost" } },
    { ...desk, address: "t8", labels: { ...desk.labels, "bercail.role": "builder", "bercail.issue": "Ghost" } },
  ];
  const { dialog, results, enter } = await searchHome();
  expect(results()).toHaveLength(2);
  for (const query of ["T5", "lEaD", "APP-58", "fix LOGIN", "proJ", "alias"]) {
    const rows = results(query);
    expect(rows, query).toHaveLength(1);
    expect(text(rows[0]).join(" ")).toContain("box/t5");
  }
  expect(results("Ghost")).toHaveLength(0);
  expect(text(dialog.render(cx))).toContain("No matches");
  enter();
  expect(calls("closeOverlay")).toEqual([]);
  herdr.terminals = [];
  expect(results("app-58")).toHaveLength(0);
  expect(results("alias")).toHaveLength(0);
});

async function deliverDesk() {
  const [action] = herdr.calls.at(-1)!;
  expect(action).toMatch(/^bercail-desk\./);
  // @ts-expect-error Herdr loads this mod as plain JavaScript.
  const { default: Desk } = await import("../bercail/mods/bercail-desk/main.js");
  const desk = new Desk();
  herdr.props = { role: "header" };
  desk.init({}, cx);
  await desk.command(action.slice("bercail-desk.".length));
}

it("search arrows and Enter open the selected desk after both columns show, even if spaces reorder", async () => {
  herdr.spaces = [
    { ...SPACES[0], name: "Left" },
    { ...SPACES[1], id: "box/s2", name: "Right", machine: "box" },
  ];
  herdr.terminals = [DESK("t4", "s1"), DESK("box/t5", "s2")];
  const { dialog, results, enter } = await searchHome();
  stroke(dialog, "down");
  herdr.spaces.reverse();
  results();
  enter();
  await deliverSearch(dialog);
  find(herdr.layout, "work").hidden = true;
  v.sync();
  expect(herdr.calls.some(([cmd]) => cmd.startsWith("bercail-desk."))).toBe(false);
  find(herdr.layout, "work").hidden = false;
  v.sync();
  await deliverDesk();
  expect(calls("space.select")).toEqual([["space.select", { id: "box/s2" }]]);
  expect(calls("pane.focus")).toEqual([
    ["pane.focus", { pane: "p1" }],
    ["pane.focus", { terminal: "box/t5" }],
  ]);
});

it.each(["replaced", "exited", "removed", "closed"])(
  "search never opens another job when a desk is %s before delivery",
  async (change) => {
    herdr.terminals = [DESK("t5", "s2")];
    const { dialog, results, enter } = await searchHome();
    results("t5");
    enter();
    await deliverSearch(dialog);
    v.sync();
    herdr.terminals = change === "removed" ? [] : [{ ...DESK("t5", "s2"), state: "exited" }];
    if (change === "replaced") herdr.terminals.push(DESK("t6", "s2"));
    if (change === "closed") herdr.spaces = [SPACES[0]];
    await deliverDesk();
    expect(runs()).toHaveLength(0);
    expect(calls("pane.focus")).toEqual([["pane.focus", { pane: "p1" }]]);
    if (change === "closed")
      expect(herdr.notes.at(-1)).toMatchObject({ body: expect.stringMatching(/space.*closed/i) });
    else expect(calls("space.select")).toEqual([["space.select", { id: "s2" }]]);
  },
);

it("clicking a plain search result goes to its space, not the keyboard selection or the native picker", async () => {
  herdr.spaces = [
    { ...SPACES[0], name: "Code" },
    { ...SPACES[1], name: "Notes" },
  ];
  const { dialog, results } = await searchHome();
  results()
    .find((e) => text(e).join(" ").includes("Notes"))
    .on.on_click({}, cx);
  await deliverSearch(dialog);
  v.sync();
  expect(columns()).toEqual(["sidebar", "work"]);
  await deliverDesk();
  expect(calls("pane.focus")).toEqual([["pane.focus", { pane: "p1" }]]);
  expect(calls("space.select")).toEqual([["space.select", { id: "s2" }]]);
  expect(calls("mod.open")).toEqual([]);
});

it("every desk and Shep key reaches one shown command reader in each view", async () => {
  // The desk's header is hidden outside a space; a `keys` copy takes its keys there.
  const shown = (n: any, out: any[] = []) => {
    if (!n || n.hidden) return out;
    if (n.content?.mod) out.push(n.content);
    for (const c of n.children ?? []) if (n.type !== "stack" || c.id === n.active) shown(c, out);
    return out;
  };
  const TAKES: Record<string, string[]> = {
    "bercail-desk": ["header", "keys"],
    "bercail-shep": ["nav"],
    "bercail-review": [],
  };
  for (const view of ["home", "shep", "space"]) {
    const copies = shown(withView(structuredClone(shipped), view));
    for (const [key, action] of Object.entries<string>(keys)) {
      const mod = action.split(".")[0];
      if (!(mod in TAKES)) continue;
      const n = copies.filter(
        (c) => c.mod === mod && TAKES[mod].includes(c.props?.role ?? (mod === "bercail-shep" ? "nav" : "header")),
      ).length;
      expect(n, `${view} view: ${key} (${action}) reaches ${n} copies of ${mod}`).toBe(1);
    }
  }
  // Ctrl(+Shift)+Up/Down stay the program's: Pi jumps between prompts with them.
  for (const k of ["ctrl-up", "ctrl-down", "ctrl-shift-up", "ctrl-shift-down", "escape", "esc", "/"])
    expect(keys[k], `${k} is bound: ${keys[k]}`).toBeFalsy();
});

it.each(["home", "shep"])("a desk key from %s reaches the desk after the keyboard", async (view) => {
  // A key that moves the keyboard (an agent) has the last word.
  setup({ terminals: [shep], focused: f({ terminal: "t9" }) });
  herdr.layout = withView(herdr.layout, view);
  v = nav();
  v.sync();
  v.back.s1 = { pane: "p1" };
  herdr.calls = [];
  await v.command("desk:agent-next");
  expect(viewOf(herdr.layout), "a desk key must show the space view").toBe("space");
  expect(calls("bercail-desk.agent-next"), "the desk key went out before the space view showed").toHaveLength(0);
  v.sync();
  const order = herdr.calls.map(([n]) => n).filter((n) => n === "pane.focus" || n.startsWith("bercail-desk."));
  expect(order, "keyboard back, then the key").toEqual(["pane.focus", "bercail-desk.agent-next"]);
  v.sync();
  expect(calls("bercail-desk.agent-next"), "the key was replayed twice").toHaveLength(1);
  // In the space view the key goes straight on; a switch that never showed drops it.
  herdr.calls = [];
  await v.command("desk:space-prev");
  expect(
    herdr.calls.map(([n]) => n),
    "space view: straight to the desk",
  ).toEqual(["bercail-desk.space-prev"]);
  herdr.layout = withView(herdr.layout, "shep");
  v.sync();
  await v.command("desk:review");
  herdr.layout = withView(herdr.layout, "shep"); // the switch never landed
  v.pending.at -= 3000;
  v.sync();
  herdr.layout = withView(herdr.layout, "space");
  v.sync();
  expect(calls("bercail-desk.review"), "a key whose view switch never showed must not replay later").toHaveLength(0);
});

it.each(["ctrl-space", "ctrl-shift-j"])(
  "%s from Home restores the pane before calling its destination",
  async (key) => {
    setup({ layout: structuredClone(shipped), terminals: [shep] });
    v = nav();
    v.sync();
    const dest = key === "ctrl-space" ? ["mod.open", { name: "picker" }] : ["bercail-spaces.review-next", undefined];
    herdr.send(shepCommand(keys[key]));
    await tick();
    // The hide arrived before the two shows.
    const shown = structuredClone(herdr.layout);
    for (const id of ["work", "sidebar"]) find(herdr.layout, id).hidden = true;
    v.sync();
    expect(calls(dest[0] as string)).toEqual([]);
    expect(calls("pane.focus")).toEqual([]);
    find(herdr.layout, "sidebar").hidden = false;
    await v.command(shepCommand(keys[key]));
    expect(calls(dest[0] as string), "a repeat bypassed the handoff").toEqual([]);
    herdr.layout = shown;
    v.sync();
    expect(columns()).toEqual(["sidebar", "work"]);
    expect(herdr.calls.slice(-2)).toEqual([["pane.focus", { pane: "p1" }], dest]);
  },
);

it.each(["home", "space"])("a picker request from %s waits for the earlier toggle to land", async (view) => {
  setup({ layout: withView(structuredClone(shipped), view), terminals: [shep] });
  v = nav();
  v.sync();
  const before = structuredClone(herdr.layout);
  await v.command("toggle");
  const toggled = herdr.layout;
  if (view === "home") find(before, "home").hidden = true;
  herdr.layout = before;
  await v.command("goto");
  v.sync();
  expect(calls("mod.open")).toEqual([]);
  expect(calls("pane.focus")).toEqual([]);
  herdr.layout = toggled;
  v.sync();
  v.sync();
  expect(columns()).toEqual(["sidebar", "work"]);
  expect(calls("mod.open")).toHaveLength(1);
  expect(herdr.calls.slice(-2)).toEqual([
    ["pane.focus", { pane: "p1" }],
    ["mod.open", { name: "picker" }],
  ]);
});

it.each(["shown", "exited", "hidden", "removed"])(
  "a Home pick restores the visible block or a pane when the last sibling is %s, then visits the desk",
  async (state) => {
    const builder = { ...DESK("t6", "s1"), parent: "t5" };
    builder.labels["bercail.role"] = "bstack-builder-gpt";
    const terminals = [shep, DESK("t5", "s1"), builder, { ...builder, address: "t7" }];
    setup({ terminals, focused: f({ terminal: "t5" }), layout: withView(herdr.layout, "space") });
    showDesk("t5");
    v = nav();
    v.render(cx);
    v.render(cx);
    showDesk("t6");
    herdr.focused = f({ terminal: "t6" });
    v.render(cx);
    herdr.focused = f({ terminal: "t7" }); // an overlay, not the selected desk block
    v.render(cx);
    await v.command("toggle");
    v.render(cx);
    const stack = find(herdr.layout, "agent-stack");
    if (state === "exited") builder.state = "finished";
    if (state === "hidden") stack.active = "desk-t5";
    if (state === "removed") stack.children.pop();
    await v.command("pick:s1:t5");
    v.render(cx);
    const target = state === "shown" ? { terminal: "t6" } : { pane: "p1" };
    const visit = ["bercail-desk.visit:s1:t5", undefined];
    expect(herdr.calls.slice(-2)).toEqual([["pane.focus", target], visit]);
    herdr.focused = f({ terminal: "t9" }); // focus still on Shep a frame later
    v.render(cx);
    expect(calls("pane.focus").at(-1)?.[1]).toEqual(target);
  },
);

it("a desk that closed while Home was open gives way to the active pane before the picker", async () => {
  setup({ terminals: [shep, DESK("t5", "s1")], focused: f({ terminal: "t5" }) });
  showDesk("t5");
  herdr.layout = withView(herdr.layout, "space");
  v = nav();
  v.sync();
  v.sync();
  await v.command("home");
  v.sync();
  herdr.terminals = [shep];
  herdr.focused = f({ pane: "p1" });
  await v.command("goto");
  v.sync();
  expect(herdr.calls.slice(-2)).toEqual([
    ["pane.focus", { pane: "p1" }],
    ["mod.open", { name: "picker" }],
  ]);
});

it("Home stays full width after Herdr toggles the sidebar", () => {
  setup({ layout: structuredClone(shipped) });
  v = nav();
  v.sync();
  find(herdr.layout, "sidebar").hidden = false;
  v.sync();
  expect(columns()).toEqual(["home"]);
});

it("Ctrl+Space opens Herdr's Go to… search; from Shep, over the space view", async () => {
  // Ctrl+Space opens Herdr's own Go to… search (the picker mod), never Shep. In the space
  // view at once; from the Shep view over the space view, after the keyboard is back,
  // so the space picked there is the one that shows.
  expect(keys["ctrl-space"], "Ctrl+Space is").toBe("bercail-shep.goto");
  setup({ terminals: [shep], focused: f({ pane: "p1" }) });
  herdr.layout = withView(herdr.layout, "space");
  v = nav();
  v.sync();
  herdr.calls = [];
  await v.command("goto");
  expect(herdr.calls, "space view: the picker at once").toEqual([["mod.open", { name: "picker" }]]);
  herdr.layout = withView(herdr.layout, "shep");
  herdr.focused = f({ terminal: "t9" });
  v.sync();
  herdr.calls = [];
  await v.command("goto");
  expect(viewOf(herdr.layout), "Ctrl+Space from Shep must leave the Shep view").toBe("space");
  expect(calls("mod.open"), "the picker opened before the space view showed").toHaveLength(0);
  v.sync();
  expect(
    herdr.calls.map(([n]) => n).filter((n) => n === "pane.focus" || n === "mod.open"),
    "keyboard back, then the picker",
  ).toEqual(["pane.focus", "mod.open"]);
  expect(calls("mod.open")[0][1], "the native picker").toEqual({ name: "picker" });
});

it("the dialog's bar closes back to where the keyboard was, or shows the space", async () => {
  // The agent dialog's bar: close puts the keyboard back; "Show in space" goes there.
  setup({
    terminals: [{ address: "t6", state: "live", labels: {} }],
    spaces: [{ id: "s2", name: "two", tabs: [] }],
    props: { role: "modal", terminal: "t6", overlay: "o1", back: { pane: "p1", terminal: "t1" } },
  });
  v = nav();
  await v.close();
  expect(calls("pane.focus").at(-1)?.[1], "close restores").toEqual({ pane: "p1" });
  herdr.calls = [];
  herdr.terminals[0].labels = { "bercail.space": "s2" };
  herdr.els.length = 0;
  v.render(cx);
  herdr.els.find((e) => e.id === "modal-space").on.on_click();
  await v.close();
  const names = herdr.calls.map(([n]) => n).join();
  expect(names, "Show in space ran").toBe("closeOverlay,space.select,layout.hide,layout.show,agent.focus");
  expect(viewOf(herdr.layout), "Show in space must show the space view").toBe("space");
  for (const [role, title] of [
    ["agent", "Desk"],
    ["explore", "Explore session"],
  ]) {
    herdr.terminals[0].labels["bercail.role"] = role;
    herdr.els.length = 0;
    v.render(cx);
    expect(
      herdr.els.some((e) => e.kids.includes(title)),
      title,
    ).toBe(true);
  }
});

it("the sidebar has one list, only in a desk, and takes / only with focus", () => {
  const sidebar = find(shipped, "sidebar");
  expect(sidebar.children.map((n: any) => n.content?.mod)).toEqual([
    "sheet-side",
    "bercail-shep",
    "bercail-spaces",
    "sheet-side",
  ]);
  const lead = DESK("box/t1", "s1", "app-1");
  setup({
    spaces: [{ id: "box/s1", machine: "box", name: "task", tabs: [], active: true }],
    terminals: [lead],
  });
  const sp = new Spaces();
  sp.init({}, cx);
  const showsList = () => text(sp.render()).includes("Desks");
  expect(showsList(), "Shep").toBe(false);
  herdr.layout = withView(herdr.layout, "space");
  expect(showsList()).toBe(true);
  const side = under(sp.render()).find((e) => e.styles.track_focus);
  const key = (keystroke: string) => side.on.on_key_down({ keystroke }, cx);
  key("/");
  side.on["on_mouse_down:left"]();
  key("escape");
  expect(herdr.calls).toEqual([]);
  key("/");
  expect(herdr.calls).toEqual([["bercail-shep.search", undefined]]);
  lead.labels["bercail.role"] = "explore";
  expect(showsList(), "main checkout").toBe(false);
  herdr.terminals = [DESK("t1", "s1", "app-1")];
  expect(showsList(), "plain shell, same space id elsewhere").toBe(false);
});

it.each(["/w/app.two", "/w/app"])("a live lead without a job in %s cannot show the desk list", (folder) => {
  setup({
    layout: withView(structuredClone(shipped), "space"),
    spaces: [{ ...SPACES[0], folder, name: "scratch", active: true }],
    panes: [{ ...PANES[0], cwd: "/w/app.two" }],
    terminals: [DESK("t3", "s1")],
  });
  const sp = new Spaces();
  sp.init({}, cx);
  expect(text(sp.render())).not.toContain("Desks");
});

it("clicking Other spaces shows the space; other layouts only select", async () => {
  setup({
    layout: withView(structuredClone(shipped), "space"),
    spaces: [
      { id: "s1", name: "one", tabs: [] },
      { id: "s2", name: "two", tabs: [], active: true },
    ],
    terminals: [DESK("t2", "s2", "app-2")],
  });
  const sp = new Spaces();
  sp.init({}, cx);
  herdr.els.length = 0;
  sp.render(cx);
  const rowEl = herdr.els.find((e) => e.id === "space-s1");
  rowEl.on["on_mouse_down:left"]();
  rowEl.on["on_mouse_up:left"](null, cx);
  expect(calls("space.select"), "a click on the space").toEqual([["space.select", { id: "s1" }]]);
  expect(viewOf(herdr.layout), "a click on the space").toBe("space");
  // Herdr's own layouts have no Shep view: the click only selects.
  setup({ layout: { id: "root", children: [{ id: "sidebar", size: { px: 268 } }] } });
  rowEl.on["on_mouse_down:left"]();
  rowEl.on["on_mouse_up:left"](null, cx);
  expect([...calls("layout.hide"), ...calls("layout.show")], "a layout without the views").toEqual([]);
});

it("the Decisions panel shows each decision's brief, Shep's pick, its state and times, with a picker only when fresh", async () => {
  // Cards from a fixed ledger: the space as Herdr names it, size and stakes, the ask, Shep's
  // brief and recommendation, the choices, stale and unknown said plainly, and the times.
  setup({ exec: panelExec(PANEL_VIEW), spaces: [{ id: "sp1", name: "Guard-empty-secret_Bercail", tabs: [] }] });
  const d = copy("decisions");
  await tick();
  settle(d);
  herdr.els.length = 0;
  d.render(cx);
  const all = texts();
  for (const want of [
    "REVIEW · Guard-empty-secret_Bercail · 347 lines · high-stakes",
    "LGTM to land it?",
    "The guard now blocks empty secrets.",
    "★ LGTM: tests pass",
    "1 LGTM ★",
    "2 Not yet",
    "Answer LGTM",
    "stale: the staged change, the base",
    "Warning: desk t9 is gone or not live at its recorded address.",
    "PLAN · app",
    "can't check: the repo's policy could not be read",
    "No choices: answer Shep in chat.",
  ])
    expect(all, `missing "${want}" in ${JSON.stringify(all)}`).toContain(want);
  // The full reason is the state line's tooltip.
  expect([tip("decision-state-Q2@3"), tip("decision-state-Q3@1")], "why stale, why unknown").toEqual([
    "Changed since Shep asked: the staged change, the base. Shep must ask again.",
    "Can't check it now: the repo's policy could not be read.",
  ]);
  expect(
    all.some((x) => x.startsWith("3 waiting on you")),
    "no count in",
  ).toBeTruthy();
  expect(all, "the asked time").toContainEqual(expect.stringMatching(/^asked (2026-11-14 )?\d\d:\d\d$/));
  expect(all, "the checked time").toContainEqual(expect.stringMatching(/^checked (2026-11-14 )?\d\d:\d\d$/));
  // Tokens are the ledger's keys, never something to read.
  expect(
    all.some((x) => /Q\d+@\d+/.test(x)),
    "a token is shown",
  ).toBeFalsy();
  // Only the fresh card's choices and answer click; a stale card discusses, asks again or closes, an unknown one discusses or closes.
  expect(clicks(), "card buttons").toEqual([
    "decision-choice-Q1@1-0",
    "decision-choice-Q1@1-1",
    "decision-discuss-Q1@1",
    "decision-close-Q1@1",
    "decision-accept-Q1@1",
    "decision-discuss-Q2@3",
    "decision-reask-Q2@3",
    "decision-close-Q2@3",
    "decision-discuss-Q3@1",
    "decision-close-Q3@1",
  ]);
  // A space Herdr no longer shows is said so.
  expect(cardWords(card("Q4@1", { change: { lines: 347, stakes: "high" } }), []).title, "closed space").toEqual(
    "REVIEW · bercail.guard (its space is closed) · 347 lines · high-stakes",
  );
  // A desk problem is a warning on a card that can still be answered.
  const warned = card("Q5@1", { warnings: ["no desk: bound to the repo and issue only"] });
  expect([cardWords(warned).word, cardWords(warned).warnings, answerable(warned)], "a warned card").toEqual([
    null,
    ["Warning: no desk: bound to the repo and issue only."],
    true,
  ]);
});

it("a card bound to a trail links the trail's page; a card bound to a beads issue has no link", async () => {
  const url = "https://entire.com/et/lab/-/trails/7";
  const view = { ...PANEL_VIEW, cards: [card("Q1@1", { target: { ...card("Q1@1").target, url } }), card("Q2@1")] };
  setup({ terminals: [shep], exec: panelExec(view) });
  const d = copy("decisions");
  await tick();
  settle(d);
  herdr.els.length = 0;
  d.render(cx);
  expect(
    herdr.els.filter((e) => e.id?.startsWith("decision-trail-")).map((e) => e.id),
    "trail links",
  ).toEqual(["decision-trail-Q1@1"]);
  const opened: any[] = [];
  herdr.els
    .find((e) => e.id === "decision-trail-Q1@1")
    .on.on_click(null, { ...cx, open_url: (u: any) => opened.push(u) });
  expect(opened, "Open trail").toEqual([url]);
  expect(answers(), "opening the trail answers nothing").toEqual([]);
});

it("a land card the person shipped shows how far its chain got, offers no choice, and counts as waiting on no one", async () => {
  const land = (token: any, landing: any) =>
    card(token, { kind: "land", options: ["Ship it", "Not yet"], status: "landing", landing });
  const view = {
    ...PANEL_VIEW,
    cards: [
      land("Q1@1", { step: null, detail: null, at: null }),
      land("Q2@1", { step: "ci", detail: "waiting for CI (1 of 2 runs passed)", at: "2026-11-14T12:00:00Z" }),
      card("Q3@1"),
    ],
  };
  setup({ terminals: [shep], exec: panelExec(view) });
  const d = copy("decisions");
  await tick();
  settle(d);
  herdr.els.length = 0;
  d.render(cx);
  const all = texts();
  for (const want of ["landing: picked; waiting for its worker", "landing: at its ci step"])
    expect(all, `missing "${want}" in ${JSON.stringify(all)}`).toContain(want);
  expect([tip("decision-state-Q1@1"), tip("decision-state-Q2@1")], "how far each got").toEqual([
    "You shipped it. Picked; waiting for its worker to start.",
    "You shipped it. Landing, at its ci step: waiting for CI (1 of 2 runs passed). Shep tells you how it ends.",
  ]);
  expect(cardWords(view.cards[1]).word, "its state").toEqual("landing");
  expect(answerable(view.cards[1]), "no pick on a landing card").toEqual(false);
  expect(
    clicks().filter((id) => /Q[12]@1/.test(id) && !id.includes("discuss")),
    "no choice or answer button on a landing card",
  ).toEqual([]);
  expect(
    all.some((x) => x.startsWith("1 waiting on you")),
    "a landing card counts as waiting",
  ).toBeTruthy();
});

it("a push question's card names the choice that approves the push, its remote and its refs", async () => {
  const push = {
    approves: "Push it",
    remote: "origin",
    refs: ["refs/heads/master"],
    url: "git@example.invalid:team/app.git",
  };
  const view = { ...PANEL_VIEW, cards: [card("Q1@1", { push }), card("Q2@1")] };
  setup({ terminals: [shep], exec: panelExec(view) });
  const d = copy("decisions");
  await tick();
  settle(d);
  herdr.els.length = 0;
  d.render(cx);
  const line =
    'Picking "Push it" lets Shep push the answered commit to origin (git@example.invalid:team/app.git): refs/heads/master, once.';
  expect(
    texts().filter((x) => x.startsWith("Picking ")),
    "only the push card says what it approves",
  ).toEqual([line]);
  expect(cardWords(card("Q2@1")).push, "no push line without a push").toEqual(null);
  // A push of a policy change says it trusts the new file, by its hash.
  const trusts = cardWords(card("Q3@1", { push: { ...push, policyTrust: "ab".repeat(32) } })).push;
  expect(trusts, "the trust it carries").toEqual(
    `${line} Once it is on the trunk, it trusts the commit's .bercail/policy.toml, sha256 ${"ab".repeat(32)}, as bercail policy trust would.`,
  );
  // A release card names the one commit it pushes, whatever its checkout's HEAD.
  const commit = "c".repeat(40);
  expect(
    cardWords(card("Q4@1", { push: { ...push, refs: ["refs/tags/v1.0.0"], commit } })).push,
    "the commit a release card tags",
  ).toEqual(
    `Picking "Push it" lets Shep push commit ${commit} to origin (git@example.invalid:team/app.git): refs/tags/v1.0.0, once.`,
  );
});

it("a long choice can wrap on its chip and Answer button, with the full choice on hover", async () => {
  const choice = "Keep the current ordering for all six cards";
  const d = await shown([card("Q1@1", { options: ["LGTM", choice] })]);
  const chip = "decision-choice-Q1@1-1";
  const answer = "decision-accept-Q1@1";
  clickOn(chip);
  draw(d);
  for (const id of [chip, answer]) {
    expect(el(id).styles, id).toMatchObject({ min_w_0: [], tooltip: [choice] });
  }
  clickOn(answer);
  await tick();
  expect(answers().map((a) => a.choice)).toEqual([choice]);
});

it("Enter answers with Shep's pick, keys move between cards and choices, and a stale card answers nothing", async () => {
  setup({ terminals: [shep], exec: panelExec(PANEL_VIEW) });
  const d = copy("decisions");
  await tick();
  settle(d);
  // A click on a choice selects it and puts the keyboard in the panel; it records nothing.
  herdr.els.length = 0;
  d.render(cx);
  herdr.els.find((e) => e.id === "decision-choice-Q1@1-1").on.on_click(null, cx);
  expect(herdr.panelFocused, "a click in the panel must give it the keyboard").toBeTruthy();
  expect(answers(), "a choice click alone").toEqual([]);
  press(d, "1", "enter");
  await tick();
  press(d, "right", "enter");
  await tick();
  press(d, "left", "2", "enter");
  await tick();
  expect(
    answers().map((a) => [a.token, a.choice, a.source]),
    "answers",
  ).toEqual([
    ["Q1@1", "LGTM", "panel picker"],
    ["Q1@1", "Not yet", "panel picker"],
    ["Q1@1", "Not yet", "panel picker"],
  ]);
  expect(new Set(answers().map((a) => a.requestId)).size, "each pick needs its own request id").toBe(3);
  // The stale card and the card with no choices: Enter and number keys record nothing.
  herdr.execs = [];
  press(d, "down", "1", "enter", "down", "enter");
  await tick();
  expect(answers(), "answers from a stale or choiceless card").toEqual([]);
  // d discusses the card the keys are on.
  press(d, "d");
  await tick();
  const run = herdr.execs.find((e) => e[0] === "hc" && e[1] === "run");
  expect(run, "d discusses the selected card").toContain("bercail.question=Q3@1");
  // A refused pick says why on the panel.
  setup({ terminals: [shep], exec: panelExec(PANEL_VIEW, { accepted: false, reason: "question is answered" }) });
  const d2 = copy("decisions");
  await tick();
  settle(d2);
  press(d2, "down", "enter");
  for (let i = 0; i < 5; i++) await tick();
  herdr.els.length = 0;
  d2.render(cx);
  expect(texts(), "no refusal shown").toContain("Not recorded: question is answered.");
});

it("the Decisions panel shows when it has the keyboard and lists only the keys the selected card takes; Esc gives the keyboard to Shep", async () => {
  clock = () => Date.parse("2026-11-14T21:00:00.000Z") + later; // the default's deadline has passed
  const past = "2026-11-14T20:30:00.000Z";
  const view = {
    ...PANEL_VIEW,
    cards: [
      card("Q1@1"),
      card("Q2@3", { status: "stale", reasons: ["base changed"] }),
      card("Q4@1", { kind: "planning", deadline: past, defaulted: { choice: "LGTM", at: past } }),
      card("Q5@1", {
        kind: "guard",
        options: ["Allow", "Deny"],
        recommendation: null,
        status: "stale",
        guard: { expires: past, defaults: false },
      }),
      card("Q6@1", {
        kind: "planning",
        options: [...Array(10)].map((_, i) => `o${i + 1}`),
        recommendation: { choice: "o1", why: "first" },
      }),
    ],
  };
  setup({ terminals: [shep], exec: panelExec(view) });
  const d = copy("decisions");
  await tick();
  const shown = () => {
    herdr.els.length = 0;
    d.render(cx);
    const by = (id: any) => herdr.els.find((e) => e.id === id).styles.border_color?.[0];
    return { root: by("decisions-root"), q1: by("decision-Q1@1"), q2: by("decision-Q2@3"), texts: texts() };
  };
  const hint = (first: any, label: any) => {
    const all = shown().texts;
    const want = [first, "d discuss · x close · ↑↓ card · Esc Shep"].filter(Boolean);
    const at = all.indexOf("keys");
    expect(all.slice(at + 2, at + 2 + want.length), label).toEqual(want); // after "keys" and the checked time
  };
  // Without the keyboard: no accent, no solid card border, and how to get the keys.
  let s: any = shown();
  expect([s.root, s.q1, s.q2], "borders without the keyboard").toEqual(["background", "border", "border"]);
  expect(s.texts, "unfocused hint").toContain("Click a card to use keys");
  expect(s.texts, "unfocused hint").not.toContainEqual(expect.stringMatching(/Esc|Enter /));
  // A click in the panel gives it the keyboard and redraws it at once.
  let redraws = 0;
  const counting = { ...cx, notify: () => redraws++ };
  const look = () => herdr.timers.forEach((f: any) => f(counting));
  look();
  expect(redraws, "a redraw with nothing changed").toEqual(0);
  herdr.els.find((e) => e.id === "decisions-root").on["on_mouse_down:left"]({}, counting);
  expect([herdr.panelFocused, redraws], "a press in the panel: nothing moves yet").toEqual([true, 0]);
  look();
  expect(redraws, "no redraw while the button is down").toEqual(0);
  herdr.els.find((e) => e.id === "decisions-root").on.on_window_mouse_up({}, counting);
  expect(redraws, "the release").toEqual(1);
  // With it: an accent top edge, the chosen card solid (the first key only settles the
  // panel; ↓ chooses Q1), and its keys, then any card's.
  settle(d);
  press(d, "down");
  s = shown();
  expect([s.root, s.q1, s.q2], "borders with the keyboard").toEqual(["accent", "solid", "border"]);
  expect(s.texts, "focused header").toContain("keys");
  expect(s.texts, "focused header").not.toContain("Click a card to use keys");
  // Enter names no choice: a label can be any length, and the card shows the pick.
  hint("Enter answer · 1-2 choice", "a fresh card");
  // A stale card takes no pick, only Ask again.
  press(d, "down");
  s = shown();
  expect([s.q1, s.q2], "the selection moved").toEqual(["border", "solid"]);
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
  press(d, "down", "1");
  hint("Enter answer · ←→ 1-9 choice", "ten choices");
  // While a record is on its way, nothing else records.
  press(d, "enter");
  s = shown().texts;
  expect(s, "hint while recording").toEqual(
    expect.arrayContaining(["←→ 1-9 choice", "d discuss · ↑↓ card · Esc Shep"]),
  );
  expect(s, "hint while recording").not.toContainEqual(expect.stringMatching(/^Enter/));
  for (let i = 0; i < 5; i++) await tick();
  // Esc puts the keyboard in Shep's terminal, as the Shep view does.
  herdr.calls = [];
  press(d, "escape");
  expect(calls("pane.focus"), "Esc").toEqual([["pane.focus", { terminal: "t9" }]]);
  // Herdr does not redraw a mod the keyboard left (a click in Shep, Esc): the panel looks.
  redraws = 0;
  look();
  expect(redraws, "a redraw while the panel still has the keyboard").toEqual(0);
  herdr.panelFocused = false;
  look();
  expect(redraws, "no redraw once the keyboard left").toEqual(1);
  expect(shown().texts, "the cue stays after the keyboard left").toContain("Click a card to use keys");
  // With no Shep, Esc has nowhere to go and is not offered.
  herdr.terminals = [];
  herdr.panelFocused = true;
  herdr.calls = [];
  press(d, "escape");
  expect(calls("pane.focus"), "Esc with no Shep").toEqual([]);
  expect(
    shown().texts.some((x) => x.includes("Esc")),
    "Esc offered with no Shep",
  ).toBeFalsy();
});

it("a card with no recommendation waits for a pick before Enter answers", async () => {
  const view = { ...PANEL_VIEW, cards: [card("Q1@1", { recommendation: null })] };
  setup({ terminals: [shep], exec: panelExec(view) });
  const d = copy("decisions");
  await tick();
  settle(d);
  press(d, "down", "enter");
  await tick();
  expect(answers(), "Enter with nothing picked").toEqual([]);
  herdr.els.length = 0;
  d.render(cx);
  expect(texts(), "the answer button waits for a pick").toContain("Pick a choice");
  expect(
    herdr.els.find((e) => e.id === "decision-accept-Q1@1")?.on.on_click,
    "the answer button clicks",
  ).toBeUndefined();
  press(d, "2", "enter");
  await tick();
  expect(
    answers().map((a) => a.choice),
    "the picked choice",
  ).toEqual(["Not yet"]);
});

it("no card is chosen until the person chooses one, and when the chosen card leaves none is", async () => {
  const guard = card("Q2@1", {
    kind: "guard",
    options: ["Allow", "Deny"],
    recommendation: null,
    change: null,
    guard: { expires: "2099-01-01T00:00:00.000Z", defaults: false },
  });
  const view = { ...PANEL_VIEW, cards: [card("Q1@1"), guard] };
  setup({ terminals: [shep], exec: panelExec(view) });
  const d = copy("decisions");
  await tick();
  settle(d);
  press(d, "enter", "x");
  await tick();
  expect(answers(), "keys with no card chosen").toEqual([]);
  // Q1 is chosen, then leaves on a reload: the keys do not move on to the guard card.
  press(d, "down");
  herdr.exec = panelExec({ ...view, cards: [guard] });
  await loadDecisions();
  press(d, "1", "enter", "x");
  await tick();
  expect(answers(), "keys after the chosen card left").toEqual([]);
});

// An open panel with the keyboard on the first card.
const choosing = async (cards = [card("Q1@1"), card("Q2@1"), card("Q3@1")]) => {
  const d = await shown(cards);
  find(herdr.layout, "shep-side").hidden = false;
  find(herdr.layout, "shep-decisions").hidden = false;
  clickOn(`decision-${cards[0].token}`);
  settle(d);
  return d;
};
const chosen = () =>
  herdr.els.filter((e) => /^decision-Q\d+@\d+$/.test(e.id) && e.styles.border_color[0] === "solid").map((e) => e.id);

it("an accepted pick reveals the next pickable card before the refresh, without answering it", async () => {
  const next = card("Q3@1", { change: { stakes: "high" } });
  const d = await choosing([card("Q1@1"), card("Q2@1", { status: "stale" }), next]);
  const refresh = Promise.withResolvers<void>();
  herdr.exec = async (cmd, args) => {
    if (said([cmd, ...args]) === "shep question panel") await refresh.promise;
    return panelExec({ ...PANEL_VIEW, cards: [next] })(cmd, args);
  };
  herdr.scrolls = [];
  press(d, "enter");
  await tick();
  draw(d);
  expect(herdr.execs.filter((e) => said(e) === "shep question panel")).toHaveLength(2);
  expect([chosen(), herdr.scrolls]).toEqual([["decision-Q3@1"], [2]]);
  expect(reads("Q3@1")).toContain("Pick a choice");
  press(d, "enter");
  refresh.resolve();
  await tick();
  draw(d);
  expect(chosen()).toEqual(["decision-Q3@1"]);
  expect(answers().map((a) => a.token)).toEqual(["Q1@1"]);
  expect(calls("pane.focus")).toEqual([]);
});

it("an accepted pick wraps past busy cards and preserves the next card's earlier choice", async () => {
  const d = await choosing();
  const first = Promise.withResolvers<void>();
  herdr.exec = async (cmd, args) => {
    if (said([cmd, ...args]).startsWith("shep question answer ") && JSON.parse(args.at(-1)!).token === "Q1@1")
      await first.promise;
    return panelExec({ ...PANEL_VIEW, cards: [card("Q1@1"), card("Q2@1")] })(cmd, args);
  };
  press(d, "enter", "down", "2", "down");
  clickOn("decision-accept-Q3@1");
  await tick();
  draw(d);
  expect(chosen()).toEqual(["decision-Q2@1"]);
  expect(reads("Q2@1")).toContain("Answer Not yet");
  first.resolve();
  await tick();
  draw(d);
  expect(chosen()).toEqual(["decision-Q2@1"]);
  expect(answers().map((a) => a.token)).toEqual(["Q1@1", "Q3@1"]);
});

it("a press after acceptance but before redraw keeps the old frame still under the pointer", async () => {
  const d = await choosing();
  L().view = 150;
  draw(d);
  press(d, "enter");
  await tick();
  root().on["on_mouse_down:left"]({}, cx);
  draw(d);
  expect([L().y, chosen()]).toEqual([0, ["decision-Q1@1"]]);
  root().on.on_window_mouse_up({}, cx);
  draw(d);
  expect(answers().map((a) => a.token)).toEqual(["Q1@1"]);
});

it("switching to a draft between acceptance and redraw cancels the move", async () => {
  const d = await choosing();
  press(d, "enter");
  await tick();
  leave();
  draw(d);
  expect(herdr.panelFocused).toBe(false);
  clickIn();
  draw(d);
  expect(chosen()).toEqual(["decision-Q1@1"]);
});

it("two manual Down presses before redraw still move two cards", async () => {
  const d = await choosing();
  for (let i = 0; i < 2; i++) {
    later += 50;
    root().on.on_key_down({ key: "down", keystroke: "down", is_held: false }, cx);
    up(d, "down");
  }
  draw(d);
  expect(chosen()).toEqual(["decision-Q3@1"]);
  expect(answers()).toEqual([]);
});

it("a choice key before redraw cannot pick an answer on the next card", async () => {
  const d = await choosing([card("Q1@1"), card("Q2@1", { change: { stakes: "high" } })]);
  press(d, "enter");
  await tick();
  root().on.on_key_down({ key: "1", keystroke: "1", is_held: false }, cx);
  up(d, "1");
  draw(d);
  expect(chosen()).toEqual(["decision-Q2@1"]);
  expect(reads("Q2@1")).toContain("Pick a choice");
  press(d, "enter");
  await tick();
  expect(answers().map((a) => a.token)).toEqual(["Q1@1"]);
});

it.each(["before acceptance", "before redraw"])(
  "an accepted pick needs a fresh press on the next visible card, not one begun %s",
  async (when) => {
    const d = await choosing();
    press(d, "enter");
    if (when === "before redraw") await tick();
    // Deliver the press to the frame still showing Q1 as chosen, then draw and release on Q2.
    later += 50;
    root().on.on_key_down({ key: "enter", keystroke: "enter", is_held: false }, cx);
    await tick();
    draw(d);
    expect(chosen()).toEqual(["decision-Q2@1"]);
    up(d, "enter");
    await tick();
    expect(answers().map((a) => a.token)).toEqual(["Q1@1"]);
    down(d, "enter");
    await tick();
    expect(answers()).toHaveLength(1);
    up(d, "enter");
    await tick();
    expect(answers().map((a) => a.token)).toEqual(["Q1@1", "Q2@1"]);
  },
);

it.each(["draft", "inactive window", "hidden panel", "pointer down", "another card", "another choice"])(
  "an accepted pick leaves the person's selection and focus alone: %s",
  async (change) => {
    const d = await choosing();
    press(d, "enter");
    if (change === "draft") leave();
    if (change === "inactive window") windowActive = false;
    if (change === "hidden panel") find(herdr.layout, "shep-decisions").hidden = true;
    if (change === "pointer down") root().on["on_mouse_down:left"]({}, cx);
    if (change === "another card") press(d, "down", "down");
    if (change === "another choice") press(d, "2");
    await tick();
    expect(herdr.panelFocused).toBe(change !== "draft");
    expect(calls("pane.focus")).toEqual([]);
    windowActive = true;
    find(herdr.layout, "shep-decisions").hidden = false;
    if (change === "pointer down") root().on.on_window_mouse_up({}, cx);
    if (change === "draft") clickIn();
    draw(d);
    expect(chosen()).toEqual([change === "another card" ? "decision-Q3@1" : "decision-Q1@1"]);
    expect(answers().map((a) => a.token)).toEqual(["Q1@1"]);
  },
);

it("a reload that replaces the submitted revision cannot hand its keys to another card, even on acceptance", async () => {
  const d = await choosing();
  const reply = Promise.withResolvers<void>();
  herdr.exec = async (cmd, args) => {
    if (said([cmd, ...args]).startsWith("shep question answer ")) await reply.promise;
    return panelExec({ ...PANEL_VIEW, cards: [card("Q1@2"), card("Q2@1")] })(cmd, args);
  };
  press(d, "enter");
  await loadDecisions();
  reply.resolve();
  await tick();
  press(d, "enter");
  await tick();
  expect([chosen(), answers().map((a) => a.token)]).toEqual([[], ["Q1@1"]]);
});

it.each(["before acceptance", "before redraw"])("a default reversed %s is not an available card", async (when) => {
  // The ledger can be on a backend whose clock has passed the deadline before ours.
  const deadline = new Date(Date.now() + 60000).toISOString();
  const fields = { deadline, defaulted: { choice: "LGTM", at: deadline } };
  const reversed = card("Q2@1", { ...fields, reversed: { choice: "Not yet", at: deadline } });
  const open = card("Q3@1", fields);
  const already = when === "before acceptance";
  const d = await choosing([card("Q1@1"), already ? reversed : card("Q2@1", fields), open]);
  herdr.exec = panelExec({ ...PANEL_VIEW, cards: [reversed, open] });
  press(d, "enter");
  await tick();
  draw(d);
  expect(chosen()).toEqual(already ? ["decision-Q3@1"] : []);
  expect(answers().map((a) => a.token)).toEqual(["Q1@1"]);
});

it("a card that goes stale before redraw cancels the advance without selecting a replacement", async () => {
  const d = await choosing();
  herdr.exec = panelExec({ ...PANEL_VIEW, cards: [card("Q2@1", { status: "stale" }), card("Q3@1")] });
  press(d, "enter");
  await tick();
  draw(d);
  expect(reads("Q2@1").join(" ")).toMatch(/\bstale\b/i);
  expect(chosen()).toEqual([]);
  expect(answers().map((a) => a.token)).toEqual(["Q1@1"]);
});

it("an accepted pick with no available neighbour does not select a card arriving in the refresh", async () => {
  const d = await choosing([card("Q1@1"), card("Q2@1", { options: [] })]);
  herdr.exec = panelExec({ ...PANEL_VIEW, cards: [card("Q2@1"), card("Q3@1")] });
  press(d, "enter");
  await tick();
  draw(d);
  expect([chosen(), answers().map((a) => a.token)]).toEqual([[], ["Q1@1"]]);
});

it.each([
  ["refusal", 0, '{"accepted":false,"reason":"stale"}', "Not recorded: stale."],
  ["malformed JSON", 0, "{", "Couldn't confirm:"],
  ["non-boolean acceptance", 0, '{"accepted":"true"}', "Couldn't confirm: no answer from bercail"],
  ["failed delivery", 1, '{"accepted":true}', "Couldn't confirm: offline"],
] as const)("a pick with %s keeps the selection and shows the error", async (_why, code, stdout, error) => {
  const d = await choosing();
  herdr.exec = (cmd, args) =>
    said([cmd, ...args]).startsWith("shep question answer ")
      ? { code, stdout, stderr: "offline" }
      : panelExec({ ...PANEL_VIEW, cards: [card("Q1@1"), card("Q2@1")] })(cmd, args);
  press(d, "enter");
  await tick();
  draw(d);
  expect(chosen()).toEqual(["decision-Q1@1"]);
  expect(reads("Q1@1").join(" ")).toContain(error);
});

it.each([
  ["closed", "x", {}],
  ["reask", "a", { status: "stale" }],
  ["ok", "o", { defaulted: { choice: "LGTM", at: PANEL_VIEW.at } }],
  ["reversed", "r", { defaulted: { choice: "LGTM", at: PANEL_VIEW.at } }],
] as const)("an accepted %s outcome is not a pick and does not advance", async (outcome, key, fields) => {
  const d = await choosing([card("Q1@1", fields), card("Q2@1")]);
  press(d, "2", key);
  await tick();
  draw(d);
  expect(answers().map((a) => a.outcome)).toEqual([outcome]);
  expect(chosen()).toEqual(["decision-Q1@1"]);
});

it("a card above the chosen one leaving keeps the keys on it; moved out of view, Enter reveals it first", async () => {
  const plan = (token: any, choice: any) =>
    card(token, {
      kind: "planning",
      prompt: `Plan ${token}?`,
      options: [choice, "Not yet"],
      recommendation: { choice, why: "it unblocks the rest" },
      change: null,
    });
  const view = { ...PANEL_VIEW, cards: [plan("Q1@1", "auth"), plan("Q2@1", "search"), plan("Q3@1", "deploy")] };
  setup({
    terminals: [shep],
    exec: panelExec(view),
    list: { y: 0, view: 300, heights: { "Q1@1": 200, "Q2@1": 200, "Q3@1": 200 }, laid: [] },
  });
  const d = copy("decisions");
  await tick();
  settle(d);
  press(d, "down", "down", "1");
  // Q1 leaves on a reload. Q2 moves up, above where the list is scrolled.
  herdr.exec = panelExec({ ...view, cards: view.cards.slice(1) });
  await loadDecisions();
  herdr.scrolls = [];
  press(d, "enter");
  await tick();
  expect([answers(), herdr.scrolls], "the first Enter after Q1 left").toEqual([[], [0]]);
  press(d, "enter");
  await tick();
  expect(
    answers().map((a) => [a.token, a.choice]),
    "the second Enter",
  ).toEqual([["Q2@1", "search"]]);
});

it("a move reveals the card it reaches; a recording key on a card out of view reveals it and records nothing", async () => {
  const view = { ...PANEL_VIEW, cards: [card("Q1@1"), card("Q2@1"), card("Q3@1")] };
  setup({
    terminals: [shep],
    exec: panelExec(view),
    list: { y: 0, view: 300, heights: { "Q1@1": 200, "Q2@1": 200, "Q3@1": 200 }, laid: [] },
  });
  const d = copy("decisions");
  await tick();
  settle(d);
  // ↓ chooses the first card, then the next, and asks Herdr to show each one.
  press(d, "down", "down", "enter");
  await tick();
  expect([herdr.scrolls, herdr.list.y, answers().map((a) => a.token)], "↓ ↓ Enter").toEqual([[0, 1], 108, ["Q2@1"]]);
  // The wheel or the scrollbar moves the list off Q2: Enter, x, o, r and a only reveal it.
  for (const k of ["enter", "x", "o", "r", "a"]) {
    herdr.execs = [];
    herdr.scrolls = [];
    herdr.list.y = 0;
    press(d, k);
    await tick();
    expect([answers(), herdr.scrolls, herdr.list.y], `${k} with Q2 out of view`).toEqual([[], [1], 108]);
  }
  press(d, "enter");
  await tick();
  expect(
    answers().map((a) => a.token),
    "Enter once Q2 shows",
  ).toEqual(["Q2@1"]);
});

it("a card taller than the list shows once its title and prompt do; a window that cuts the panel off shows none", async () => {
  const view = { ...PANEL_VIEW, cards: [card("Q1@1"), card("Q2@1"), card("Q3@1")] };
  setup({
    terminals: [shep],
    exec: panelExec(view),
    list: { y: 0, view: 300, heights: { "Q1@1": 200, "Q2@1": 500, "Q3@1": 200 }, laid: [] },
  });
  const d = copy("decisions");
  await tick();
  settle(d);
  // ↓ to the tall Q2 brings its top to the top: its title and prompt show, so Enter records.
  press(d, "down", "down", "enter");
  await tick();
  expect([herdr.list.y, answers().map((a) => a.token)], "the tall Q2 from its top").toEqual([208, ["Q2@1"]]);
  herdr.execs = [];
  herdr.list.y = 400;
  press(d, "enter");
  await tick();
  expect([answers(), herdr.list.y], "Enter with the tall Q2's top scrolled away").toEqual([[], 208]);
  // A list too short for the tall Q2's title and prompt (40 px under its 10 px padding):
  // Enter records nothing however often it is pressed, until the list grows.
  herdr.list.view = 45;
  press(d, "enter", "enter");
  await tick();
  expect(answers(), "Enter with the list 45 px tall").toEqual([]);
  herdr.list.view = 300;
  // A window shorter or narrower than the panel cuts it off, whatever the list says.
  windowHeight = 200;
  press(d, "enter");
  await tick();
  windowHeight = 10000;
  windowWidth = 100;
  press(d, "enter");
  await tick();
  expect(answers(), "Enter in a window that cuts the panel off").toEqual([]);
  windowWidth = 1280;
  press(d, "enter");
  await tick();
  expect(
    answers().map((a) => a.token),
    "Enter once the list is 300 px again",
  ).toEqual(["Q2@1"]);
});

it("zoomed in, a key records on a card that shows: the cards' window px are unzoomed before they meet the scroll", async () => {
  const view = { ...PANEL_VIEW, cards: [card("Q1@1"), card("Q2@1"), card("Q3@1")] };
  // Three 100 px cards in a 320 px list: the last ends at 316, in view.
  setup({
    terminals: [shep],
    exec: panelExec(view),
    settings: { zoom: 1.2 },
    list: { y: 0, view: 320, heights: {}, laid: [] },
  });
  let d = copy("decisions");
  await tick();
  settle(d);
  press(d, "down", "down", "down", "enter");
  await tick();
  expect([herdr.list.y, answers().map((a) => a.token)], "↓ ↓ ↓ Enter on the last card, in view").toEqual([0, ["Q3@1"]]);
  // A card taller than the list, scrolled to its top: its title and prompt (40 px under its
  // 10 px padding) fit a 55 px list.
  setup({
    terminals: [shep],
    exec: panelExec(view),
    settings: { zoom: 1.2 },
    list: { y: 0, view: 300, heights: { "Q1@1": 200, "Q2@1": 500 }, laid: [] },
  });
  d = copy("decisions");
  await tick();
  settle(d);
  press(d, "down", "down");
  herdr.list.view = 55;
  press(d, "enter");
  await tick();
  expect([herdr.list.y, answers().map((a) => a.token)], "Enter on the tall Q2 in a 55 px list").toEqual([
    208,
    ["Q2@1"],
  ]);
});

it("a press anywhere on a card chooses it and gives the panel the keyboard; nothing moves before the release", async () => {
  const view = {
    ...PANEL_VIEW,
    cards: [card("Q1@1", { recommendation: { choice: "Not yet", why: "CI is red" } }), card("Q2@1")],
  };
  setup({ terminals: [shep], exec: panelExec(view) });
  const d = copy("decisions");
  await tick();
  settle(d);
  press(d, "down", "down");
  // A press on Q1's text, not a chip or a button, chooses Q1 then. The first key after it
  // only settles the panel.
  clickOn("decision-Q1@1");
  expect(herdr.panelFocused, "a press on a card must give the panel the keyboard").toBeTruthy();
  settle(d);
  press(d, "enter");
  await tick();
  expect(
    answers().map((a) => [a.token, a.choice]),
    "Enter after the press",
  ).toEqual([["Q1@1", "Not yet"]]);
  // From Shep's terminal, a click on Q2's chip 2: while the button is down, no redraw (the
  // cue) and no scroll move the chip. The first key after it only settles the panel.
  leave();
  draw(d);
  herdr.execs = [];
  herdr.scrolls = [];
  let redraws = 0;
  const counting = { ...cx, notify: () => redraws++ };
  const chip = herdr.els.find((e) => e.id === "decision-choice-Q2@1-1");
  const before = texts();
  herdr.els.find((e) => e.id === "decision-Q2@1").on["on_mouse_down:left"]({}, counting);
  root().on["on_mouse_down:left"]({}, counting);
  for (const f of herdr.timers) f(counting);
  // A reload lands while the button is down, with a new card above: the panel draws as before.
  herdr.exec = panelExec({ ...view, cards: [card("Q0@1"), ...view.cards] });
  await loadDecisions();
  draw(d);
  expect([redraws, herdr.scrolls, texts()], "while the button is down").toEqual([0, [], before]);
  chip.on.on_click(null, counting);
  root().on.on_window_mouse_up({}, counting);
  draw(d);
  expect(herdr.scrolls, "Q2 revealed after the release, under the new card").toEqual([2]);
  expect(texts(), "no cue after the release").toContain("keys");
  settle(d);
  press(d, "enter");
  await tick();
  expect(
    answers().map((a) => [a.token, a.choice]),
    "Enter after the chip",
  ).toEqual([["Q2@1", "Not yet"]]);
});

it("a held key does nothing: marked held, pressed again with no release, or right after its release", async () => {
  const view = { ...PANEL_VIEW, cards: ["Q1@1", "Q2@1", "Q3@1", "Q4@1", "Q5@1"].map((t) => card(t)) };
  setup({ terminals: [shep], exec: panelExec(view) });
  const d = copy("decisions");
  await tick();
  settle(d);
  const ticks = async () => {
    for (let i = 0; i < 5; i++) await tick();
  };
  // One press held: Herdr marks a repeat held; under X11 a repeat is another press with no
  // release, or a release and a press at once.
  const held = async (k: any) => {
    down(d, k);
    await ticks();
    down(d, k, true);
    await ticks();
    down(d, k);
    await ticks();
    root().on.on_key_up?.({ key: k, keystroke: k }, cx);
    root().on.on_key_down({ key: k, keystroke: k, is_held: false }, cx);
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
  expect(
    answers().map((a) => a.token),
    "↓ and Enter, each held",
  ).toEqual([]);
  // A fresh press after a release still acts.
  press(d, "down", "enter");
  await ticks();
  expect(
    answers().map((a) => a.token),
    "a press after the held keys",
  ).toEqual(["Q3@1"]);
});

it("a key that records acts on its release, after one short press in the panel, on the card it was pressed for", async () => {
  const view = { ...PANEL_VIEW, cards: [card("Q1@1"), card("Q2@1")] };
  setup({ terminals: [shep], exec: panelExec(view) });
  const d = copy("decisions");
  await tick();
  settle(d);
  const ticks = async () => {
    for (let i = 0; i < 5; i++) await tick();
  };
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
  expect(answers(), "Enter held into the panel").toEqual([]);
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
  expect(answers(), "one repeat after the click").toEqual([]);
  // The window loses the keyboard and gets it back: the same.
  windowActive = false;
  for (const f of herdr.timers) f(cx);
  windowActive = true;
  down(d, "enter");
  up(d, "enter");
  await ticks();
  expect(answers(), "one repeat after the window came back").toEqual([]);
  // Pressed down here, then held for a while with no repeat seen: nothing.
  down(d, "enter");
  later += 400;
  up(d, "enter");
  await ticks();
  expect(answers(), "a long press").toEqual([]);
  // Shift+Enter, Shift released first: the press was not Enter, so nothing.
  root().on.on_key_down({ key: "enter", keystroke: "shift-enter", is_held: false }, cx);
  up(d, "enter");
  await ticks();
  expect(answers(), "Shift+Enter released as Enter").toEqual([]);
  // Enter down on Q2, ↑ to Q1, Enter up: the press was for Q2, so nothing.
  down(d, "enter");
  press(d, "up");
  up(d, "enter");
  await ticks();
  expect(answers(), "Enter released on another card").toEqual([]);
  // Enter down does nothing yet; its release answers Q1, the card it was pressed for.
  down(d, "enter");
  await ticks();
  expect(answers(), "Enter down").toEqual([]);
  up(d, "enter");
  await ticks();
  expect(
    answers().map((a) => a.token),
    "Enter released",
  ).toEqual(["Q1@1"]);
});

it("a card whose pick is hard to undo starts on no choice, its star still shown, and Enter waits for a pick", async () => {
  const push = {
    approves: "Push it",
    remote: "origin",
    refs: ["refs/tags/v1.0.0"],
    url: "git@example.invalid:team/app.git",
  };
  const weighty = [
    card("Q1@1", {
      kind: "action",
      options: ["Push it", "Not yet"],
      recommendation: { choice: "Push it", why: "CI is green" },
      push,
      change: null,
    }),
    card("Q2@1", {
      kind: "guard",
      options: ["Allow", "Deny"],
      recommendation: { choice: "Allow", why: "it reads local" },
      change: null,
      guard: { expires: "2099-01-01T00:00:00.000Z", defaults: true },
    }),
    card("Q3@1", {
      kind: "land",
      options: ["Ship it", "Not yet"],
      recommendation: { choice: "Ship it", why: "reviewed" },
    }),
    card("Q4@1", { change: { lines: 347, stakes: "high" } }),
    card("Q5@1", { change: null }),
  ];
  const view = { ...PANEL_VIEW, cards: [...weighty, card("Q6@1")] };
  setup({ terminals: [shep], exec: panelExec(view) });
  const d = copy("decisions");
  await tick();
  settle(d);
  herdr.els.length = 0;
  d.render(cx);
  const label = (token: string) => strings(herdr.els.find((e) => e.id === `decision-accept-${token}`)!)[0];
  expect(
    view.cards.map((c) => label(c.token)),
    "answer buttons",
  ).toEqual(["Pick a choice", "Pick a choice", "Pick a choice", "Pick a choice", "Pick a choice", "Answer LGTM"]);
  for (const star of ["1 Push it ★", "1 Allow ★", "1 Ship it ★", "1 LGTM ★"])
    expect(texts(), `no ${star}: ${JSON.stringify(texts())}`).toContain(star);
  // Enter on each records nothing; 1 then Enter records the person's pick.
  press(d, "down", "enter", ...Array(4).fill(["down", "enter"]).flat());
  await tick();
  expect(answers(), "Enter on a weighty card before a pick").toEqual([]);
  press(d, "1", "enter");
  await tick();
  expect(
    answers().map((a) => [a.token, a.choice]),
    "1 then Enter",
  ).toEqual([["Q5@1", "LGTM"]]);
});

it.each(["planning", "action"])("an untimed %s card shows the whole brief and waits for a pick", async (kind) => {
  const brief = "One\nTwo\nThree\nThis cannot be undone.";
  const c = card("Q1@1", {
    kind,
    brief,
    options: ["Commit", "Wait"],
    recommendation: { choice: "Commit", why: "tests pass" },
    deadline: null,
  });
  const timed = { ...c, token: "Q2@1", deadline: new Date(Date.now() + 60000).toISOString() };
  const d = await choosing([c, timed]);
  press(d, "enter");
  await tick();
  expect(answers()).toEqual([]);
  expect(reads(c.token)).toEqual(expect.arrayContaining([brief, "1 Commit ★", "Pick a choice"]));
  expect(clicks()).not.toContain("decision-accept-Q1@1");
  expect(reads("Q2@1")).toContain("Answer Commit");
  press(d, "right");
  await tick();
  expect(answers()).toEqual([]);
  press(d, "enter");
  await tick();
  expect(answers().map((a) => [a.token, a.choice])).toEqual([[c.token, "Commit"]]);
});

it("each effect and cost follows its choice in full; clicking a choice alone never answers", async () => {
  const effects = [`${"Keep a copy. ".repeat(30)}Costs $3 per month.`, "Delete it. No monthly charge."];
  const d = await shown([card("Q1@1", { kind: "planning", effects })]);
  const lines = reads("Q1@1");
  const at = lines.indexOf("1 LGTM ★");
  expect(lines.slice(at, at + 4)).toEqual(["1 LGTM ★", effects[0], "2 Not yet", effects[1]]);
  clickOn("decision-choice-Q1@1-1");
  await tick();
  draw(d);
  expect(answers()).toEqual([]);
  clickOn("decision-accept-Q1@1");
  await tick();
  expect(answers().map((a) => [a.token, a.choice])).toEqual([["Q1@1", "Not yet"]]);
});

it("a two-way door counts down on its card and ticks; a defaulted one says so, offers OK, and is counted apart", async () => {
  const at = (min: any) => new Date(Date.now() + min * 60000).toISOString();
  const plan = {
    kind: "planning",
    prompt: "Which desk first?",
    options: ["auth", "search"],
    change: null,
    recommendation: { choice: "auth", why: "it unblocks search" },
  };
  const due = { soon: at(29.5), past: at(-1), took: at(-4), later: at(65.5), now: at(0.5) };
  const view = {
    ...PANEL_VIEW,
    cards: [
      card("Q1@1", { ...plan, deadline: due.soon, defaulted: null }),
      card("Q2@1", { deadline: null, defaulted: null }),
      card("Q3@1", { ...plan, deadline: due.past, defaulted: null }),
      card("Q4@1", { ...plan, deadline: due.past, defaulted: null, status: "stale", reasons: ["worktree changed"] }),
      card("Q5@1", { ...plan, deadline: at(-5), defaulted: { choice: "auth", at: due.took } }),
      card("Q6@1", { ...plan, deadline: due.later, defaulted: null }),
      card("Q7@1", { ...plan, deadline: due.now, defaulted: null }),
    ],
  };
  setup({ terminals: [shep], exec: panelExec(view) });
  const d = copy("decisions");
  const h = copy("header");
  await tick();
  settle(d);
  const render = () => {
    herdr.els.length = 0;
    d.render(cx);
    return texts();
  };
  // Each card's clock, beside its title: the time of day, then how long is left.
  const clocks = () => (render(), view.cards.map((c) => titleRow(c.token)[1] ?? null));
  expect(clocks(), "clocks (none on the defaulted card)").toEqual([
    `auth after ${hhmm(due.soon)} if unchanged · 29 min`,
    "no deadline",
    `auth at Shep's next check (due ${hhmm(due.past)})`,
    `due ${hhmm(due.past)} · waits while stale`,
    null,
    `auth after ${hhmm(due.later)} if unchanged · 1 h 5 min`,
    `auth after ${hhmm(due.now)} if unchanged · under a minute`,
  ]);
  const all = texts();
  expect(all, "no defaulted line in").toContain(`defaulted to auth at ${hhmm(due.took)}`);
  expect(tip("decision-state-Q5@1"), "why it defaulted").toMatch(
    /^two-way door: nobody picked by (\d{4}-\d\d-\d\d )?\d\d:\d\d, so it took Shep's recommendation, auth\. OK keeps it as your pick; Reverse tells Shep to undo it; Close leaves it Shep's default\.$/,
  );
  // Past its deadline a fresh card takes no pick: only Discuss and Close click.
  expect(
    clicks().filter((id) => id.includes("Q3@1")),
    "overdue card controls",
  ).toEqual(["decision-discuss-Q3@1", "decision-close-Q3@1"]);
  // The defaulted card: its choices (to reverse to), Discuss, Close, Reverse and OK, no answer button; counted apart from the 6 waiting on you.
  expect(
    herdr.els
      .filter((e) => e.id?.includes("Q5@1") && !["decision-Q5@1", "decision-head-Q5@1"].includes(e.id))
      .map((e) => e.id),
    "defaulted card controls",
  ).toEqual([
    "decision-state-Q5@1",
    "decision-choice-Q5@1-0",
    "decision-choice-Q5@1-1",
    "decision-discuss-Q5@1",
    "decision-close-Q5@1",
    "decision-reverse-Q5@1",
    "decision-ok-Q5@1",
  ]);
  expect(all, "no OK button").toContain("OK auth");
  expect(all, "panel count").toContain("6 waiting on you · 1 defaulted");
  herdr.els.length = 0;
  h.render(cx);
  // The header names the clock that runs out first, Q7's, in place of the defaulted count.
  expect(texts(), "header").toContain(`Decisions 6 · auth after ${hhmm(due.now)}`);
  // Ten minutes on, the next draw counts down.
  const was = clock;
  clock = () => was() + 10 * 60000;
  expect(clocks()[0], "no tick").toEqual(`auth after ${hhmm(due.soon)} if unchanged · 19 min`);
  clock = was;
  // Its Discuss bar says it defaulted, not that /pick answers.
  herdr.props = { role: "discuss", token: "Q5@1" };
  const bar = new Shep();
  bar.init({}, cx);
  herdr.els.length = 0;
  bar.render(cx);
  expect(texts(), "discuss bar").toContain(
    "read-only branch · it defaulted; /pick OKs or reverses it, closing tells Shep",
  );
});

it.each(["Home", "spaces"])("a narrow Shep header truncates the %s hint before the Decisions clock", async (hint) => {
  windowWidth = 900;
  const deadline = new Date(Date.now() + 8 * 60000).toISOString();
  const cards = [card("Q1@1", { deadline, recommendation: { choice: "By source" } })];
  setup({ exec: panelExec({ ...PANEL_VIEW, cards }) });
  if (hint === "spaces") herdr.layout.children = herdr.layout.children.filter((c: any) => c.id !== "home");
  const header = copy("header");
  await tick();
  const row = under(header.render(cx));
  const toggle = el("shep-decisions-toggle");
  expect(strings(toggle)).toEqual([`Decisions 1 · By source after ${hhmm(deadline)}`]);
  expect(toggle.styles).toHaveProperty("flex_none");
  expect(row.find((e) => strings(e).includes(`Ctrl+Shift+H ${hint}`))?.styles).toHaveProperty("truncate");
});

it("the Next line names the soonest running clock with Show; n and Show choose and reveal its card; the header names it within the hour, in ansi3 under 10 minutes", async () => {
  const at = (min: any) => new Date(Date.now() + min * 60000).toISOString();
  const door = {
    kind: "planning",
    prompt: "Which desk first?",
    options: ["auth", "search"],
    change: null,
    recommendation: { choice: "auth", why: "it unblocks search" },
    defaulted: null,
    target: { repo: "/w/app/.git", topic: "plan", worktree: "/w/app", space: null, issue: "app-1" },
  };
  const guard = {
    kind: "guard",
    options: ["Allow", "Deny"],
    recommendation: null,
    deadline: null,
    defaulted: null,
    change: null,
    target: { repo: "/w/app/.git", topic: "push", worktree: "/w/app", space: null, issue: "app-7" },
  };
  const due = { door: at(100.5), guard: at(70.5) };
  // In ledger order: a door due last, no deadline, a stale door (it waits), a default, a
  // fresh door past its deadline, and a guard card that expires first.
  const cards = [
    card("Q1@1", { ...door, deadline: due.door }),
    card("Q2@1", { deadline: null, defaulted: null }),
    card("Q3@1", { ...door, deadline: at(5.5), status: "stale", reasons: ["worktree changed"] }),
    card("Q4@1", { ...door, deadline: at(-5), defaulted: { choice: "auth", at: at(-4) } }),
    card("Q5@1", { ...door, deadline: at(-1) }),
    card("Q6@1", { ...guard, guard: { expires: due.guard, defaults: false } }),
  ];
  setup({
    terminals: [shep],
    exec: panelExec({ ...PANEL_VIEW, cards }),
    list: { y: 0, view: 300, heights: Object.fromEntries(cards.map((c) => [c.token, 200])), laid: [] },
  });
  const d = copy("decisions");
  const h = copy("header");
  await tick();
  // The Next line and its color, and the card with the solid border (null: none).
  const next = () => {
    draw(d);
    const e = el("decisions-next");
    return e ? [strings(e)[0], e.styles.text_color[0]] : null;
  };
  const chosen = () => cards.find((c) => el(`decision-${c.token}`).styles.border_color[0] === "solid")?.token ?? null;
  const header = () => {
    herdr.els.length = 0;
    h.render(cx);
    const e = el("shep-decisions-toggle");
    return [strings(e)[0], e.styles.text_color[0]];
  };
  let redraws = 0;
  const counting = { ...cx, notify: () => redraws++ };
  // 30 seconds pass with the clock `min` minutes on: how many copies redraw.
  const was = clock;
  const look = (min: number) => {
    clock = () => was() + min * 60000;
    redraws = 0;
    herdr.timers.forEach((f: any) => f(counting));
    return redraws;
  };
  const deny = `a Deny after ${hhmm(due.guard)}`;
  const auth = `auth after ${hhmm(due.door)}`;
  // The guard card's clock runs out first; the stale door's and the overdue one's do not run.
  expect(next(), "the Next line").toEqual([`Next: ${deny} (app-7)`, "foreground"]);
  expect(tip("decisions-next"), "its tooltip").toEqual(`GUARD · app-7 · ${deny} · 1 h 10 min`);
  expect(strings(el("decisions-show")), "its button").toEqual(["Show"]);
  expect(
    herdr.els.filter((e) => /^decision-Q\d+@\d+$/.test(e.id ?? "")).map((e) => e.id!.slice(9)),
    "the cards keep ledger order",
  ).toEqual(cards.map((c) => c.token));
  expect(texts(), "no n without the keyboard").not.toContainEqual(expect.stringContaining("n next"));
  // n chooses the guard card and scrolls to it; it records nothing.
  clickIn();
  settle(d);
  press(d, "n");
  await tick();
  expect([chosen(), herdr.scrolls, answers()], "n").toEqual(["Q6@1", [5], []]);
  expect(texts(), "the hint").toContain("1-2 choice");
  expect(texts(), "the hint").toContain("d discuss · x close · ↑↓ card · n next · Esc Shep");
  // Show does the same from another card, and takes the keyboard.
  press(d, "up");
  leave();
  draw(d);
  herdr.scrolls = [];
  clickOn("decisions-show");
  draw(d);
  expect([chosen(), herdr.scrolls, herdr.panelFocused], "Show").toEqual(["Q6@1", [5], true]);
  // The header keeps its counts until the clock is within the hour, then names it. No
  // ledger change tells it: each copy redraws on its 30-second look.
  expect(header(), "header, 70 min left").toEqual(["Decisions 5 · 1 defaulted", "foreground"]);
  expect(look(15), "redraws with a clock running").toEqual(2);
  expect(header(), "header, 55 min left").toEqual([`Decisions 5 · ${deny}`, "foreground"]);
  look(65);
  expect(header(), "header, 5 min left").toEqual([`Decisions 5 · ${deny}`, "ansi3"]);
  expect(next(), "the Next line, 5 min left").toEqual([`Next: ${deny} (app-7)`, "ansi3"]);
  // The guard card expires while the button is down: the line waits for the release, then
  // names the door.
  root().on["on_mouse_down:left"]({}, cx);
  look(71);
  expect(next(), "the Next line while the button is down").toEqual([`Next: ${deny} (app-7)`, "ansi3"]);
  root().on.on_window_mouse_up({}, cx);
  expect(next(), "the Next line past the guard's expiry").toEqual([`Next: ${auth} (app-1)`, "foreground"]);
  expect(header(), "header past the guard's expiry").toEqual([`Decisions 5 · ${auth}`, "foreground"]);
  settle(d); // Show's click gave the keyboard back
  press(d, "n");
  expect(chosen(), "n past the guard's expiry").toEqual("Q1@1");
  // The last clock runs out: each copy redraws once more, then no more. Until the panel
  // draws again, n goes to the card its line names, the one the person reads.
  press(d, "down");
  expect(look(101), "redraws once the last clock ran out").toEqual(2);
  expect(look(102), "redraws with no clock running").toEqual(0);
  root().on.on_key_down({ key: "n", keystroke: "n", is_held: false }, cx);
  draw(d);
  expect(chosen(), "n before the panel draws again").toEqual("Q1@1");
  // Drawn again: no Next line, n does nothing, and the header counts.
  expect(next(), "the Next line with no clock running").toBeNull();
  press(d, "down");
  herdr.scrolls = [];
  press(d, "n");
  expect([chosen(), herdr.scrolls], "n with no clock running").toEqual(["Q2@1", []]);
  expect(texts(), "the hint with no clock running").toContain("d discuss · x close · ↑↓ card · Esc Shep");
  expect(header(), "header with no clock running").toEqual(["Decisions 5 · 1 defaulted", "foreground"]);
});

it("a clock that runs out before the header's first look still leaves the header at its next look", async () => {
  const door = card("Q1@1", {
    kind: "planning",
    options: ["auth", "search"],
    recommendation: { choice: "auth", why: "it unblocks search" },
    change: null,
    deadline: new Date(Date.now() + 5000).toISOString(),
    defaulted: null,
  });
  setup({ terminals: [shep], exec: panelExec({ ...PANEL_VIEW, cards: [door] }) });
  const h = copy("header");
  await tick();
  const header = () => {
    herdr.els.length = 0;
    h.render(cx);
    return strings(el("shep-decisions-toggle")!)[0];
  };
  expect(header(), "header, 5 s left").toMatch(/^Decisions 1 · auth after \d\d:\d\d$/);
  let redraws = 0;
  const counting = { ...cx, notify: () => redraws++ };
  const was = clock;
  const look = (s: number) => {
    clock = () => was() + s * 1000;
    redraws = 0;
    herdr.timers.forEach((f: any) => f(counting));
    return redraws;
  };
  expect(look(30), "the first look, past the clock").toEqual(1);
  expect(header(), "header past the clock").toEqual("Decisions 1");
  expect(look(60), "the next look").toEqual(0);
});

it("of two clocks that run out together, the Next line names the first in the ledger", async () => {
  const due = new Date(Date.now() + 30 * 60000).toISOString();
  const door = (token: string, issue: string) =>
    card(token, {
      kind: "planning",
      options: ["auth", "search"],
      recommendation: { choice: "auth", why: "it unblocks search" },
      change: null,
      deadline: due,
      defaulted: null,
      target: { repo: "/w/app/.git", topic: "plan", worktree: "/w/app", space: null, issue },
    });
  setup({
    terminals: [shep],
    exec: panelExec({ ...PANEL_VIEW, cards: [door("Q1@1", "app-1"), door("Q2@1", "app-2")] }),
  });
  const d = copy("decisions");
  await tick();
  // Time runs on by 1 ms each read: both clocks are measured from one now.
  const was = clock;
  let reads = 0;
  clock = () => was() + ++reads;
  draw(d);
  expect(strings(el("decisions-next")!)[0], "the Next line").toEqual(`Next: auth after ${hhmm(due)} (app-1)`);
});

it("a guard card's timer says whether nobody answering counts as an Allow or a Deny, and its Deny is offered whatever its check says", async () => {
  const at = (min: any) => new Date(Date.now() + min * 60000).toISOString();
  const guard = {
    kind: "guard",
    options: ["Allow", "Deny"],
    recommendation: null,
    deadline: null,
    defaulted: null,
    change: null,
  };
  const [soon, past] = [at(42.5), at(-1)];
  expect(
    [
      cardWords({ ...card("Q1@1"), ...guard, guard: { expires: soon, defaults: true } }, []).timer,
      cardWords({ ...card("Q2@1"), ...guard, guard: { expires: soon, defaults: false } }, []).timer,
      cardWords({ ...card("Q3@1"), ...guard, guard: { expires: past, defaults: true } }, []).timer,
      cardWords({ ...card("Q4@1"), ...guard, guard: { expires: past, defaults: false } }, []).timer,
      cardWords({ ...card("Q5@1"), ...guard, guard: { expires: null, defaults: false } }, []).timer,
    ],
    "guard timers",
  ).toEqual([
    `an Allow after ${hhmm(soon)} if still private or local · 42 min`,
    `a Deny after ${hhmm(soon)} · 42 min`,
    `expired ${hhmm(past)}: an Allow if still private or local`,
    `expired ${hhmm(past)}: a Deny`,
    "no deadline",
  ]);
  // Its Deny is taken whatever the live check says; its Allow only on a fresh card.
  const stale = {
    ...card("Q5@1"),
    ...guard,
    status: "stale",
    reasons: ["expired"],
    guard: { expires: at(-1), defaults: true },
  };
  expect(
    [
      takes(stale, "Deny"),
      takes(stale, "Allow"),
      takes({ ...stale, status: "fresh", guard: { expires: at(9), defaults: true } }, "Allow"),
      // Past its expiry the ledger refuses Allow, even on a fresh card; Deny stays.
      takes({ ...stale, status: "fresh" }, "Allow"),
      takes({ ...stale, status: "fresh" }, "Deny"),
    ],
    "a guard card's Deny and Allow",
  ).toEqual([true, false, true, false, true]);
  // On the panel: Allow on the stale card records nothing, Deny is sent.
  setup({ terminals: [shep], exec: panelExec({ ...PANEL_VIEW, cards: [stale] }) });
  const d = copy("decisions");
  await tick();
  settle(d);
  press(d, "down", "1", "enter");
  await tick();
  expect(answers(), "Allow on a stale guard card").toEqual([]);
  press(d, "2", "enter");
  await tick();
  expect(
    answers().map((a) => a.choice),
    "Deny on a stale guard card",
  ).toEqual(["Deny"]);
});

it("a card's title reads its kind, its issue, its size and its stakes; with no issue, where its desk is", async () => {
  const spaces = [{ id: "sp1", name: "Guard-empty-secret_Bercail", tabs: [] }];
  const bound = { ...card("Q1@1").target, issue: "app-1" };
  const title = (extra: any) => cardWords(card("Q1@1", extra), spaces).title;
  expect(
    ["planning", "review", "action", "guard", "land"].map((kind) => title({ kind, target: bound, change: null })),
    "each kind",
  ).toEqual(["PLAN · app-1", "REVIEW · app-1", "ACTION · app-1", "GUARD · app-1", "LAND · app-1"]);
  expect(title({ target: bound, change: { lines: 347, stakes: "high" } }), "size and stakes").toEqual(
    "REVIEW · app-1 · 347 lines · high-stakes",
  );
  expect(title({ target: { ...bound, issue: null } }), "no issue").toEqual(
    "REVIEW · Guard-empty-secret_Bercail · 347 lines",
  );
  // On the panel, the title starts each card.
  await shown([card("Q1@1", { target: bound }), card("Q2@1")], { spaces });
  expect([reads("Q1@1")[0], reads("Q2@1")[0]], "the cards' first words").toEqual([
    "REVIEW · app-1 · 347 lines",
    "REVIEW · Guard-empty-secret_Bercail · 347 lines",
  ]);
});

it("a card with no pick left to wait for has no clock; one that is not fresh says what it waits on, and a one-way door has no deadline", async () => {
  const at = (min: any) => new Date(Date.now() + min * 60000).toISOString();
  const due = at(20.5);
  const door = { kind: "planning", change: null, deadline: due, defaulted: null };
  const took = { ...door, deadline: at(-5), defaulted: { choice: "LGTM", at: at(-4) } };
  const guard = { kind: "guard", options: ["Allow", "Deny"], guard: { expires: due, defaults: true } };
  const timer = (extra: any) => cardWords(card("Q1@1", extra), []).timer;
  expect(
    [
      timer(took),
      timer({ ...took, reversed: { choice: null, at: at(-1) } }),
      timer({ kind: "land", status: "landing", landing: { step: "ci", detail: null, at: null } }),
      timer({ ...guard, defaulted: { choice: "Allow", at: at(-1) } }),
    ],
    "defaulted, reversed, landing, a guard card that defaulted",
  ).toEqual([null, null, null, null]);
  expect(
    [
      timer({ ...door, status: "stale", reasons: ["base changed"], refreshing: { since: at(-1), onto: null } }),
      timer({ ...door, status: "unavailable", reasons: [] }),
    ],
    "a refresh, a check that gave no answer",
  ).toEqual([`due ${hhmm(due)} · waits while refreshing`, `due ${hhmm(due)} · waits while unknown`]);
  // On the panel a clock stands out; "no deadline" does not.
  await shown([card("Q1@1", door), card("Q2@1", { deadline: null, defaulted: null })]);
  const clock = (token: string) => {
    const e = under(el(`decision-head-${token}`).kids[0])[2]; // the row, its title, its clock
    return [strings(e)[0], e.styles.text_color[0]];
  };
  expect([clock("Q1@1"), clock("Q2@1")], "each clock and its color").toEqual([
    [`LGTM after ${hhmm(due)} if unchanged · 20 min`, "foreground"],
    ["no deadline", "dim"],
  ]);
});

it("a fresh card says nothing of its state; a stale, refreshing or unknown one says it in one line, with the full reason as its tooltip", async () => {
  const refreshing = { since: "2026-11-14T20:31:00.000Z", onto: null };
  const cards = [
    card("Q1@1"),
    card("Q2@1", { status: "stale", reasons: ["stagedTree changed", "base changed"] }),
    card("Q3@1", { status: "stale", reasons: ["base changed"], refreshing }),
    card("Q4@1", {
      status: "unavailable",
      reasons: ["policy unavailable; not checked", "target unavailable: no repo"],
    }),
    card("Q5@1", { status: "unavailable", reasons: [] }),
  ];
  await shown(cards);
  // A state line's words and tooltip, then its color.
  const line = (token: string) => [...stateLine(token)!, el(`decision-state-${token}`).styles.text_color[0]];
  expect(stateLine("Q1@1"), "a fresh card's state line").toBeNull();
  expect(reads("Q1@1"), "a fresh card").not.toContain("open");
  expect(
    cards.slice(1).map((c) => line(c.token)),
    "state lines",
  ).toEqual([
    [
      "stale: the staged change, the base",
      "Changed since Shep asked: the staged change, the base. Shep must ask again.",
      "blocked",
    ],
    [
      "refreshing: the base",
      `Changed since Shep asked: the base. You asked again at ${hhmm(refreshing.since)}: Shep is refreshing it, then revises or withdraws this card.`,
      "blocked",
    ],
    [
      "can't check: the repo's policy could not be read; no repo",
      "Can't check it now: the repo's policy could not be read; no repo.",
      "unknown",
    ],
    ["can't check: no answer from bercail", "Can't check it now: no answer from bercail.", "unknown"],
  ]);
});

it("a defaulted, reversed or landing card says so in one line; OK and Reverse carry why it defaulted as their tooltip", async () => {
  const plan = {
    kind: "planning",
    options: ["auth", "search"],
    change: null,
    recommendation: { choice: "auth", why: "it unblocks search" },
    deadline: "2026-11-14T20:30:00.000Z",
    defaulted: { choice: "auth", at: "2026-11-14T20:31:00.000Z" },
  };
  const [by, at] = [hhmm(plan.deadline), hhmm(plan.defaulted.at)];
  const took = `two-way door: nobody picked by ${by}, so it took Shep's recommendation, auth.`;
  const land = { kind: "land", options: ["Ship it", "Not yet"], status: "landing" };
  const cards = [
    card("Q1@1", plan),
    card("Q2@1", { ...plan, status: "stale", reasons: ["head changed"] }),
    card("Q3@1", { ...plan, status: "unavailable", reasons: ["policy unavailable; not checked"] }),
    card("Q4@1", { ...plan, reversed: { choice: "search", at: "2026-11-14T20:40:00.000Z" } }),
    card("Q5@1", { ...plan, reversed: { choice: null, at: "2026-11-14T20:40:00.000Z" } }),
    card("Q6@1", { ...land, landing: { step: "ci", detail: "1 of 2 runs passed", at: null } }),
    card("Q7@1", { ...land, landing: { step: null, detail: null, at: null } }),
  ];
  await shown(cards);
  expect(
    cards.map((c) => stateLine(c.token)),
    "state lines",
  ).toEqual([
    [
      `defaulted to auth at ${at}`,
      `${took} OK keeps it as your pick; Reverse tells Shep to undo it; Close leaves it Shep's default.`,
    ],
    [
      `defaulted to auth at ${at} · stale: new commits`,
      `${took} Changed since: new commits. Nothing to confirm: OK and Reverse need it unchanged. Close leaves it Shep's default.`,
    ],
    [
      `defaulted to auth at ${at} · can't check: the repo's policy could not be read`,
      `${took} Can't check it now: the repo's policy could not be read. OK and Reverse wait until it can; Close leaves it Shep's default.`,
    ],
    [
      "reversed to search",
      "You reversed its default, auth, to search. Shep undoes what it did on it; the card leaves once Shep has.",
    ],
    [
      "reversed",
      "You reversed its default, auth, with no other choice. Shep undoes what it did on it or asks again; the card leaves once Shep has.",
    ],
    [
      "landing: at its ci step",
      "You shipped it. Landing, at its ci step: 1 of 2 runs passed. Shep tells you how it ends.",
    ],
    ["landing: picked; waiting for its worker", "You shipped it. Picked; waiting for its worker to start."],
  ]);
  // The explanation of a default is on the two buttons that settle it.
  const why = tip("decision-state-Q1@1");
  expect([tip("decision-ok-Q1@1"), tip("decision-reverse-Q1@1")], "OK and Reverse").toEqual([why, why]);
});

it("a card reads kind and clock, state, the question, Shep's recommendation, the brief, what a pick pushes, then the choices", async () => {
  const due = new Date(Date.now() + 20.5 * 60000).toISOString();
  const push = {
    approves: "Push it",
    remote: "origin",
    refs: ["refs/heads/master"],
    url: "git@example.invalid:team/app.git",
  };
  const c = card("Q1@1", {
    kind: "action",
    prompt: "Push it to master?",
    options: ["Push it", "Not yet"],
    recommendation: { choice: "Push it", why: "CI is green" },
    push,
    deadline: due,
    defaulted: null,
    status: "stale",
    reasons: ["head changed"],
    target: { ...card("Q1@1").target, issue: "app-1" },
  });
  await shown([c]);
  expect(reads("Q1@1").slice(0, 9), "top to bottom").toEqual([
    "ACTION · app-1 · 347 lines",
    `due ${hhmm(due)} · waits while stale`,
    "stale: new commits",
    "Push it to master?",
    "★ Push it: CI is green",
    "The guard now blocks empty secrets.",
    'Picking "Push it" lets Shep push the answered commit to origin (git@example.invalid:team/app.git): refs/heads/master, once.',
    "1 Push it ★",
    "2 Not yet",
  ]);
  // The question is the strongest type on the card.
  expect(
    under(el("decision-Q1@1"))
      .filter((e) => e.styles.font_semibold)
      .flatMap(strings),
    "what is semibold",
  ).toEqual(["Push it to master?"]);
});

it("a long brief starts cut, with More to show it whole and Less to cut it again; a guard or land card's brief is never cut", async () => {
  const long = ["one", "two", "three", "four", "five"].map((n) => `Line ${n} of the brief.`).join("\n");
  const cut = "Line one of the brief.\nLine two of the brief.\nLine three of the brief.…";
  const d = await shown([
    card("Q1@1", { brief: long }),
    card("Q2@1", {
      brief: long,
      kind: "guard",
      options: ["Allow", "Deny"],
      guard: { expires: "2099-01-01T00:00:00.000Z", defaults: false },
    }),
    card("Q3@1", { brief: long, kind: "land", options: ["Ship it", "Not yet"] }),
    card("Q4@1"),
  ]);
  // A card's brief as it shows, and the label of its More button, if any.
  const brief = (token: string) => {
    const more = el(`decision-more-${token}`);
    return [
      reads(token).find((x) => x.startsWith("Line ") || x.startsWith("The guard")),
      more ? strings(more)[0] : null,
    ];
  };
  const click = (id: string) => {
    el(id).on.on_click(null, cx);
    herdr.els.length = 0;
    d.render(cx);
  };
  expect(
    ["Q1@1", "Q2@1", "Q3@1", "Q4@1"].map(brief),
    "a long brief, a guard card's, a land card's, a short one",
  ).toEqual([
    [cut, "More"],
    [long, null],
    [long, null],
    ["The guard now blocks empty secrets.", null],
  ]);
  click("decision-more-Q1@1");
  expect(brief("Q1@1"), "after More").toEqual([long, "Less"]);
  click("decision-more-Q1@1");
  expect(brief("Q1@1"), "after Less").toEqual([cut, "More"]);
  expect(answers(), "More and Less answer nothing").toEqual([]);
});

it("a brief is long past 3 lines or 240 characters, and is cut at a word, never inside a character", () => {
  const shows = (brief: any) => briefShown(card("Q1@1", { brief }), false);
  const whole = (brief: any) => ({ text: brief, more: null });
  const words = (n: number) => Array(n).fill("word").join(" "); // 5n - 1 characters
  const three = "one\ntwo\nthree";
  expect([shows(three), shows(`${words(48)} `), shows("a".repeat(240))], "3 lines, 240 characters").toEqual([
    whole(three),
    whole(`${words(48)} `),
    whole("a".repeat(240)),
  ]);
  expect(shows(`${three}\nfour`), "4 lines").toEqual({ text: `${three}…`, more: "More" });
  // 241 characters end inside the 49th word: the cut keeps 48 whole words.
  expect(shows(`${words(48)} w`), "241 characters").toEqual({ text: `${words(48)}…`, more: "More" });
  expect(shows(`${"a".repeat(240)} tail`), "a word that ends at 240").toEqual({
    text: `${"a".repeat(240)}…`,
    more: "More",
  });
  expect(shows("a".repeat(300)), "one word longer than the limit").toEqual({
    text: `${"a".repeat(240)}…`,
    more: "More",
  });
  expect(shows([words(30), words(30), "three", "four"].join("\n")), "3 lines past 240 characters").toEqual({
    text: `${words(30)}\n${words(18)}…`,
    more: "More",
  });
  // An emoji is one character but two UTF-16 units: a cut between them is text Herdr cannot draw.
  const emoji = shows(`${"a".repeat(239)}😀tail`);
  expect([emoji, emoji.text.isWellFormed()], "a cut at an emoji").toEqual([
    { text: `${"a".repeat(239)}😀…`, more: "More" },
    true,
  ]);
  expect(shows("😀".repeat(240)), "240 emoji").toEqual(whole("😀".repeat(240)));
  expect(shows(null), "no brief").toEqual({ text: "", more: null });
});

it("a guard card, and no other, has a stripe down its left edge in the blocked color", async () => {
  const guard = { options: ["Allow", "Deny"], guard: { expires: "2099-01-01T00:00:00.000Z", defaults: false } };
  await shown([
    card("Q1@1"),
    card("Q2@1", { kind: "guard", ...guard }),
    card("Q3@1", { kind: "land", options: ["Ship it", "Not yet"] }),
    card("Q4@1", { kind: "planning", change: null }),
    card("Q5@1", { kind: "action" }),
  ]);
  expect(
    herdr.els.filter((e) => e.id?.startsWith("decision-guard-")).map((e) => [e.id, e.styles.w[0], e.styles.bg[0]]),
    "stripes",
  ).toEqual([["decision-guard-Q2@1", 3, "blocked"]]);
});

it("a guard or land card's Discuss bar says to answer on the panel card, a shipped land card's that it was shipped, and its ✕ tooltip says it goes back without answering", async () => {
  const guard = card("Q1@1", {
    kind: "guard",
    options: ["Allow", "Deny"],
    guard: { expires: "2099-01-01T00:00:00.000Z", defaults: false },
  });
  const land = card("Q2@1", { kind: "land", options: ["Ship it", "Not yet"] });
  // As the panel sends a shipped one: the pick shows as its answer, and its chain runs.
  const shipped = card("Q4@1", {
    kind: "land",
    options: ["Ship it", "Not yet"],
    status: "landing",
    defaulted: { choice: "Ship it", at: "2026-11-14T20:00:00.000Z" },
    landing: { step: "ci", detail: null, at: "2026-11-14T20:01:00.000Z" },
  });
  setup({ terminals: [shep], exec: panelExec({ ...PANEL_VIEW, cards: [guard, land, card("Q3@1"), shipped] }) });
  copy("decisions");
  await tick();
  const bar = (token: any) => {
    herdr.props = { role: "discuss", token };
    const b = new Shep();
    b.init({}, cx);
    herdr.els.length = 0;
    b.render(cx);
    return [
      texts().find((x: any) => /^(read-only branch|Discuss here)/.test(x)),
      herdr.els.find((e) => e.id === "discuss-close")?.styles.tooltip?.[0],
    ];
  };
  // Q9@1 left the panel while its dialog stayed open: nothing left to answer.
  expect([bar("Q1@1"), bar("Q2@1"), bar("Q3@1"), bar("Q4@1"), bar("Q9@1")], "bars").toEqual([
    ["Discuss here · answer on the panel card", "Back, without answering"],
    ["Discuss here · answer on the panel card", "Back, without answering"],
    ["read-only branch · /pick answers", "Back, without answering"],
    ["read-only branch · you shipped it; Shep tells you how it ends", "Back, without answering"],
    ["read-only branch", "Back, without answering"],
  ]);
});

it("o or OK records the person's OK on a fresh default only, and a default alone counts in the header", async () => {
  const plan = {
    kind: "planning",
    prompt: "Which desk first?",
    options: ["auth", "search"],
    change: null,
    recommendation: { choice: "auth", why: "it unblocks search" },
    deadline: "2026-11-14T20:30:00.000Z",
  };
  const view = {
    ...PANEL_VIEW,
    cards: [
      card("Q1@1", { ...plan, defaulted: { choice: "auth", at: "2026-11-14T20:31:00.000Z" } }),
      card("Q2@1", {
        ...plan,
        defaulted: { choice: "auth", at: "2026-11-14T20:31:00.000Z" },
        status: "stale",
        reasons: ["head changed"],
      }),
      card("Q3@1", { deadline: null, defaulted: null }),
    ],
  };
  setup({ terminals: [shep], exec: panelExec(view) });
  const d = copy("decisions");
  await tick();
  settle(d);
  // o on the fresh default records an OK, with no choice; Enter and the number keys pick nothing on it.
  press(d, "down", "2", "enter", "o");
  await tick();
  expect(
    answers().map(({ requestId: _requestId, ...a }) => a),
    "the OK",
  ).toEqual([{ token: "Q1@1", outcome: "ok", source: "panel picker" }]);
  // A stale default says why and takes no OK; o on a card that did not default records nothing.
  herdr.execs = [];
  press(d, "down", "o", "down", "o");
  await tick();
  expect(answers(), "an OK on a stale default or a pending card").toEqual([]);
  herdr.els.length = 0;
  d.render(cx);
  expect(tip("decision-state-Q2@1"), "stale default").toMatch(
    /Changed since: new commits\. Nothing to confirm: OK and Reverse need it unchanged\. Close leaves it Shep's default\.$/,
  );
  expect(
    herdr.els.find((e) => e.id === "decision-ok-Q2@1")?.on.on_click,
    "a stale default's OK clicks",
  ).toBeUndefined();
  // The OK button records the same as o.
  herdr.els.find((e) => e.id === "decision-ok-Q1@1").on.on_click(null, cx);
  await tick();
  expect(
    answers().map((a) => [a.token, a.outcome]),
    "the button's OK",
  ).toEqual([["Q1@1", "ok"]]);
  // With only defaults left, the header still counts them.
  setup({ terminals: [shep], exec: panelExec({ ...view, cards: view.cards.slice(0, 2) }) });
  const h = copy("header");
  await tick();
  herdr.els.length = 0;
  h.render(cx);
  expect(texts(), "header").toContain("Decisions 2 defaulted");
});

it("r reverses a fresh default, to the picked choice or none; a reversed card waits on Shep and is not counted", async () => {
  const plan = {
    kind: "planning",
    prompt: "Which desk first?",
    options: ["auth", "search"],
    change: null,
    recommendation: { choice: "auth", why: "it unblocks search" },
    deadline: "2026-11-14T20:30:00.000Z",
  };
  const defaulted = { choice: "auth", at: "2026-11-14T20:31:00.000Z" };
  const view = {
    ...PANEL_VIEW,
    cards: [
      card("Q1@1", { ...plan, defaulted }),
      card("Q2@1", { ...plan, defaulted, status: "stale", reasons: ["head changed"] }),
      card("Q3@1", { ...plan, defaulted, reversed: { choice: "search", at: "2026-11-14T20:40:00.000Z" } }),
    ],
  };
  setup({ terminals: [shep], exec: panelExec(view) });
  const d = copy("decisions");
  const h = copy("header");
  await tick();
  settle(d);
  // On the default's own choice, r reverses with no other choice; on another, to it.
  press(d, "down", "r");
  await tick();
  press(d, "2");
  herdr.els.length = 0;
  d.render(cx);
  expect(texts(), "reverse button").toContain("Reverse to search");
  press(d, "r");
  await tick();
  expect(
    answers().map(({ requestId: _requestId, ...a }) => a),
    "the reverses",
  ).toEqual([
    { token: "Q1@1", outcome: "reversed", source: "panel picker" },
    { token: "Q1@1", outcome: "reversed", choice: "search", source: "panel picker" },
  ]);
  // A stale default and a reversed one take no Reverse or OK.
  herdr.execs = [];
  press(d, "down", "r", "o", "down", "1", "r", "o");
  await tick();
  expect(answers(), "a Reverse on a stale or reversed card").toEqual([]);
  herdr.els.length = 0;
  d.render(cx);
  const all = texts();
  expect(all, "no reversed line").toContain("reversed to search");
  expect(tip("decision-state-Q3@1"), "why it waits").toEqual(
    "You reversed its default, auth, to search. Shep undoes what it did on it; the card leaves once Shep has.",
  );
  expect(
    herdr.els
      .filter((e) => e.id?.includes("Q3@1") && !["decision-Q3@1", "decision-head-Q3@1"].includes(e.id))
      .map((e) => e.id),
    "reversed card controls",
  ).toEqual(["decision-state-Q3@1", "decision-discuss-Q3@1", "decision-close-Q3@1"]);
  // The header counts the two defaults still waiting on you, not the reversed one.
  herdr.els.length = 0;
  h.render(cx);
  expect(texts(), "header").toContain("Decisions 2 defaulted");
});

it("x or Close takes any card off the panel, whatever its state, except a land card whose chain runs", async () => {
  const plan = {
    kind: "action",
    prompt: "Commit it?",
    options: ["Commit it", "Not yet"],
    change: null,
    recommendation: { choice: "Commit it", why: "tests pass" },
    deadline: "2026-11-14T20:30:00.000Z",
  };
  const defaulted = { choice: "Commit it", at: "2026-11-14T20:31:00.000Z" };
  const view = {
    ...PANEL_VIEW,
    cards: [
      card("Q1@1", { ...plan, defaulted, status: "stale", reasons: ["branch changed", "head changed"] }),
      card("Q2@1", { ...plan, defaulted, status: "unavailable", reasons: ["policy unavailable; not checked"] }),
      card("Q3@1", { ...plan, defaulted, reversed: { choice: null, at: "2026-11-14T20:40:00.000Z" } }),
      card("Q4@1", { deadline: null, defaulted: null }),
      card("Q5@1", { deadline: null, defaulted: null, status: "stale", reasons: ["head changed"] }),
      card("Q6@1", { ...plan, defaulted }),
      card("Q7@1", { kind: "land", deadline: null, defaulted: null, landing: { step: "ci", detail: null, at: null } }),
    ],
  };
  setup({ terminals: [shep], exec: panelExec(view) });
  const d = copy("decisions");
  await tick();
  settle(d);
  herdr.els.length = 0;
  d.render(cx);
  // The default its own commit moved says there is nothing to confirm, and Close is what clicks.
  expect(tip("decision-state-Q1@1"), "stale default").toMatch(
    /Changed since: the branch, new commits\. Nothing to confirm: OK and Reverse need it unchanged\. Close leaves it Shep's default\.$/,
  );
  expect(
    clicks().filter((id) => id.includes("Q1@1")),
    "stale default controls",
  ).toEqual(["decision-discuss-Q1@1", "decision-close-Q1@1"]);
  expect(
    herdr.els.find((e) => e.id === "decision-close-Q7@1"),
    "a land card whose chain runs has no Close",
  ).toBeFalsy();
  // x on each card: all but the landing one are closed.
  press(d, "down", "x", ...Array(6).fill(["down", "x"]).flat());
  await tick();
  expect(
    answers().map(({ requestId: _requestId, ...a }) => a),
    "the closes",
  ).toEqual(
    ["Q1@1", "Q2@1", "Q3@1", "Q4@1", "Q5@1", "Q6@1"].map((token) => ({
      token,
      outcome: "closed",
      source: "panel picker",
    })),
  );
  // The button records the same as x.
  herdr.execs = [];
  herdr.els.length = 0;
  d.render(cx);
  herdr.els.find((e) => e.id === "decision-close-Q4@1").on.on_click(null, cx);
  await tick();
  expect(
    answers().map((a) => [a.token, a.outcome]),
    "the button's Close",
  ).toEqual([["Q4@1", "closed"]]);
});

it("a stale card offers Ask again beside Close, which sends Shep a reask and answers nothing", async () => {
  const stale = { status: "stale", reasons: ["base changed"], deadline: null, defaulted: null };
  const view = {
    ...PANEL_VIEW,
    cards: [
      card("Q1@1", stale),
      card("Q2@1", { ...stale, kind: "planning" }),
      card("Q3@1", { deadline: null, defaulted: null }),
      card("Q4@1", { ...stale, defaulted: { choice: "LGTM", at: "2026-11-14T20:31:00.000Z" } }),
      card("Q5@1", {
        ...stale,
        kind: "guard",
        options: ["Allow", "Deny"],
        guard: { expires: "2026-11-14T22:00:00.000Z", defaults: false },
      }),
      card("Q6@1", { ...stale, kind: "land", options: ["Ship it", "Not yet"] }),
      card("Q7@1", { ...stale, status: "unavailable", reasons: ["policy unavailable; not checked"] }),
    ],
  };
  setup({ terminals: [shep], exec: panelExec(view) });
  const d = copy("decisions");
  await tick();
  settle(d);
  herdr.els.length = 0;
  d.render(cx);
  // Ask again sits next to Close on a pending stale card Shep revises in place, and on no other:
  // not fresh or unknown, not a default, not a guard or land card.
  const ids = herdr.els.filter((e) => /^decision-(reask|close)-/.test(e.id ?? "")).map((e) => e.id);
  expect(
    ids.filter((id) => id.startsWith("decision-reask-")),
    "Ask again buttons",
  ).toEqual(["decision-reask-Q1@1", "decision-reask-Q2@1"]);
  expect(ids.indexOf("decision-reask-Q1@1") + 1, "Ask again beside Close").toEqual(ids.indexOf("decision-close-Q1@1"));
  // The click sends the reask through the answer op, with no choice, and says it answered nothing.
  herdr.els.find((e) => e.id === "decision-reask-Q1@1").on.on_click(null, cx);
  for (let i = 0; i < 5; i++) await tick();
  expect(
    answers().map(({ requestId: _requestId, ...a }) => a),
    "the button's Ask again",
  ).toEqual([{ token: "Q1@1", outcome: "reask", source: "panel picker" }]);
  herdr.els.length = 0;
  d.render(cx);
  expect(texts(), "no note after Ask again").toContain(
    "Shep was asked to refresh the card and ask again; this answered nothing.",
  );
  // a on the keys does the same, and only on the cards that offer it.
  herdr.execs = [];
  press(d, "down", "a", ...Array(6).fill(["down", "a"]).flat());
  await tick();
  expect(
    answers().map((a) => [a.token, a.outcome]),
    "a on each card",
  ).toEqual([
    ["Q1@1", "reask"],
    ["Q2@1", "reask"],
  ]);
  // A refusal from the backend's live check says why, and no note claims Shep was asked.
  setup({
    terminals: [shep],
    exec: panelExec(view, { accepted: false, reason: "it is fresh: only a stale card is asked again" }),
  });
  const d2 = copy("decisions");
  await tick();
  settle(d2);
  press(d2, "down", "a");
  for (let i = 0; i < 5; i++) await tick();
  herdr.els.length = 0;
  d2.render(cx);
  const all = texts();
  expect(all, "refused Ask again").toContain("Not recorded: it is fresh: only a stale card is asked again.");
  expect(all, "refused Ask again").not.toContainEqual(expect.stringMatching(/^Shep was asked/));
});

it("a card Shep was asked again says it is refreshing, and a second Ask again says it is already asked", async () => {
  const refreshing = { since: "2026-11-14T20:31:00.000Z", onto: "677f99f4a1b2c3d4e5f60718293a4b5c6d7e8f90" };
  const view = {
    ...PANEL_VIEW,
    cards: [card("Q1@1", { status: "stale", reasons: ["base changed"], deadline: null, defaulted: null, refreshing })],
  };
  const w = cardWords(view.cards[0], []);
  expect(w.word, "its state").toEqual("refreshing");
  expect(
    /^Changed since Shep asked: the base\. You asked again at (2026-11-14 )?\d\d:\d\d: Shep is refreshing it, with the desk rebasing onto 677f99f, then revises or withdraws this card\.$/.test(
      w.why,
    ),
    "refreshing why",
  ).toBeTruthy();
  setup({
    terminals: [shep],
    exec: panelExec(view, { accepted: false, reason: "already asked again: Shep is refreshing it" }),
  });
  const d = copy("decisions");
  await tick();
  settle(d);
  herdr.els.length = 0;
  d.render(cx);
  expect(texts(), "no Asked again button").toContain("Asked again");
  // A second press still reaches the backend, which says it is already asked.
  herdr.els.find((e) => e.id === "decision-reask-Q1@1").on.on_click(null, cx);
  for (let i = 0; i < 5; i++) await tick();
  expect(
    answers().map((a) => [a.token, a.outcome]),
    "the second press",
  ).toEqual([["Q1@1", "reask"]]);
  herdr.els.length = 0;
  d.render(cx);
  const all = texts();
  expect(all, "second Ask again").toContain("Not recorded: already asked again: Shep is refreshing it.");
  expect(all, "second Ask again").not.toContainEqual(expect.stringMatching(/^Shep was asked/));
});

it("a new decision changes the header's count and nothing else", async () => {
  // Data never moves the view, the panel, or the keyboard: only the count changes.
  setup({ terminals: [shep], exec: panelExec({ ...PANEL_VIEW, cards: PANEL_VIEW.cards.slice(0, 1) }) });
  const h = copy("header");
  await tick();
  herdr.els.length = 0;
  h.render(cx);
  expect(texts(), "header").toContain("Decisions 1");
  herdr.exec = panelExec(PANEL_VIEW);
  await loadDecisions();
  herdr.els.length = 0;
  h.render(cx);
  expect(texts(), "header after a new decision").toContain("Decisions 3");
  expect(herdr.calls, "commands run by a data change").toEqual([]);
  expect(find(herdr.layout, "shep-decisions")?.hidden, "the panel starts hidden").toBe(true);
});

it("focus follows the mouse into Shep's block: on entering it, or on a move there while a pane has the keyboard, never over a panel left of it", async () => {
  let active = true;
  vi.stubGlobal("window", { is_window_active: () => active });
  const CONFIG = "/home/me/.config/bercail/config.toml";
  // The Shep view with Shep's block shown, and the header copy, once it read config.toml.
  async function header(text: any, focus: any) {
    setup({ terminals: [shep], exec: panelExec(PANEL_VIEW), files: text ? { [CONFIG]: text } : {}, focused: focus });
    const stack = find(herdr.layout, "shep-stack");
    stack.children.push({ id: "shep-t9", type: "block", content: { terminal: "t9" } });
    stack.active = "shep-t9";
    const h = copy("header");
    await tick();
    return h;
  }
  // The header block's bounds, as Herdr reports them with every pointer move in the window.
  const head = { x: 8, y: 8, width: 1000, height: 32 };
  const moveOver = (h: any, x: any, y: any, extra = {}) => {
    herdr.calls = [];
    herdr.els.length = 0;
    h.render(cx);
    herdr.els
      .find((e) => e.id === "shep-head")
      .on.on_window_mouse_move({ position: { x, y }, bounds: head, ...extra }, cx);
    return (
      calls("pane.focus")
        .map(([, a]) => a.terminal)
        .join(" ") || "none"
    );
  };
  const h = await header("[layout]\nfocus_follows_mouse = true\n", f({ terminal: "t9" }));
  const move = (x: number, y: number, extra?: any) => moveOver(h, x, y, extra);
  // Entering takes the keyboard back even while Herdr reports Shep focused (the Decisions panel had it).
  expect(move(100, 300), "entering Shep's block").toEqual("t9");
  expect(move(120, 320), "a move within it, Shep focused").toEqual("none");
  herdr.focused = f({ pane: "p1", terminal: "t1" });
  expect(move(130, 330), "a move within it while a pane has the keyboard").toEqual("t9");
  expect(move(130, 330), "a still pointer").toEqual("none");
  expect(move(100, 20), "the header itself").toEqual("none");
  expect(move(100, 300), "entering again").toEqual("t9");
  expect(move(1200, 300), "beside the column").toEqual("none");
  expect(move(110, 310, { pressed_button: "left" }), "a drag").toEqual("none");
  active = false;
  expect(move(140, 340), "another app active").toEqual("none");
  active = true;

  // A panel in the column left of Shep's block: nothing until it says where it ends, then only right of it.
  const panel = (role: any, bounds: any) => {
    const p = copy(role);
    herdr.els.length = 0;
    p.render(cx);
    herdr.els
      .find((e) => e.id === `${role}-root`)
      .on.on_window_mouse_move({ position: { x: 100, y: 600 }, bounds }, cx);
  };
  find(herdr.layout, "shep-side").hidden = false;
  find(herdr.layout, "shep-decisions").hidden = false;
  expect(move(600, 300), "a shown panel that has not said where it ends").toEqual("none");
  panel("decisions", { x: 9, y: 41, width: 400, height: 380 });
  expect(move(300, 300), "over the panel").toEqual("none");
  expect(move(600, 300), "right of the panel").toEqual("t9");
  find(herdr.layout, "shep-routines").hidden = false;
  expect(move(300, 600), "over a second panel that has not said where it ends").toEqual("none");
  expect(move(600, 600), "right of it").toEqual("none");
  panel("routines", { x: 9, y: 422, width: 400, height: 389 });
  expect(move(300, 610), "over the second panel").toEqual("none");
  expect(move(600, 610), "right of both panels").toEqual("t9");
  // The panels' column hidden: they take no room, whatever their own blocks say.
  find(herdr.layout, "shep-side").hidden = true;
  expect(move(100, 300), "where the panels were").toEqual("t9");
  find(herdr.layout, "shep-side").hidden = false;

  find(herdr.layout, "shep-stack").active = "shep-empty";
  expect(move(300, 650), "out over the panel").toEqual("none");
  expect(move(600, 300), "the stack not showing Shep").toEqual("none");
});

// One case each: every copy shares the config.toml the first one read.
it.each([
  "",
  "[layout]\nfocus_follows_mouse = false\n",
  '[policy."~/w"]\nrules = """\n[layout]\nfocus_follows_mouse = true\n"""\n',
  '# Policy strings use """.\n[policy."~/w"]\nrules = """\n[layout]\nfocus_follows_mouse = true\n"""\n',
])(
  "focus does not follow the mouse into Shep's block without [layout] focus_follows_mouse = true: %j",
  async (text) => {
    setup({
      terminals: [shep],
      exec: panelExec(PANEL_VIEW),
      files: text ? { "/home/me/.config/bercail/config.toml": text } : {},
      focused: f({ pane: "p1", terminal: "t1" }),
    });
    const stack = find(herdr.layout, "shep-stack");
    stack.children.push({ id: "shep-t9", type: "block", content: { terminal: "t9" } });
    stack.active = "shep-t9";
    const h = copy("header");
    await tick();
    herdr.els.length = 0;
    h.render(cx);
    herdr.els
      .find((e) => e.id === "shep-head")!
      .on.on_window_mouse_move({ position: { x: 100, y: 300 }, bounds: { x: 8, y: 8, width: 1000, height: 32 } }, cx);
    expect(calls("pane.focus"), "a move into Shep's block").toEqual([]);
  },
);

it("the header's Decisions toggle shows and hides the panel on a click", async () => {
  setup({ terminals: [shep], exec: panelExec(PANEL_VIEW) });
  const h = copy("header");
  await tick();
  const toggle = () => {
    herdr.els.length = 0;
    h.render(cx);
    return herdr.els.find((e) => e.id === "shep-decisions-toggle");
  };
  let stopped = false;
  toggle().on["on_mouse_down:left"](null, { stop_propagation: () => (stopped = true) });
  expect(stopped, "a press on the toggle must not drag the window").toBeTruthy();
  toggle().on.on_click();
  expect(find(herdr.layout, "shep-decisions").hidden, "a click must show the panel").toBeFalsy();
  toggle().on.on_click();
  expect(find(herdr.layout, "shep-decisions").hidden, "a second click must hide it").toBeTruthy();
  expect(
    herdr.calls.map(([n, a]) => `${n} ${a.id}`),
    "toggle commands",
  ).toEqual([
    "layout.show shep-decisions",
    "layout.show shep-side",
    "layout.hide shep-decisions",
    "layout.hide shep-side",
  ]);
});

it("Decisions and Routines share a column left of Shep's terminal, shown with the first panel and hidden with the last", async () => {
  const body = find(shipped, "shep-body");
  expect(
    [body?.type, ...(body?.children ?? []).map((c: any) => c.id)],
    "Shep's body: the panels' column, then Shep",
  ).toEqual(["row", "shep-side", "shep-stack"]);
  const side = find(shipped, "shep-side");
  expect(
    [side.type, side.hidden, ...side.children.map((c: any) => `${c.id} ${c.hidden}`)],
    "the panels' column",
  ).toEqual(["column", true, "shep-decisions true", "shep-routines true"]);
  // The column takes a share of the width, with a min that keeps cards readable.
  expect(side.min, "the column's min").toBeGreaterThanOrEqual(280);
  expect(side.size, "the column's size").not.toHaveProperty("px");
  setup({ terminals: [shep], exec: panelExec(PANEL_VIEW) });
  const h = copy("header");
  await tick();
  const click = (id: any) => {
    herdr.els.length = 0;
    h.render(cx);
    herdr.els.find((e) => e.id === `shep-${id}-toggle`).on.on_click();
  };
  const shown = () =>
    ["shep-side", "shep-decisions", "shep-routines"].filter((id) => !find(herdr.layout, id).hidden).join(" ");
  click("decisions");
  expect(shown(), "Decisions shown").toEqual("shep-side shep-decisions");
  click("routines");
  expect(shown(), "both shown").toEqual("shep-side shep-decisions shep-routines");
  click("decisions");
  expect(shown(), "Routines left").toEqual("shep-side shep-routines");
  click("routines");
  expect(shown(), "neither: Shep takes the full width").toEqual("");
  // A panel left shown in a hidden column (an install that showed it under Shep) counts as hidden:
  // one click on its toggle shows it, and a click on the other toggle shows only that one.
  find(herdr.layout, "shep-routines").hidden = false;
  click("routines");
  expect(shown(), "one click shows it").toEqual("shep-side shep-routines");
  click("routines");
  find(herdr.layout, "shep-routines").hidden = false;
  click("decisions");
  expect(shown(), "the other toggle shows only its panel").toEqual("shep-side shep-decisions");
});

it("Discuss opens the question's branch in a dialog; closing it ends the branch and tells Shep", async () => {
  setup({ terminals: [shep], exec: panelExec(PANEL_VIEW) });
  const d = copy("decisions");
  await tick();
  settle(d);
  herdr.execs = [];
  herdr.els.length = 0;
  d.render(cx);
  herdr.els.find((e) => e.id === "decision-discuss-Q2@3").on.on_click(null, cx);
  for (let i = 0; i < 5; i++) await tick();
  const run = herdr.execs.find((e) => e[0] === "hc");
  expect(run.slice(1), "the branch's terminal").toEqual([
    "run",
    "--bg",
    "--json",
    "--no-parent",
    "--no-notify",
    "--rm",
    "--name",
    "shep-discuss-q2-3",
    "--cwd",
    "/home/me",
    "--label",
    "bercail.role=shep-discuss",
    "--label",
    "bercail.question=Q2@3",
    "--",
    "bercail",
    "shep",
    "discuss",
    "Q2@3",
  ]);
  const [, dialog] = calls("openOverlay")[0];
  expect([dialog.kind, dialog.modal], "a dialog a click beside it does not close").toEqual(["dialog", true]);
  const [bar, term] = dialog.layout.children;
  expect(term.content, "the dialog shows the branch's terminal").toEqual({ terminal: "t30" });
  expect([bar.content.props.role, bar.content.props.token, bar.content.props.terminal], "bar").toEqual([
    "discuss",
    "Q2@3",
    "t30",
  ]);
  // A branch still running is reopened, not started twice.
  herdr.terminals = [
    shep,
    { address: "t31", state: "live", labels: { "bercail.role": "shep-discuss", "bercail.question": "Q2@3" } },
  ];
  herdr.execs = [];
  herdr.els.length = 0;
  d.render(cx);
  herdr.els.find((e) => e.id === "decision-discuss-Q2@3").on.on_click(null, cx);
  for (let i = 0; i < 5; i++) await tick();
  expect(
    herdr.execs.some((e) => e[1] === "run"),
    "a second branch started",
  ).toBeFalsy();
  expect(calls("openOverlay")[1][1].layout.children[1].content, "reopened on the running branch").toEqual({
    terminal: "t31",
  });
  // The bar: ✕ closes the dialog; the close ends the branch's Pi, tells Shep, and the keyboard goes back.
  herdr.props = { ...bar.content.props, overlay: "o9" };
  const b = new Shep();
  b.init({}, cx);
  herdr.els.length = 0;
  b.render(cx);
  expect(texts(), "bar").toEqual(expect.arrayContaining(["Discuss", "LGTM to land it?"]));
  herdr.els.find((e) => e.id === "discuss-close").on.on_click();
  expect(calls("closeOverlay").at(-1), "✕ closes the dialog").toEqual(["closeOverlay", "o9"]);
  herdr.execs = [];
  herdr.calls = [];
  await b.close();
  expect(herdr.execs[0].slice(0, 3), "the branch's Pi ends").toEqual(["hc", "kill", "t30"]);
  const told = herdr.execs.find((e) => said(e).startsWith("shep question closed"));
  expect(coreArgv(told!).slice(4), "Shep is told of this close").toEqual(["Q2@3", bar.content.props.opening]);
  expect(/^[A-Za-z0-9_-]+$/.test(bar.content.props.opening), "opening").toBeTruthy();
  expect(calls("pane.focus"), "the keyboard goes back").toEqual([["pane.focus", { pane: "p1" }]]);
});

it("the panel keeps reloading after Discuss closes, and Shep is told while the branch's Pi still runs", async () => {
  // Herdr drops a dialog's copy as it closes: a call that copy started may never settle
  // (hanging). Seen in Herdr 0.1.18: a load started there stayed in flight, so no later load ran.
  setup({ terminals: [shep] });
  find(herdr.layout, "shep-side").hidden = false;
  find(herdr.layout, "shep-decisions").hidden = false;
  let hanging: ((cmd: string, args: string[]) => boolean) | null = null;
  const serve = panelExec(PANEL_VIEW);
  herdr.exec = (cmd, args) => (hanging?.(cmd, args) ? new Promise(() => {}) : serve(cmd, args));
  copy("decisions");
  for (let i = 0; i < 5; i++) await tick();
  const panels = () => herdr.execs.filter((e) => said(e).startsWith("shep question panel")).length;
  const bar = (token: any) => {
    herdr.props = { role: "discuss", terminal: "t30", token, opening: "o1", back: { pane: "p1" }, overlay: "o9" };
    const b = new Shep();
    b.init({}, cx);
    return b;
  };
  const told = (token: any) =>
    herdr.execs.some((e) => said(e).startsWith("shep question closed") && coreArgv(e)[4] === token);
  // Its Pi ended after /pick: hc kill and the close answer at once, and a load it starts hangs.
  const b1 = bar("Q1@1");
  hanging = (cmd: any, args: any) => said([cmd, ...args]) === "shep question panel";
  b1.close();
  for (let i = 0; i < 5; i++) await tick();
  hanging = null;
  expect(told("Q1@1"), "Shep was not told of the close").toBeTruthy();
  const before = panels();
  for (const f of herdr.timers) f(cx); // the panel's own 30-second look
  for (let i = 0; i < 5; i++) await tick();
  expect(panels(), "the panel keeps reloading after Discuss closed").toBeGreaterThan(before);
  // ✕ while its Pi still runs: hc kill hangs too, and Shep is still told.
  const b2 = bar("Q2@3");
  hanging = () => true;
  b2.close();
  for (let i = 0; i < 5; i++) await tick();
  hanging = null;
  expect(told("Q2@3"), "Shep was not told of the close while the branch's Pi ran").toBeTruthy();
});

it("no scripted command (keys.json, the palette, herdr-app do) answers or opens the Decisions panel", async () => {
  // keys.json, the palette, herdr-app do and toasts all arrive through nextCommand. The nav
  // copy takes them; none, made up or real, runs a question command or opens the panel.
  setup({ terminals: [shep], exec: panelExec(PANEL_VIEW) });
  let waits = 0;
  herdr.nextCommand = () => (waits++, new Promise(() => {}));
  copy("decisions");
  copy("header");
  expect(waits, "a Decisions or header copy waits for commands").toBeFalsy();
  herdr.props = {};
  v = nav();
  expect(waits, `the nav copy must wait for commands (${waits})`).toBe(1);
  for (let i = 0; i < 5; i++) await tick(); // the copies' first loads
  herdr.execs = [];
  herdr.calls = [];
  const made = ["answer:Q1@1:LGTM", "decisions", "discuss:Q1@1", "reply:Q1@1 yes", "thread:topic-Q1@1", "desk:discuss"];
  for (const c of [
    ...Object.values<string>(keys)
      .filter((a) => a.startsWith("bercail-shep."))
      .map((a) => a.slice(13)),
    ...made,
  ])
    await v.command(c);
  expect(
    herdr.execs.some((e) => e.join(" ").includes("question")),
    "a command ran",
  ).toBeFalsy();
  expect(
    herdr.calls.some(([, a]) => a?.id === "shep-decisions"),
    "a command opened the panel",
  ).toBeFalsy();
});

it("an answer blocks another pick or Close across copies until a read started after the answer returns", async () => {
  const d = await shown([card("Q1@1")]);
  const other = copy("decisions");
  await tick();
  const old = Promise.withResolvers<void>();
  const fresh = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  let reads = 0;
  herdr.exec = async (cmd, args) => {
    if (said([cmd, ...args]) === "shep question panel") {
      if (++reads === 1) {
        await old.promise;
        return panelExec(PANEL_VIEW)(cmd, args);
      }
      await fresh.promise;
      return panelExec({ ...PANEL_VIEW, cards: [] })(cmd, args);
    }
    await answer.promise;
    return panelExec(PANEL_VIEW)(cmd, args);
  };
  const before = loadDecisions();
  draw(other);
  const close = el("decision-close-Q1@1").on.on_click;
  draw(d);
  clickOn("decision-accept-Q1@1");
  close(null, cx); // the other copy has not redrawn yet
  answer.resolve();
  await tick();
  old.resolve();
  await before;
  await tick();
  settle(d);
  press(d, "down", "enter", "x");
  await tick();
  draw(other);
  expect(clicks()).not.toContain("decision-close-Q1@1");
  fresh.resolve();
  await tick();
  draw(d);
  expect(texts()).toContain("Nothing waits on you.");
  expect(answers().map((a) => a.choice)).toEqual(["LGTM"]);
});

it.each([
  ["before", "question is answered"],
  ["after", "question is superseded"],
] as const)("a card leaving %s a refused reply keeps the reason off its successor", async (when, reason) => {
  const old = card("Q1@1", { prompt: "Ship today?" });
  const d = await choosing([old]);
  const reply = Promise.withResolvers<void>();
  const view = { ...PANEL_VIEW, cards: [old] };
  herdr.exec = async (cmd, args) => {
    if (said([cmd, ...args]).startsWith("shep question answer ")) await reply.promise;
    return panelExec(view, { accepted: false, reason })(cmd, args);
  };
  press(d, "enter");
  if (when === "after") {
    reply.resolve();
    await tick();
    draw(d);
    expect(reads(old.token)).toContain(`Not recorded: ${reason}.`);
  }
  view.cards = [card("Q1@2")];
  await loadDecisions();
  reply.resolve();
  await tick();
  draw(d);
  expect(texts()).toContainEqual(expect.stringContaining(`“Ship today?” — Not recorded: ${reason}.`));
  expect(reads("Q1@2").join(" ")).not.toMatch(/Not recorded|Ship today/);
  clickOn("decision-dismiss-Q1@1");
  draw(d);
  expect(texts().join(" ")).not.toMatch(/Not recorded|Ship today/);
  expect(answers().map((a) => a.token)).toEqual([old.token]);
});

it.each([
  ["click", "Q1@2", "this revision was superseded"],
  ["Enter", "Q1@2", "this revision was superseded"],
  ["click", "Q1@1", "the deadline was removed"],
  ["Enter", "Q1@1", "the deadline was removed"],
] as const)("a late %s records nothing and says why on release: %s (%s)", async (how, token, reason) => {
  const deadline = new Date(Date.now() + 60000).toISOString();
  const old = card("Q1@1", { kind: "planning", prompt: "Ship today?", deadline });
  const d = await choosing([old]);
  if (how === "click") root().on["on_mouse_down:left"]({}, cx);
  else down(d, "enter");
  const next = token === old.token ? { ...old, deadline: null } : card(token, { kind: "planning", deadline: null });
  herdr.exec = panelExec({ ...PANEL_VIEW, cards: [next] });
  await loadDecisions();
  draw(d);
  if (how === "click") {
    el("decision-accept-Q1@1").on.on_click(null, cx);
    root().on.on_window_mouse_up({}, cx);
  } else up(d, "enter");
  await tick();
  draw(d);
  expect(answers()).toEqual([]);
  expect(texts()).toContainEqual(expect.stringContaining(`“Ship today?” — Not recorded: ${reason}`));
  expect(reads(token)).toContain("Pick a choice");
  expect(reads(token).join(" ")).not.toMatch(/Not recorded/);
  if (token !== old.token) expect(reads(token)).not.toContain(old.prompt);
});

it.each(["accept", "reverse"])("a number key cannot change the choice under a held %s button", async (button) => {
  const past = new Date(Date.now() - 60000).toISOString();
  const plan = card("Q1@1", {
    kind: "planning",
    deadline: button === "reverse" ? past : null,
    defaulted: button === "reverse" ? { choice: "LGTM", at: past } : null,
  });
  const d = await choosing([plan]);
  press(d, "1");
  const id = `decision-${button}-${plan.token}`;
  const click = el(id).on.on_click;
  root().on["on_mouse_down:left"]({}, cx);
  press(d, "2");
  click(null, cx);
  root().on.on_window_mouse_up({}, cx);
  await tick();
  expect(answers().map((a) => [a.outcome, a.choice])).toEqual([
    button === "accept" ? [undefined, "LGTM"] : ["reversed", undefined],
  ]);
});

it.each([false, true])(
  "a changed approval target explains a refused Enter even across expiry (%s)",
  async (expires) => {
    // Settle takes 100 ms. Enter goes down at 150 ms and up at 200 ms.
    const deadline = expires ? new Date(Date.now() + 175).toISOString() : null;
    const c = card("Q1@1", { kind: expires ? "action" : "review", deadline });
    const d = await choosing([c]);
    down(d, "enter");
    const stale = { ...c, status: "stale", reasons: ["stagedTree changed"] };
    herdr.exec = panelExec({ ...PANEL_VIEW, cards: [stale] });
    await loadDecisions();
    up(d, "enter");
    await tick();
    draw(d);
    expect(answers()).toEqual([]);
    expect(texts()).toContainEqual(expect.stringMatching(/Not recorded: .*the staged change/));
  },
);

it("a review stale at press names the target even when fresh on release", async () => {
  const review = card("Q1@1");
  const d = await choosing([card(review.token, { status: "stale", reasons: ["stagedTree changed"] })]);
  down(d, "enter");
  herdr.exec = panelExec({ cards: [review] });
  await loadDecisions();
  up(d, "enter");
  await tick();
  draw(d);
  expect(answers()).toEqual([]);
  expect(texts()).toContainEqual(expect.stringMatching(/Not recorded: .*the staged change/));
});

it("Close racing an answer elsewhere shows neither Answering nor a withdrawal error on the next card", async () => {
  const d = await shown([card("Q1@1")]);
  const reply = Promise.withResolvers<void>();
  herdr.exec = async (cmd, args) => {
    if (said([cmd, ...args]).startsWith("shep question answer ")) {
      await reply.promise;
      return { code: 1, stdout: "", stderr: "question is answered; only a pending question can be withdrawn" };
    }
    return panelExec({ ...PANEL_VIEW, cards: [card("Q2@1")] })(cmd, args);
  };
  clickOn("decision-close-Q1@1");
  draw(d);
  const during = texts();
  reply.resolve();
  await tick();
  draw(d);
  expect(el("decision-Q2@1")).toBeDefined();
  expect(texts().join(" ")).not.toMatch(/withdrawn|Not recorded/);
  expect(during).not.toContain("Answering…");
  expect(answers().map((a) => a.outcome)).toEqual(["closed"]);
});

it.each([false, true])(
  "both inbox failures stay visible without reopening either answered card (watch first: %s)",
  async (watchFirst) => {
    const d = await shown([card("Q1@1", { target: { issue: "app-1" } }), card("Q2@1", { target: { issue: "app-2" } })]);
    const reply = Promise.withResolvers<void>();
    herdr.exec = async (cmd, args) => {
      if (said([cmd, ...args]).startsWith("shep question answer ")) {
        await reply.promise;
        return { code: 1, stdout: "", stderr: "EEXIST: file already exists, mkdir 'inbox'" };
      }
      return panelExec({ ...PANEL_VIEW, cards: [] })(cmd, args);
    };
    clickOn("decision-accept-Q1@1");
    draw(d);
    clickOn("decision-accept-Q2@1");
    if (watchFirst) await loadDecisions();
    reply.resolve();
    await tick();
    draw(d);
    expect(el("decision-Q1@1")).toBeUndefined();
    expect(el("decision-Q2@1")).toBeUndefined();
    expect(texts()).toContainEqual(expect.stringMatching(/app-1.*LGTM to land it\?.*EEXIST.*inbox/));
    expect(texts()).toContainEqual(expect.stringMatching(/app-2.*LGTM to land it\?.*EEXIST.*inbox/));
    expect(texts().join(" ")).not.toMatch(/Not recorded|Answering/);
    clickOn("decision-dismiss-Q1@1");
    await loadDecisions();
    draw(d);
    expect(texts().join(" ")).not.toContain("app-1");
    expect(texts().join(" ")).toContain("app-2");
    expect(answers().map((a) => a.token)).toEqual(["Q1@1", "Q2@1"]);
  },
);

it.each(["fresh", "stale"])("a held Answer click checks the same revision after a refresh (%s)", async (status) => {
  const d = await shown([card("Q1@1")]);
  const answer = el("decision-accept-Q1@1").on.on_click;
  root().on["on_mouse_down:left"]({}, cx);
  herdr.exec = panelExec({ ...PANEL_VIEW, cards: [card("Q1@1", { status })] });
  await loadDecisions();
  draw(d);
  answer(null, cx);
  root().on.on_window_mouse_up({}, cx);
  await tick();
  expect(answers().map((a) => [a.token, a.choice])).toEqual(status === "fresh" ? [["Q1@1", "LGTM"]] : []);
});

it("a delivery warning keeps the diagnostic but not the ledger's revision keys", async () => {
  const d = await shown([card("Q1@1")]);
  const late = el("decision-accept-Q1@1").on.on_click;
  herdr.exec = (cmd, args) =>
    said([cmd, ...args]).startsWith("shep question answer ")
      ? { code: 1, stdout: "", stderr: "corrupt questions.json at Q41@1: missing current revision; not overwritten" }
      : panelExec({ ...PANEL_VIEW, cards: [] })(cmd, args);
  clickOn("decision-accept-Q1@1");
  await tick();
  draw(d);
  expect(texts().join(" ")).toMatch(/corrupt questions.json.*missing current revision/);
  expect(texts().join(" ")).not.toMatch(/Q\d+@\d+/);
  late(null, cx); // A stale click from another copy must not replace the delivery warning.
  draw(d);
  expect(texts().join(" ")).toMatch(/corrupt questions.json.*missing current revision/);
});

it("a missed mouse release cannot pin an answered card or submit its old button", async () => {
  const d = await shown([card("Q1@1")]);
  const accept = el("decision-accept-Q1@1").on.on_click;
  root().on["on_mouse_down:left"]({}, cx);
  herdr.exec = panelExec({ ...PANEL_VIEW, cards: [] });
  await loadDecisions();
  draw(d);
  root().on.on_window_mouse_move({ bounds: {}, pressed_button: "left" }, cx);
  draw(d);
  expect(el("decision-Q1@1"), "during the drag").toBeDefined();
  accept(null, cx);
  root().on.on_window_mouse_move({ bounds: {}, pressed_button: null }, cx);
  await tick();
  draw(d);
  expect(texts()).toContain("Nothing waits on you.");
  expect(answers()).toEqual([]);
});

it("switching windows releases the pressed frame when the ledger shows the land chain before Close replies", async () => {
  const d = await shown([card("Q1@1", { kind: "land" })]);
  const reply = Promise.withResolvers<void>();
  const landing = card("Q1@1", { kind: "land", status: "landing", landing: { step: "ci" } });
  herdr.exec = async (cmd, args) => {
    if (said([cmd, ...args]).startsWith("shep question answer ")) {
      await reply.promise;
      return { code: 1, stdout: "", stderr: "question is answered" };
    }
    return panelExec({ ...PANEL_VIEW, cards: [landing] })(cmd, args);
  };
  clickOn("decision-close-Q1@1");
  draw(d);
  root().on["on_mouse_down:left"]({}, cx);
  await loadDecisions();
  windowActive = false;
  for (const timer of herdr.timers) timer(cx);
  windowActive = true;
  draw(d);
  expect(el("decision-close-Q1@1")).toBeUndefined();
  reply.resolve();
  await tick();
  draw(d);
  expect(el("decision-Q1@1")).toBeDefined();
  expect(texts().join(" ")).not.toMatch(/question is answered|Answering|Closing/);
});

it("a failed refresh after an accepted pick shows the read error and reopening checks without another pick", async () => {
  const d = await shown([card("Q1@1")]);
  const header = copy("header");
  await tick();
  const toggle = () => {
    draw(header);
    el("shep-decisions-toggle").on.on_click();
  };
  toggle();
  await tick();
  draw(d);
  herdr.exec = (cmd, args) =>
    said([cmd, ...args]) === "shep question panel"
      ? { code: 1, stdout: "", stderr: "backend offline" }
      : panelExec(PANEL_VIEW)(cmd, args);
  clickOn("decision-accept-Q1@1");
  await tick();
  draw(d);
  expect(texts()).toContain("Can't read Shep's questions: backend offline");
  expect(texts()).not.toContain("Answering…");
  settle(d);
  press(d, "down", "enter", "x");
  await tick();
  toggle();
  herdr.exec = panelExec({ ...PANEL_VIEW, cards: [] });
  toggle();
  await tick();
  draw(d);
  expect(texts()).toContain("Nothing waits on you.");
  expect(answers()).toHaveLength(1);
});

it("a backend error stays with its open card through other picks and clears when that revision leaves", async () => {
  const view = { ...PANEL_VIEW, cards: [card("Q1@1"), card("Q2@1")] };
  const d = await shown(view.cards);
  herdr.exec = (cmd, args) => {
    if (said([cmd, ...args]).startsWith("shep question answer ")) throw new Error("backend offline");
    return panelExec(view)(cmd, args);
  };
  clickOn("decision-accept-Q1@1");
  await tick();
  draw(d);
  expect(clicks()).toContain("decision-accept-Q1@1");
  herdr.exec = panelExec({ ...view, cards: [card("Q1@1")] });
  clickOn("decision-accept-Q2@1");
  await tick();
  draw(d);
  expect(texts().join(" ")).toContain("backend offline");
  herdr.exec = panelExec({ ...view, cards: [card("Q1@2")] });
  await loadDecisions();
  draw(d);
  expect(texts().join(" ")).not.toContain("backend offline");
  expect(answers().map((a) => a.token)).toEqual(["Q1@1", "Q2@1"]);
});

it("a ledger change during a load is read by one more load", async () => {
  // A question written while a load runs may not be in what it read: the count must not
  // stay behind until some later write.
  setup({ terminals: [shep] });
  let release;
  herdr.exec = () =>
    new Promise(
      (r) => (release = () => r({ code: 0, stdout: JSON.stringify({ ...PANEL_VIEW, cards: [] }), stderr: "" })),
    );
  const h = copy("header");
  for (let i = 0; i < 5; i++) await tick(); // its first load reaches exec
  loadDecisions(); // the watch saw questions.json change mid-load
  herdr.exec = panelExec(PANEL_VIEW);
  release!();
  for (let i = 0; i < 5; i++) await tick();
  const loads = herdr.execs.filter((e) => said(e).startsWith("shep question panel")).length;
  expect(loads, "loads").toBe(2);
  herdr.els.length = 0;
  h.render(cx);
  expect(texts(), "the count stayed behind").toContain("Decisions 3");
});

it("with a backend, the Decisions panel reads, answers and discusses on it", async () => {
  // [herdr] backend = "box": Shep's ledger is on box, so the panel and Discuss run there,
  // a card finds box's space as box/sp1, and box's state path is never watched here.
  setup({
    files: { "/home/me/.config/bercail/config.toml": '[herdr]\nbackend = "box"\n' },
    terminals: [SHEP("box/t9")],
    exec: panelExec(PANEL_VIEW),
    spaces: [
      { id: "sp1", name: "a local space", tabs: [] },
      { id: "box/sp1", name: "Guard-empty-secret_Bercail", tabs: [] },
    ],
  });
  const d = copy("decisions");
  for (let i = 0; i < 5; i++) await tick();
  settle(d);
  const panels = () => herdr.execs.filter((e) => said(e).startsWith("shep question panel"));
  expect(panels().length, "panel reads").toBeGreaterThan(0);
  expect(new Set(panels().map(coreOn)), "where the panel ran").toEqual(new Set(["box"]));
  expect(herdr.watched ?? [], `watched ${herdr.watched} here`).toHaveLength(0);
  herdr.els.length = 0;
  d.render(cx);
  expect(texts(), "no box space name").toContain("REVIEW · Guard-empty-secret_Bercail · 347 lines · high-stakes");
  // Hidden, the count still follows box's ledger on the timer.
  const before = panels().length;
  for (const f of herdr.timers) f(cx);
  for (let i = 0; i < 5; i++) await tick();
  expect(panels().length, "the timer did not look at box's ledger with the panel hidden").toBe(before + 1);
  // A pick is recorded where the ledger is. (The timers ran with the panel unfocused, so it
  // settles again.)
  settle(d);
  press(d, "down", "enter");
  for (let i = 0; i < 5; i++) await tick();
  const answer = herdr.execs.find((e) => said(e).startsWith("shep question answer"));
  expect(coreOn(answer!), "where the answer ran").toBe("box");
  // The branch runs on box, in its home; its box address shows here as box/t30.
  herdr.execs = [];
  herdr.els.length = 0;
  d.render(cx);
  herdr.els.find((e) => e.id === "decision-discuss-Q1@1").on.on_click(null, cx);
  for (let i = 0; i < 5; i++) await tick();
  const run = herdr.execs.find((e) => e[0] === "hc" && e[1] === "run");
  expect(run?.on, "hc runs here").toBe(null);
  expect(run[run.indexOf("--on") + 1], "hc run --on").toBe("box");
  expect(run, "hc run").not.toContain("--cwd");
  const props = calls("openOverlay").at(-1)![1].layout.children[0].content.props;
  expect(props.terminal, "the branch's address here").toEqual("box/t30");
  herdr.props = props;
  const b = new Shep();
  b.init({}, cx);
  herdr.execs = [];
  await b.close();
  const closed = herdr.execs.find((e) => said(e).startsWith("shep question closed"));
  expect(coreOn(closed!), "where the close was told").toBe("box");
  expect(herdr.execs[0].slice(0, 3), "the branch ends on box").toEqual(["hc", "kill", "box/t30"]);
});

it("the Routines panel shows each routine's schedule, state, next and last run, and what its last run found", async () => {
  setup({ exec: routinesExec(ROUTINES_VIEW) });
  const r = copy("routines");
  for (let i = 0; i < 3; i++) await tick();
  herdr.els.length = 0;
  r.render(cx);
  const all = texts();
  // As the mod's clock(): HH:MM today, else with its date.
  const at = (iso: any) => {
    const d = new Date(iso),
      pad = (n: any) => String(n).padStart(2, "0");
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    return d.toDateString() === new Date().toDateString()
      ? time
      : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
  };
  for (const want of [
    "Routines",
    "5 routines · 2 paused · 1 running · 2 invalid",
    `scheduler ticked ${at("2026-11-24T07:59:00Z")}`,
    "cleanup",
    "at 07:30",
    "active",
    `next ${at("2026-11-24T12:30:00Z")}`,
    `last run ${at("2026-11-24T07:30:04Z")}: emitted, 2 new and 1 changed of 5`,
    "new  x's job is closed",
    "changed  y's desk is done",
    "new  w's card is old",
    "my-check",
    "every 4h",
    "paused",
    "paused after 3 failures in a row",
    `last run ${at("2026-11-24T07:30:04Z")}: failed: exit 2: no such repo`,
    "issues",
    "running, paused",
    `last run ${at("2026-11-24T07:30:04Z")}: skipped (quiet), 4 found, nothing new or changed`,
    "broken",
    "invalid",
    "no run or command",
  ])
    expect(all, `missing "${want}" in ${JSON.stringify(all)}`).toContain(want);
  // Only what was new or changed, and a paused routine has no next run.
  expect(
    all.some((x) => x.startsWith("same ")),
    "a same finding is listed",
  ).toBeFalsy();
  expect(
    all.filter((x) => x.startsWith("next ")),
    "next runs",
  ).toHaveLength(1);
  // The panel's actions are Show and Ask Shep, on each routine Shep's inbox can name; it never runs a routine.
  expect(
    herdr.els.filter((e) => e.on.on_click).map((e) => e.id),
    "buttons",
  ).toEqual([
    "routines-show",
    "routine-ask-cleanup",
    "routine-ask-my-check",
    "routine-ask-issues",
    "routine-ask-broken",
  ]);
  expect(routineWords(ROUTINE("new")).last, "a routine that never ran").toEqual("never run");
  // Findings from an earlier run than the last are dated; past 3, the rest are counted.
  const many = routineWords(
    ROUTINE("many", {
      last: RUN("skipped", { id: "later", reason: "quiet", counts: { found: 4, new: 0, changed: 0 } }),
      found: {
        run: "20261124T073000Z-41",
        end: "2026-11-24T07:30:04Z",
        counts: { found: 4, new: 4, changed: 0 },
        findings: ["a", "b", "c", "d"].map((key) => ({ key, title: key, status: "new" })),
      },
    }),
  );
  expect(
    routineWords(
      ROUTINE("old", {
        found: {
          run: "r1",
          end: null,
          counts: { found: 1, new: 1, changed: 0 },
          findings: [{ key: "a", title: "A", status: "new" }],
        },
      }),
    ).found,
    "a run whose line is gone",
  ).toEqual("found in an earlier run");
  expect([many.found, many.findings.length, many.more], "older and more findings").toEqual([
    `found ${at("2026-11-24T07:30:04Z")}`,
    3,
    "and 1 more: bercail routine show many --run 20261124T073000Z-41",
  ]);
  expect(routineWords(ROUTINE("x", { state_error: "cannot read it" })).word, "a state it cannot read").toEqual(
    "unreadable",
  );
  // A list that fails says why; a stopped scheduler and no routines are said so.
  setup({ exec: () => ({ code: 1, stdout: "", stderr: "error: boom" }) });
  const bad = copy("routines");
  for (let i = 0; i < 3; i++) await tick();
  herdr.els.length = 0;
  bad.render(cx);
  expect(texts(), "no error").toContain("Can't read the routines: error: boom");
  setup({ exec: routinesExec({ ...ROUTINES_VIEW, loop: { running: false, last_tick: null }, routines: [] }) });
  const none = copy("routines");
  for (let i = 0; i < 3; i++) await tick();
  herdr.els.length = 0;
  none.render(cx);
  for (const want of [
    "the scheduler is not running: bercail routine start",
    "No routines. Declare one as [routine.<name>] in ~/.config/bercail/config.toml.",
  ])
    expect(texts(), `missing "${want}" in ${JSON.stringify(texts())}`).toContain(want);
});

it("the header's Routines toggle shows and hides the panel and reads the routines when it opens", async () => {
  const block = find(shipped, "shep-routines");
  expect(block, "shep-routines").toMatchObject({
    hidden: true,
    content: { mod: "bercail-shep", props: { role: "routines" } },
  });
  setup({ terminals: [shep], exec: routinesExec(ROUTINES_VIEW) });
  const h = copy("header");
  await tick();
  const toggle = () => {
    herdr.els.length = 0;
    h.render(cx);
    return herdr.els.find((e) => e.id === "shep-routines-toggle");
  };
  let stopped = false;
  toggle().on["on_mouse_down:left"](null, { stop_propagation: () => (stopped = true) });
  expect(stopped, "a press on the toggle must not drag the window").toBeTruthy();
  const lists = () => herdr.execs.filter((e) => said(e).startsWith("routine list --json")).length;
  const before = lists();
  toggle().on.on_click();
  for (let i = 0; i < 3; i++) await tick();
  expect(find(herdr.layout, "shep-routines").hidden, "a click must show the panel").toBeFalsy();
  expect(lists(), `opening the panel must read the routines: ${before} then ${lists()}`).toBe(before + 1);
  toggle().on.on_click();
  expect(find(herdr.layout, "shep-routines").hidden, "a second click must hide it").toBeTruthy();
  expect(
    herdr.calls.map(([n, a]) => `${n} ${a.id}`),
    "toggle commands",
  ).toEqual([
    "layout.show shep-routines",
    "layout.show shep-side",
    "layout.hide shep-routines",
    "layout.hide shep-side",
  ]);
});

it("Ask Shep sends the person's words about one routine to bercail routine ask, on the backend, and runs nothing else", async () => {
  setup({
    files: { "/home/me/.config/bercail/config.toml": '[herdr]\nbackend = "box"\n' },
    exec: routinesExec(ROUTINES_VIEW),
  });
  const r = copy("routines");
  for (let i = 0; i < 5; i++) await tick();
  const render = () => {
    herdr.els.length = 0;
    r.render(cx);
  };
  const el = (id: any) => (render(), herdr.els.find((e) => e.id === id));
  herdr.scrolls = [];
  el("routine-ask-my-check").on.on_click(null, cx);
  render();
  // my-check's field is item 2, after its card.
  expect(herdr.scrolls, "Ask Shep scrolls its field into view").toEqual([2]);
  el("routine-ask-cleanup").on.on_click(null, cx);
  const field = (render(), herdr.els.find((e) => e.input));
  expect(field?.input.focused, "Ask Shep opens a field with the keyboard in it").toBe(true);
  // Nothing to send yet: Send waits for words.
  el("routine-send-cleanup").on.on_click?.(null, cx);
  await tick();
  expect(asks(), "an empty request is not sent").toHaveLength(0);
  field.input.set_value("  run it at 08:00 instead ");
  field.input.handlers.submit({}, cx);
  for (let i = 0; i < 5; i++) await tick();
  expect(
    asks().map((e) => [coreArgv(e), coreOn(e)]),
    "the ask",
  ).toEqual([[["bercail", "routine", "ask", "cleanup", "run it at 08:00 instead"], "box"]]);
  render();
  expect(
    herdr.els.some((e) => e.input),
    "the field must close once sent",
  ).toBeFalsy();
  expect(field.input.released, "the field's state must be released").toBeTruthy();
  expect(
    texts().some((x) => /^Sent to Shep at \d\d:\d\d$/.test(x)),
    "no note",
  ).toBeTruthy();
  // A failed ask keeps the words and says why.
  herdr.exec = routinesExec(ROUTINES_VIEW, { code: 1, stdout: "", stderr: "error: no Shep inbox yet\n" });
  el("routine-ask-my-check").on.on_click(null, cx);
  const again = (render(), herdr.els.find((e) => e.input));
  again.input.set_value("resume it");
  el("routine-send-my-check").on.on_click(null, cx);
  for (let i = 0; i < 5; i++) await tick();
  render();
  expect(texts(), "no error").toContain("Not sent: error: no Shep inbox yet");
  expect(herdr.els.find((e) => e.input)?.input.value(), "a failed ask keeps the words").toBe("resume it");
  // Cancel closes the field and sends nothing.
  el("routine-cancel-my-check").on.on_click(null, cx);
  render();
  expect(
    herdr.els.some((e) => e.input),
    "Cancel must close the field",
  ).toBeFalsy();
  // Nothing but the list and the asks ran: no pause, resume or run.
  const ran = herdr.execs.filter((e) => said(e) && !/^(routine (list --json|ask)|version) /.test(`${said(e)} `));
  expect(ran, "other commands").toEqual([]);
});

it("the Routines panel names the routines that need a look, and Show reveals each in turn", async () => {
  setup({ exec: routinesExec(ROUTINES_VIEW) });
  const r = copy("routines");
  for (let i = 0; i < 3; i++) await tick();
  const render = () => {
    herdr.els.length = 0;
    r.render(cx);
  };
  // The routines read afresh, as the 30 s reload does: every copy shares the list.
  const reload = async (routines: any) => {
    herdr.exec = routinesExec({ ...ROUTINES_VIEW, routines });
    copy("routines");
    for (let i = 0; i < 3; i++) await tick();
    render();
  };
  render();
  // A pause after failures and the invalid entries need a look; issues, paused by hand, does not.
  expect(texts(), "no look line").toContain("Needs a look: my-check, broken and _odd");
  // Its tooltip gives each one's problem, for a column too narrow for the line.
  expect(herdr.els.find((e) => e.id === "routines-look")?.styles.tooltip?.[0], "the line's tooltip").toEqual(
    "my-check, paused after 3 failures in a row\nbroken, no run or command\n" +
      "_odd, a name is letters, digits, - and _, at most 64 of them",
  );
  const show = () => (render(), herdr.els.find((e) => e.id === "routines-show"));
  herdr.scrolls = [];
  for (let i = 0; i < 4; i++) {
    show().on.on_click(null, cx);
    render();
  }
  // my-check, broken and _odd are cards 1, 3 and 4 in config order; then my-check again.
  expect(herdr.scrolls, "Show reveals each in turn").toEqual([1, 3, 4, 1]);
  render();
  expect(herdr.scrolls, "a render without Show scrolls nothing").toHaveLength(4);
  // One routine is named with its problem; none, no line and no Show.
  const [cleanup, myCheck, issues] = ROUTINES_VIEW.routines;
  await reload([cleanup, myCheck, issues]);
  expect(texts(), "one").toContain("Needs a look: my-check, paused after 3 failures in a row");
  await reload([cleanup, issues]);
  // No look line with nothing to look at.
  expect(texts()).not.toContainEqual(expect.stringMatching(/^Needs a look/));
  expect(herdr.els.map((e) => e.id)).not.toContain("routines-show");
});

it("a reload that changes the routines' states keeps config order and the open Ask Shep field on its card", async () => {
  setup({ exec: routinesExec(ROUTINES_VIEW) });
  const r = copy("routines");
  for (let i = 0; i < 3; i++) await tick();
  const render = () => {
    herdr.els.length = 0;
    r.render(cx);
  };
  const isCard = (e: any) => (e.id ?? "").startsWith("routine-") && !/^routine-(list|ask-|send-|cancel-)/.test(e.id);
  render();
  herdr.els.find((e) => e.id === "routine-ask-issues").on.on_click(null, cx);
  // cleanup is paused after failures now and issues fails: neither moves up.
  const [cleanup, myCheck, issues, ...rest] = ROUTINES_VIEW.routines;
  herdr.exec = routinesExec({
    ...ROUTINES_VIEW,
    routines: [
      { ...cleanup, paused: true, failures: 3 },
      myCheck,
      { ...issues, running: false, paused: false, failures: 1 },
      ...rest,
    ],
  });
  copy("routines");
  for (let i = 0; i < 3; i++) await tick();
  render();
  expect(texts(), "not reloaded").toContain("failed 1 time in a row");
  expect(
    herdr.els.filter(isCard).map((e) => e.id),
    "order",
  ).toEqual(["routine-cleanup", "routine-my-check", "routine-issues", "routine-broken", "routine-_odd"]);
  const field = herdr.els.findIndex((e) => e.input);
  expect(herdr.els.slice(0, field).findLast(isCard)?.id, "the field's card").toEqual("routine-issues");
});

it("Esc in Ask Shep's field cancels it and sends nothing", async () => {
  setup({ exec: routinesExec(ROUTINES_VIEW) });
  const r = copy("routines");
  for (let i = 0; i < 3; i++) await tick();
  const render = () => {
    herdr.els.length = 0;
    r.render(cx);
  };
  render();
  herdr.els.find((e) => e.id === "routine-ask-cleanup").on.on_click(null, cx);
  render();
  const field = herdr.els.find((e) => e.input).input;
  field.set_value("run it at 08:00");
  // The row around the field hears its keys: a letter is the field's, Esc is Cancel.
  let stopped = 0;
  const kx = { ...cx, stop_propagation: () => stopped++ };
  herdr.els.find((e) => e.on.on_key_down)?.on.on_key_down({ key: "a", keystroke: "a" }, kx);
  render();
  expect(
    herdr.els.some((e) => e.input),
    "a letter stays with the field",
  ).toBe(true);
  expect(stopped, "a letter stays with the field").toBe(0);
  herdr.els.find((e) => e.on.on_key_down)?.on.on_key_down({ key: "escape", keystroke: "escape" }, kx);
  render();
  expect(
    herdr.els.some((e) => e.input),
    "Esc must close the field",
  ).toBeFalsy();
  expect([field.released, stopped], "released, stopped").toEqual([true, 1]);
  expect(asks(), "asks").toHaveLength(0);
});

it("Esc in Ask Shep's field gives the keyboard to a live Shep, but not while the ask is sending", async () => {
  const esc = (r: any) => {
    herdr.els.length = 0;
    r.render(cx);
    herdr.els.find((e) => e.on.on_key_down).on.on_key_down({ key: "escape", keystroke: "escape" }, cx);
  };
  const open = (r: any, name: any) => {
    herdr.els.length = 0;
    r.render(cx);
    herdr.els.find((e) => e.id === `routine-ask-${name}`).on.on_click(null, cx);
  };
  // No Shep: the field closes and nothing else moves.
  setup({ exec: routinesExec(ROUTINES_VIEW) });
  let r = copy("routines");
  for (let i = 0; i < 3; i++) await tick();
  open(r, "cleanup");
  esc(r);
  expect(calls("pane.focus"), "no Shep").toEqual([]);
  // A live Shep takes the keyboard back.
  setup({ exec: routinesExec(ROUTINES_VIEW), terminals: [SHEP("t9")] });
  r = copy("routines");
  for (let i = 0; i < 3; i++) await tick();
  open(r, "cleanup");
  esc(r);
  expect(
    calls("pane.focus").map(([, a]) => a),
    "Esc gives Shep the keyboard",
  ).toEqual([{ terminal: "t9" }]);
  // While the ask is on its way the field stays, and so does the keyboard.
  open(r, "issues");
  herdr.els.length = 0;
  r.render(cx);
  herdr.els.find((e) => e.input).input.set_value("pause it");
  herdr.els.find((e) => e.id === "routine-send-issues").on.on_click(null, cx);
  esc(r);
  expect(calls("pane.focus"), "Esc while sending").toHaveLength(1);
  await tick();
  expect(asks(), "the ask still went").toHaveLength(1);
});

it("Cancel, and a Send that closes the field, give the keyboard to a live Shep; a failed Send, or one the person pressed away from, does not", async () => {
  const render = (r: any) => {
    herdr.els.length = 0;
    r.render(cx);
  };
  const el = (r: any, id: any) => (render(r), herdr.els.find((e) => e.id === id));
  const open = (r: any, name: any, words: any) => {
    el(r, `routine-ask-${name}`).on.on_click(null, cx);
    render(r);
    herdr.els.find((e) => e.input).input.set_value(words);
  };
  const settled = async () => {
    for (let i = 0; i < 5; i++) await tick();
  };
  const moves = () => calls("pane.focus").map(([, a]) => a);
  // No Shep: Cancel and Send close the field, and nothing else moves.
  setup({ exec: routinesExec(ROUTINES_VIEW) });
  let r = copy("routines");
  await settled();
  open(r, "cleanup", "x");
  el(r, "routine-cancel-cleanup").on.on_click(null, cx);
  open(r, "cleanup", "run it at noon");
  el(r, "routine-send-cleanup").on.on_click(null, cx);
  await settled();
  expect([asks().length, moves()], "no Shep").toEqual([1, []]);
  // A live Shep takes the keyboard on Cancel, and once a Send lands, by the button or Enter.
  setup({ exec: routinesExec(ROUTINES_VIEW), terminals: [SHEP("t9")] });
  r = copy("routines");
  await settled();
  open(r, "cleanup", "x");
  el(r, "routine-cancel-cleanup").on.on_click(null, cx);
  expect(moves(), "Cancel").toEqual([{ terminal: "t9" }]);
  open(r, "cleanup", "run it at noon");
  el(r, "routine-send-cleanup").on.on_click(null, cx);
  expect(moves(), "Send before it lands").toHaveLength(1);
  await settled();
  expect(moves(), "Send once it lands").toHaveLength(2);
  open(r, "issues", "pause it");
  herdr.els.find((e) => e.input).input.handlers.submit({}, cx);
  await settled();
  expect([asks().length, moves().length], "Enter").toEqual([2, 3]);
  // A failed Send keeps the field, and the keyboard in it.
  herdr.exec = routinesExec(ROUTINES_VIEW, { code: 1, stdout: "", stderr: "error: no Shep inbox yet\n" });
  open(r, "my-check", "resume it");
  el(r, "routine-send-my-check").on.on_click(null, cx);
  await settled();
  expect(moves(), "a failed Send").toHaveLength(3);
  // A press outside the field while the ask is on its way (the Decisions panel, say) keeps the
  // keyboard where it went. It counts for that send only: the retry, left alone, gives it to Shep.
  el(r, "routine-send-my-check").on.on_click(null, cx);
  herdr.els.find((e) => e.on.on_mouse_down_out).on.on_mouse_down_out({}, cx);
  await settled();
  herdr.exec = routinesExec(ROUTINES_VIEW);
  el(r, "routine-send-my-check").on.on_click(null, cx);
  await settled();
  expect([asks().length, moves().length], "a retry after a failed Send the person pressed away from").toEqual([5, 4]);
  open(r, "cleanup", "run it at one");
  el(r, "routine-send-cleanup").on.on_click(null, cx);
  herdr.els.find((e) => e.on.on_mouse_down_out).on.on_mouse_down_out({}, cx);
  await settled();
  expect([asks().length, moves().length], "a Send the person pressed away from").toEqual([6, 4]);
});

it("a reload that grows a card above the open Ask Shep field keeps the field in view, even on a card taller than the list and zoomed; one scrolled away stays away", async () => {
  // Zoomed in: Herdr gives sizes in window px, the scroll in the px a script writes. An invalid
  // routine named __proto__ in my-check's place is still a card with a height.
  const [cleanup, , ...rest] = ROUTINES_VIEW.routines;
  const proto = ROUTINE("__proto__", {
    schedule: null,
    errors: ["a name is letters, digits, - and _, at most 64 of them"],
    next_due: null,
    paused: null,
    failures: null,
  });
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
  const frame = (items: any) => {
    Object.assign(L(), { laid: items.map((k: any) => H[k]), mt: items.map((k: any) => (k === "field" ? -8 : 0)) });
    herdr.els.length = 0;
    r.render(cx);
    for (const e of herdr.els.filter((x) => x.on.on_size_change))
      e.on.on_size_change({ width: 300, height: 1.2 * H[e.id.startsWith("ask-field-") ? "field" : e.id.slice(8)] }, cx);
  };
  const reload = async (routines: any) => {
    herdr.exec = routinesExec({ ...VIEW, routines });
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
  herdr.els.find((e) => e.id === "routine-ask-issues").on.on_click(null, cx);
  frame(withField);
  // issues' card is taller than the list: Ask Shep shows its field, not its top.
  expect(fieldShows(), "Ask Shep left the field out of view at").toBeTruthy();
  // cleanup fails now, a line taller: the field, in view, stays in view.
  H.cleanup = 160;
  await reload([{ ...cleanup, failures: 1 }, proto, ...rest]);
  expect(fieldShows(), "the grown card pushed the field out of view: scrolled to").toBeTruthy();
  // Show clicked with the field in view, and a reload lands before the next frame: Show wins.
  herdr.els.find((e) => e.id === "routines-show").on.on_click(null, cx);
  await reload([{ ...cleanup, failures: 1 }, proto, ...rest]);
  expect([herdr.scrolls!.at(-1), L().y], "Show to cleanup, the first to need a look").toEqual([0, 0]);
  // The person reads cleanup, the field out of view: a reload, even one that changes the
  // routines, leaves them there.
  const before = herdr.scrolls.length;
  await reload([{ ...cleanup, failures: 2 }, proto, ...rest]);
  expect([herdr.scrolls.length - before, L().y], "a reload with the field scrolled away").toEqual([0, 0]);
});

it("an invalid routine named __proto__ draws as one named otherwise, with no note", async () => {
  const odd = ROUTINES_VIEW.routines.at(-1);
  setup({ exec: routinesExec({ ...ROUTINES_VIEW, routines: [{ ...odd, name: "__proto__" }, odd] }) });
  const r = copy("routines");
  for (let i = 0; i < 3; i++) await tick();
  herdr.els.length = 0;
  r.render(cx);
  const at = (name: any) => herdr.els.findIndex((e) => e.id === `routine-${name}`);
  expect(at("_odd") - at("__proto__"), "elements in __proto__'s card and in _odd's").toEqual(
    herdr.els.length - at("_odd"),
  );
});

it("the open Ask Shep field's id stays unique beside a routine named field-<the routine>", async () => {
  const [cleanup] = ROUTINES_VIEW.routines;
  setup({ exec: routinesExec({ ...ROUTINES_VIEW, routines: [cleanup, ROUTINE("field-cleanup")] }) });
  const r = copy("routines");
  for (let i = 0; i < 3; i++) await tick();
  herdr.els.length = 0;
  r.render(cx);
  herdr.els.find((e) => e.id === "routine-ask-cleanup").on.on_click(null, cx);
  herdr.els.length = 0;
  r.render(cx);
  const ids = herdr.els.map((e) => e.id).filter(Boolean);
  expect(
    ids.filter((id, i) => ids.indexOf(id) !== i),
    "ids drawn twice",
  ).toEqual([]);
});
