// The bercail-desk mod's sync(), keys and config against tests/herdr-stub.ts.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import Desk, {
  readConfig,
  sidebarOrder,
  stepSpace,
  stepSubspace,
  stepAgent,
  backendOf,
  machineOf,
  qualify,
  strip,
  // @ts-expect-error Herdr loads this mod as plain JavaScript.
} from "../bercail/mods/bercail-desk/main.js";
import * as stub from "./herdr-stub.ts";
import { type HerdrState, byId, findNode as find, run, setHerdr, text } from "./herdr-stub.ts";

const root = join(import.meta.dirname, "..");
const shipped = JSON.parse(readFileSync(join(root, "bercail/layouts/bercail.json"), "utf8"));
const fixtures = join(root, "tests/fixtures/focus-follows-mouse");
const configs = readdirSync(fixtures)
  .sort()
  .map((file) => [file, readFileSync(join(fixtures, file), "utf8")] as const);

beforeEach(() => {
  expect.hasAssertions();
});
afterEach(() => {
  vi.restoreAllMocks();
});

const D = (address: string, space: string, state = "live") => ({
  address,
  state,
  labels: { "bercail.role": "agent", "bercail.space": space },
});
let herdr: HerdrState;
let d: any;
// Herdr's state for one case; this computer's home has no bercail.
const state = (s: Partial<HerdrState>) => setHerdr({ home: "/nonexistent", ...s });
const stack = () => find(herdr.layout, "agent-stack");
const ids = () => stack().children.map((c: { id: string }) => c.id);
const calls = (name: string) => herdr.calls.filter(([n]) => n === name);

function setup({ terminals, legacy = false }: { terminals: any[]; legacy?: boolean }) {
  const tree = structuredClone(shipped);
  // Layouts from before per-desk blocks: one shared block, repointed per space.
  if (legacy) find(tree, "agent-stack").children.unshift({ id: "agent", type: "block", content: { terminal: "t1" } });
  herdr = state({
    layout: tree,
    focused: { space: "s1", pane: "p1" },
    spaces: ["s1", "s2", "s3"].map((id) => ({ id, tabs: [] as any[], folder: "/w" })),
    terminals,
  });
  const d = new Desk();
  Object.assign(d, { cfg: { autoReview: false }, hadDesk: new Set() });
  return d;
}
function show(d: any, space: string, renders = 3) {
  herdr.focused = { space, pane: "p1" };
  for (let i = 0; i < renders; i++) d.sync();
}
// A layout.select the app can't honor: the toast this test guards against.
function check(label: string) {
  const bad = calls("layout.select").filter(
    ([, a]) => !find(herdr.layout, a.stack)?.children?.some((c: { id: string }) => c.id === a.child),
  );
  expect(bad, `${label}: selected a missing child`).toEqual([]);
}
// The layout as Herdr saved it on 2026-11-02: the panel column gone, panel-body in its place.
function collapsePanel(tree: any, body: any) {
  const work = find(tree, "sheet") ?? find(tree, "work-body"),
    i = work.children.findIndex((c: { id: string }) => c.id === "panel");
  work.children[i] = { ...find(work.children[i], "panel-body"), ...body };
}
// Ctrl+Shift+F/G and the tab bar's Files/Changes buttons, in turn: one panel state.
async function panelSteps(d: any) {
  const panelState = () => {
    const panel = find(herdr.layout, "panel");
    return panel.hidden ? "hidden" : find(panel, "panel-body").active;
  };
  // What a click on Files/Changes runs (Herdr's tabs mod).
  const click = (id: string) => {
    const panel = find(herdr.layout, "panel"),
      body = find(herdr.layout, "panel-body");
    const on = panel && !panel.hidden && body?.active === id;
    if (on) run("layout.hide", { id: "panel" });
    else {
      run("layout.select", { stack: "panel-body", child: id });
      run("layout.show", { id: "panel" });
    }
  };
  const steps = [
    ["key", "files", "files"],
    ["key", "files", "hidden"],
    ["key", "changes", "changes"],
    ["key", "files", "files"],
    ["click", "files", "hidden"],
    ["click", "changes", "changes"],
    ["key", "changes", "hidden"],
    ["click", "files", "files"],
    ["key", "changes", "changes"],
    ["click", "changes", "hidden"],
    ["key", "changes", "changes"],
    ["click", "files", "files"],
  ];
  for (const [how, id, want] of steps) {
    if (how === "key") await d.command(id);
    else click(id);
    expect(panelState(), `${how} ${id}`).toBe(want);
  }
  expect(herdr.toasts ?? [], "toasts").toEqual([]);
  check("panel");
  expect(
    [...calls("layout.show"), ...calls("layout.hide")].filter(([, a]) => a.id !== "panel"),
    "keys show and hide the panel only",
  ).toEqual([]);
}

// Space grouping, as the sidebar nests it.
const main = (repo: string) => ({ repo, linked: false });
const linked = (repo: string) => ({ repo, linked: true });
const order = sidebarOrder([
  { id: "ll-wt1", machine: null, git: linked("/w/ll/.git") }, // before its main: still nested under it
  { id: "ll", machine: null, git: main("/w/ll/.git") },
  { id: "home", machine: null, git: null },
  { id: "b", machine: null, git: main("/w/b/.git") },
  { id: "far", machine: "box", git: main("/w/ll/.git") }, // same path on another machine: its own repo
  { id: "ll-wt2", machine: null, git: linked("/w/ll/.git") },
  { id: "b-wt", machine: null, git: linked("/w/b/.git") },
  { id: "orphan-wt", machine: null, git: linked("/w/o/.git") }, // no main checkout space: top level
  { id: "ll-2", machine: null, git: main("/w/ll/.git") }, // a second space on the main checkout
]);
// Six steps from a space, one way.
const steps = (fn: (order: any, at: string, dir: number) => string, from: string, dir: number) => {
  const seen: any[] = [];
  let at = from;
  for (let i = 0; i < 6; i++) seen.push((at = fn(order, at, dir)));
  return seen.join(" ");
};
const ags = [
  { address: "a-far", space: "far" },
  { address: "d-b", space: "b" },
  { address: "a-b", space: "b" },
  { address: "d-ll", space: "ll" },
  { address: "a-wt2", space: "ll-wt2" },
];
const agentWalk = (from: string, dir: number) => {
  const seen: any[] = [];
  let at = from;
  for (let i = 0; i < 6; i++) seen.push((at = stepAgent(order, ags, at, null, dir).address));
  return seen.join(" ");
};

it("each desk keeps its own block; switching spaces only selects it", async () => {
  expect(find(shipped, "agent"), "the shipped layout still has a shared agent block").toBeFalsy();

  // Spaces with live desks: each gets its own block once; switching back only selects.
  d = setup({ terminals: [D("t7", "s1"), D("t8", "s2")] });
  show(d, "s1");
  expect(stack().active, "s1 shows").toBe("desk-t7");
  expect(find(herdr.layout, "desk-t7")?.content?.terminal, "desk-t7's terminal").toBe("t7");
  expect(calls("layout.set"), "first visit: expected one layout.set, got").toHaveLength(1);
  show(d, "s2");
  expect(stack().active, "s2 shows").toBe("desk-t8");
  show(d, "s3"); // no desk
  expect(stack().active, "s3 shows").toBe("empty");
  herdr.calls = [];
  const before = JSON.stringify(stack().children);
  show(d, "s1");
  expect(stack().active, "back on s1 shows").toBe("desk-t7");
  show(d, "s2");
  expect(stack().active, "back on s2 shows").toBe("desk-t8");
  expect(calls("layout.set"), "switching to a space whose desk has a block must not set the layout").toHaveLength(0);
  expect(JSON.stringify(stack().children), "a desk block was repointed or replaced").toBe(before);
  check("switching");
});

it.skipIf(process.platform === "win32")(
  "readConfig reads [layout] focus_follows_mouse and auto_review as bercail's TOML reader does",
  () => {
    // Each fixture as written (LF) and with CRLF line ends: lib/toml.sh reads both alike.
    const path = join(process.env.HOME!, "config.toml");
    for (const eol of ["\n", "\r\n"]) {
      for (const [name, fixture] of configs) {
        writeFileSync(path, fixture.replaceAll("\n", eol));
        const [follow, auto] = execFileSync(
          "bash",
          [
            "-c",
            'source lib/toml.sh; printf "%s %s" "$(toml_get "$1" layout focus_follows_mouse 2>/dev/null)" "$(toml_value "$1" layout auto_review true)"',
            "_",
            path,
          ],
          { cwd: root, encoding: "utf8" },
        ).split(" ");
        const cfg = readConfig(fixture.replaceAll("\n", eol));
        expect([cfg.follow, cfg.autoReview], `${name} ${JSON.stringify(eol)}`).toEqual([
          follow === "true",
          auto === "true",
        ]);
      }
    }
  },
);

it("focus follows the mouse into the desk's block: on entering it, or on a move there while a pane has the keyboard", async () => {
  let active = true;
  vi.stubGlobal("window", { is_window_active: () => active });
  const on = "[layout]\nfocus_follows_mouse = true\n";

  const desk = D("t7", "s1");
  d = setup({ terminals: [desk] });
  show(d, "s1");
  d.cfg = readConfig(on);
  // The header block's bounds, as Herdr reports them with every pointer move in the window.
  const head = { x: 280, y: 50, width: 340, height: 32 };
  const move = (x: any, y: any, extra = {}) => {
    herdr.calls = [];
    d.followDesk({ position: { x, y }, bounds: head, ...extra }, desk);
    return (
      calls("pane.focus")
        .map(([, a]) => a.terminal)
        .join(" ") || "none"
    );
  };
  herdr.focused = { space: "s1", pane: "p1", terminal: "t1" };
  expect(move(400, 400), "entering the desk's block").toEqual("t7");
  herdr.focused = { space: "s1", pane: null, terminal: "t7" };
  expect(move(410, 410), "a move within it, the desk focused").toEqual("none");
  herdr.focused = { space: "s1", pane: "p1", terminal: "t1" };
  expect(move(420, 420), "a move within it while a pane has the keyboard").toEqual("t7");
  expect(move(420, 420), "a still pointer").toEqual("none");
  // A mod that takes the keyboard leaves Herdr reporting the desk focused: entering takes it back.
  expect(move(900, 420), "out of the column").toEqual("none");
  herdr.focused = { space: "s1", pane: null, terminal: "t7" };
  expect(move(430, 430), "entering while Herdr reports the desk focused").toEqual("t7");
  herdr.focused = { space: "s1", pane: "p1", terminal: "t1" };
  expect(move(400, 60), "the header itself").toEqual("none");
  expect(move(900, 400), "beside the column").toEqual("none");
  expect(move(400, 450, { pressed_button: "left" }), "a drag").toEqual("none");
  active = false;
  expect(move(400, 500), "another app active").toEqual("none");
  active = true;
  expect(move(900, 410), "out").toEqual("none");
  d.cfg = readConfig("");
  expect(move(400, 410), "switched off").toEqual("none");
  d.cfg = readConfig(on);
  stack().active = "empty";
  expect(move(900, 420), "out again").toEqual("none");
  expect(move(400, 420), "the stack not showing the desk").toEqual("none");
});

const sibling = (address: string, role: string, status: string, parent = "t7", space = "s1") => ({
  ...D(address, space),
  parent,
  status,
  labels: { "bercail.role": `bstack-${role}`, "bercail.space": space },
});
function setupHeader(terminals: any[]) {
  d = setup({ terminals });
  d.init({}, { spawn: vi.fn(), timer: { every: vi.fn() } });
}
const header = () => d.render({ timer: { after: () => 1 } });
const clickAgent = (address: string) => {
  const button = byId(header(), `agent-${address}`);
  expect(button, `button for ${address}`).toBeDefined();
  button.on.on_click({}, { notify: vi.fn() });
};

it("job view waits for a visible visit, drops stale reads and gives back the same Shell", async () => {
  const lead = { ...D("t7", "s1"), parent: "t1", cwd: "/work", status: "working" };
  Object.assign(lead.labels, { "bercail.issue": "app-1" });
  const shell = { address: "t1", state: "live", pid: 42, foreground: { pid: 42 } };
  setupHeader([lead, shell]);
  Object.assign(herdr.spaces[0], { folder: "/work", machine: null, tabs: [{ id: "tab1", name: "Shell" }] });
  herdr.panes = [{ tab: "tab1", pane: "p1", terminal: "t1", cwd: "/work", program: { key: "shell" } }];
  herdr.focused = { space: "s1", tab: "tab1", pane: null, terminal: "t7" };
  herdr.window = { visible: true, active: true };
  find(herdr.layout, "work").hidden = false;
  find(herdr.layout, "home").hidden = true;
  const reads: ((title: string) => void)[] = [];
  const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });
  const timeouts: number[] = [];
  let launches = 0;
  let snapshot: Record<string, unknown> = {};
  herdr.exec = async (cmd, args, opts) => {
    timeouts.push(opts?.timeout ?? Infinity);
    if (cmd === "git" && args[0] === "rev-parse") return ok("/work\n/repo/.git\n");
    if (cmd !== "hc" || args[0] !== "exec") throw new Error(`Unexpected command: ${cmd}`);
    if (++launches === 1) herdr.window.visible = false; // hide during the first bare launch
    if (!args.includes("/usr/bin/env")) return { code: 1, stdout: "", stderr: '{"error":{"kind":"spawn_failed"}}' };
    if (args.slice(-4).join(" ") !== "bercail desk job t7") throw new Error(args.join(" "));
    const title = await new Promise<string>((resolve) => reads.push(resolve));
    if (!title) return { code: 1, stdout: "", stderr: '{"error":"raw failure"}' };
    const binding = { desk: "t7", space: "s1", repo: "/repo", worktree: "/work", issue: "app-1" };
    const source = "stateDiagram-v2\n  A --> B: start";
    const chart = { source, width: 12, art: [{ text: "╭─ A ─╮", role: "border" }], transitions: ["A --> B: start"] };
    const request = "x".repeat(270) + "\n```mermaid\n" + source + "\n```";
    const reportBlocks = [
      "Before\n",
      chart,
      "\nBetween\n",
      { ...chart, width: 100 },
      "\n",
      { source: "gantt\n  dateFormat YYYY" },
      "\nAfter",
    ];
    const report = reportBlocks.map((b) => (typeof b === "string" ? b : "```mermaid\n" + b.source + "\n```")).join("");
    return ok(JSON.stringify({ ...binding, title, state: lead.status, request, report, reportBlocks, ...snapshot }));
  };
  const focus = vi.fn();
  const cx = {
    timer: { after: () => 1 },
    focus_handle: () => ({ focus, is_focused: () => focus.mock.calls.length > 0 }),
    spawn: (f: any) => f(cx),
    notify: vi.fn(),
    stop_propagation: vi.fn(),
  };
  herdr.props = { role: "job" };
  const view = new Desk();
  view.init({}, cx);
  const active = () => find(herdr.layout, "job-stack")?.active;
  const frame = async () => {
    d.render(cx);
    if (active() === "job") view.render(cx);
    await new Promise((r) => setImmediate(r));
    if (active() === "job") return byId(view.render(cx), "job-view");
  };

  herdr.panes.push({ ...herdr.panes[0], pane: "p2", terminal: "t2" });
  await frame();
  expect(active()).toBe("main");
  herdr.panes.pop();
  shell.foreground.pid++;
  await d.command("job");
  await frame();
  expect(active()).toBe("main");
  shell.foreground.pid--;
  await frame();
  expect(reads).toHaveLength(0);
  herdr.focused.tab = "review";
  await frame();
  herdr.focused.tab = "tab1";
  await frame();
  expect(active()).toBe("job");
  expect(launches).toBe(1); // no hidden retry
  await frame();
  herdr.window.visible = true;
  await frame();
  expect(Math.max(...timeouts)).toBeLessThanOrEqual(5000);
  herdr.window.visible = false;
  await frame();
  herdr.window.visible = true;
  await frame();
  expect(reads).toHaveLength(1);
  reads[0]("Stale title");
  expect(text(await frame()).join(" ")).not.toContain("Stale title");
  await frame();
  expect(reads).toHaveLength(2);
  reads[1]("Speed up startup");
  const root = await frame();
  expect(text(root).join(" ")).toContain("Speed up startup");
  expect(text(root).join(" ")).not.toContain("```"); // even from an older program
  expect(focus).not.toHaveBeenCalled();
  root.on.on_click({}, cx);
  expect(focus).toHaveBeenCalled();
  root.on.on_key_down({ key: "d", keystroke: "d" }, cx);
  const details = await frame();
  expect(text(details).join(" ")).toContain("app-1");
  const block = text(details).join("\n").split("Before\n")[1].split("\nAfter")[0];
  expect(block).toBe("╭─ A ─╮\nA --> B: start\nBetween\nstateDiagram-v2\n  A --> B: start\ngantt\n  dateFormat YYYY");
  const mono = stub.all(details).filter((e) => e.styles.font_family);
  expect(mono.map((row) => text(row).join(""))).toContain("  A --> B: start");
  root.on.on_key_down({ key: "q", keystroke: "q" }, cx);
  await frame();
  expect(active()).toBe("main");
  expect(calls("pane.focus")).toEqual([["pane.focus", { pane: "p1" }]]);
  expect(reads).toHaveLength(2);
  await d.command("job");
  await frame();
  expect(reads).toHaveLength(3);
  reads[2]("");
  const error = text(await frame()).join(" ");
  expect(error).toMatch(/unavailable|could not|couldn’t|cannot/i);
  expect(error).not.toMatch(/raw failure|Speed up startup/);
  const press = async (keystroke: string) => (await frame()).on.on_key_down({ keystroke }, cx);
  d.cfg.review = "hunk diff";
  await press("r");
  expect(calls("tab.new")[0]?.[1]).toMatchObject({ space: "s1", folder: "/work", argv: ["hunk", "diff"] });
  const body = "## Summary\n\nRead on demand.\n\n## Why\n\nLess waiting.\n\n## Tests\n\nThe proof";
  const overview = {
    tree: "a",
    description: { title: "Faster", body },
    reportCurrent: true,
    choices: [{ choice: "Cache reads", cost: "More memory" }],
  };
  const staged = {
    files: 3,
    lines: 9,
    leftOut: 1,
    highStakes: ["risk.ts"],
    review: "required",
    split: {
      code: { files: 1, lines: 2 },
      tests: { files: 1, lines: 4 },
      docs: { files: 1, lines: 3 },
      generated: { files: 1, lines: 12 },
      other: { files: 0, lines: 0 },
    },
    readFirst: [{ path: "cache.ts", lines: 2 }],
  };
  snapshot = { overview, staged };
  lead.status = "done";
  await frame();
  const finish = async () => {
    reads.at(-1)!("The request");
    await frame();
    return text(await frame()).join(" ");
  };
  await press("q"); // the first ready read is still loading
  await finish();
  await revisit();
  await finish();
  expect(active()).toBe("main");
  await d.command("job");
  await frame();
  const ready = await finish();
  for (const s of ["Faster", "Read on demand.", "Less waiting.", "╭─ A ─╮", "risk.ts", "LGTM", "9 lines"])
    expect(ready).toContain(s);
  expect(ready).toMatch(/Cache reads.*More memory/);
  expect(ready).toMatch(/Code 2 lines.*Tests 4.*Docs 3.*Generated 12/);
  expect(ready).toMatch(/cache\.ts.*2 lines/);
  expect(ready).not.toMatch(/proof|Asked/);
  await press("d");
  expect(text(await frame()).join(" ")).toMatch(/proof.*Asked.*Before/);
  overview.reportCurrent = false;
  await press("u");
  await frame();
  const old = await finish();
  expect(old).toMatch(/unverified/i);
  const report = old.slice(old.indexOf("Before")); // Details, after the request's own chart
  expect(report).toMatch(/Before.*stateDiagram-v2.*A --> B: start.*Between.*gantt.*After/);
  expect(report).not.toContain("╭─ A ─╮");
  await press("d");
  expect(text(await frame()).join(" ")).not.toMatch(/Before|stateDiagram-v2|╭─ A ─╮|Cache reads/);
  snapshot = {
    overview: { ...overview, description: null },
    staged,
    report: "Old summary\nDesk-Choice: Cache reads | Cost: More memory",
    reportBlocks: undefined,
  };
  await press("u");
  await frame();
  const fallback = await finish();
  expect(fallback).toContain("Old summary");
  expect(fallback).not.toContain("Cache reads");
  snapshot = { overview, staged };
  await press("q");
  async function revisit() {
    herdr.focused.tab = "review";
    await frame();
    herdr.focused.tab = "tab1";
    await frame();
  }
  await revisit();
  await finish();
  expect(active()).toBe("main");
  overview.tree = "b";
  await revisit();
  herdr.focused.pane = "p1"; // starts typing during the read
  await finish();
  expect(active()).toBe("main");
  herdr.focused.pane = null;
  await revisit();
  expect(await finish()).toContain("Faster");
  expect(calls("tab.new")).toHaveLength(1);
  d.cfg.autoReview = false;
  await revisit();
  expect(await finish()).not.toContain("Faster");
});

it("the strip shows this lead and its live bstack children, keeping done, blocked and idle distinct", () => {
  setupHeader([
    { ...D("t7", "s1"), status: "working" },
    sibling("t8", "builder-gpt", "done"),
    sibling("t9", "judge-sol", "error"),
    sibling("ta", "autopilot", "idle"),
    sibling("tb", "judge-fable", "blocked"),
    { ...sibling("tc", "builder", "working"), state: "finished" },
    sibling("td", "builder", "working", "other-lead"),
    sibling("te", "judge", "working", "t7", "s2"),
    sibling("box/t8", "builder", "working", "box/t7"),
    { address: "shell", state: "live", parent: "t7" },
    { ...D("tool", "s1"), parent: "t7", labels: { "bercail.role": "notify", "bercail.space": "s1" } },
  ]);
  const strip = byId(header(), "desk-head");
  expect(text(strip)).toEqual([
    "lead",
    "working",
    "builder",
    "done",
    "judge",
    "blocked",
    "autopilot",
    "idle",
    "judge",
    "blocked",
  ]);
  expect(strip.styles).toHaveProperty("overflow_x_scrollbar");
  expect(byId(strip, "agent-t7").styles.border_color).toEqual(["accent"]);
  expect(byId(strip, "agent-t7").styles).toHaveProperty("underline");
  expect(byId(strip, "agent-t8").styles).not.toHaveProperty("underline");
  expect(byId(strip, "agent-t8").styles.border_color).not.toEqual(["accent"]);
});

it("a lone lead and an explore session keep the program, title and status header", () => {
  const lead = { ...D("t7", "s1"), program: { name: "Pi" }, title: "My task", status: "working" };
  setupHeader([lead]);
  expect(text(header())).toEqual(["Pi", "My task", "working"]);
  const builder = sibling("t8", "builder", "working");
  herdr.terminals.push({ ...builder, status: null });
  expect(text(header())).toEqual(["lead", "working", "builder"]);
  herdr.terminals[1] = builder;
  expect(text(header())).toEqual(["lead", "working", "builder", "working"]);
  lead.labels["bercail.role"] = "explore";
  expect(text(header())).toEqual(["Pi", "My task", "working"]);
});

it("clicks focus the chosen block in place; a visit or Ctrl+Shift+A shows the lead even in the same space", async () => {
  setupHeader([D("t7", "s1"), sibling("t8", "builder", "working"), sibling("t9", "judge", "done")]);
  for (const command of ["visit:s1:t7", "agent"]) {
    clickAgent("t8");
    expect(byId(header(), "agent-t8").styles.border_color).toEqual(["accent"]);
    expect(stack().active).toBe("desk-t8");
    clickAgent("t9");
    expect(stack().active).toBe("desk-t9");
    await d.command(command);
    expect(stack().active).toBe("desk-t7");
  }
  clickAgent("t8");
  clickAgent("t7");
  expect(stack().active).toBe("desk-t7");
  expect(herdr.calls.filter(([name]) => !name.startsWith("layout.")).map(([name, a]) => [name, a.terminal])).toEqual(
    ["t8", "t9", "t7", "t8", "t9", "t7", "t8", "t7"].map((id) => ["pane.focus", id]),
  );
  expect(herdr.execs).toEqual([]);
  expect(herdr.toasts ?? []).toEqual([]);
});

// Herdr can only focus the terminal in the visible block.
function focusVisibleBlock() {
  const apply = run;
  vi.spyOn(stub, "run").mockImplementation((name, args) => {
    apply(name, args);
    if (name === "space.select") herdr.focused = { space: args.id, terminal: "shell", pane: "p1" };
    if (name === "pane.focus" && find(stack(), stack().active)?.content?.terminal === args.terminal)
      herdr.focused = { space: "s1", terminal: args.terminal, pane: null };
  });
}

it.each(["agent", "visit:s1:t7"])("%s focuses the lead despite a lost helper mount", async (command) => {
  setupHeader([D("t7", "s1"), sibling("t8", "builder", "working")]);
  focusVisibleBlock();
  clickAgent("t8");
  herdr.focused = { space: "s1", terminal: "shell", pane: "p1" };
  herdr.terminals.push(sibling("t9", "judge", "working"));
  herdr.lose = 1;
  await d.command(command);
  expect([stack().active, herdr.focused.terminal]).toEqual(["desk-t7", "t7"]);
  expect(herdr.lose).toBe(1);
  header();
  expect(herdr.lose).toBe(0);
  expect(ids()).not.toContain("desk-t9");
  expect([stack().active, herdr.focused.terminal]).toEqual(["desk-t7", "t7"]);
});

it("a click before a helper mounts leaves the lead shown and the keys on the shell until a fresh click", () => {
  let now = 1_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const timers: any[] = [];
  const cx = { timer: { after: (ms: number, fn: any) => timers.push({ ms, fn }) }, notify: () => d.render(cx) };
  const builder = sibling("t8", "builder", "working");
  setupHeader([D("t7", "s1"), builder]);
  focusVisibleBlock();
  d.sync();
  clickAgent("t8");
  builder.state = "finished";
  herdr.focused = { space: "s1", terminal: "shell", pane: "p1" };
  herdr.terminals.push(sibling("t9", "judge", "working"));
  herdr.lose = 1;
  d.render(cx);
  const strip = d.render(cx);
  herdr.calls = [];
  byId(strip, "agent-t9").on.on_click({}, cx);
  expect(herdr.calls).toEqual([]);
  expect(herdr.notes.at(-1)?.body).toMatch(/try again/i);
  expect(stack().active).toBe("desk-t7");
  expect(ids()).not.toContain("desk-t9");
  now += timers[0].ms;
  timers.shift().fn(cx);
  expect(ids()).toContain("desk-t9");
  expect(stack().active).toBe("desk-t7");
  expect(byId(header(), "agent-t7").styles).toHaveProperty("underline");
  expect(calls("pane.focus")).toEqual([]);
  expect(herdr.focused.terminal).toBe("shell");
  clickAgent("t9");
  expect(stack().active).toBe("desk-t9");
  expect(herdr.focused.terminal).toBe("t9");
  expect(calls("layout.set")).toHaveLength(1);
});

it("pointer and directional focus use the displayed sibling, falling back to the lead when it exits", async () => {
  vi.stubGlobal("window", { is_window_active: () => true });
  const builder = sibling("t8", "builder", "working");
  setupHeader([D("t7", "s1"), builder]);
  d.cfg.follow = true;
  herdr.panes = [{ tab: "tab1", pane: "p1", terminal: "shell" }];
  clickAgent("t8");
  herdr.calls = [];
  byId(header(), "desk-head").on.on_window_mouse_move({
    position: { x: 120, y: 80 },
    bounds: { x: 0, y: 0, width: 320, height: 32 },
  });
  await d.command("go-left");
  herdr.focused = { space: "s1", tab: "tab1", pane: null, terminal: "t8" };
  await d.command("go-up");
  await d.command("go-right");
  expect(herdr.calls).toEqual([
    ["pane.focus", { terminal: "t8" }],
    ["pane.go", { direction: "left" }],
    ["pane.focus", { terminal: "t8" }],
    ["pane.focus", { pane: "p1" }],
  ]);
  herdr.calls = [];
  builder.state = "finished";
  expect(text(header())).toEqual(["agent"]);
  expect(stack().active).toBe("desk-t7");
  expect(ids()).not.toContain("desk-t8");
  expect(calls("pane.focus"), "never redirect keystrokes to the lead on exit").toEqual([]);
});

it("a new desk block is set already shown", async () => {
  // A layout.set carries the shown child, so the file never says empty beside a live desk.
  d = setup({ terminals: [D("t7", "s1")] });
  show(d, "s3");
  herdr.calls = [];
  show(d, "s1", 1);
  const [[, set]] = calls("layout.set");
  expect(find(set.layout, "agent-stack").active, "layout.set sent with a stale active child").toBe("desk-t7");
  check("first show");
});

it("an older layout's shared agent block is replaced by per-desk blocks", async () => {
  // An older layout's shared block goes; the desk gets its own.
  d = setup({ terminals: [D("t7", "s1")], legacy: true });
  show(d, "s1");
  expect(ids(), "the shared agent block was kept").not.toContain("agent");
  expect(stack().active, "legacy layout shows").toBe("desk-t7");
  check("legacy");
});

it("a block the app keeps dropping is not re-set every render", async () => {
  // The app drops a live desk's block: not re-added every render, the placeholder shows.
  d = setup({ terminals: [D("t7", "s1")] });
  show(d, "s1");
  stack().children = stack().children.filter((c: any) => c.id !== "desk-t7");
  herdr.calls = [];
  show(d, "s1");
  expect(calls("layout.set"), "re-set the layout in a loop for the same desk").toHaveLength(0);
  expect(stack().active, "placeholder not shown for a dropped block").toBe("empty");
  check("dropped");
});

it("a desk block whose layout.set did not land is sent again by the header's own wake-up", async () => {
  // One render, its add lost, and nothing else happens: the timer it armed brings it back.
  let now = 1_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const timers: any[] = [];
  const cx = { timer: { after: (ms: any, fn: any) => timers.push({ ms, fn }) }, notify: () => d.render(cx) };
  d = setup({ terminals: [D("t7", "s1")] });
  herdr.lose = 1;
  d.render(cx);
  expect(calls("layout.set"), "layout.sets on the first render").toHaveLength(1);
  expect(stack().active, "shown while the add is lost").toEqual("empty");
  expect(timers, "wake-ups armed").toHaveLength(1);
  now += timers[0].ms;
  timers.shift().fn(cx);
  expect(calls("layout.set"), "layout.sets after the wake-up").toHaveLength(2);
  expect(stack().active, "shown after the wake-up").toEqual("desk-t7");
  // The render that sent it again checks once more, then stops.
  now += timers[0].ms;
  timers.shift().fn(cx);
  expect(calls("layout.set"), "layout.sets once it landed").toHaveLength(2);
  expect(timers, "wake-ups armed once it landed").toHaveLength(0);
  check("lost add");
});

it.each([0, 1])("a first visit focuses the lead only if the mount lands (lost writes: %i)", async (lose) => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(0);
  d = setup({ terminals: [D("t7", "s1")] });
  focusVisibleBlock();
  herdr.focused = { space: "s2", terminal: "other", pane: "p2" };
  herdr.lose = lose;
  // Commands run in order, but layout() reads the same snapshot until the next render.
  const snapshot = stub.layout();
  const frozen = vi.spyOn(stub, "layout").mockImplementation(() => structuredClone(snapshot));
  await d.command("visit:s1:t7");
  frozen.mockRestore();
  expect(herdr.lose).toBe(0);
  const keyboard = lose ? "shell" : "t7";
  expect([stack().active, herdr.focused.terminal]).toEqual([lose ? "empty" : "desk-t7", keyboard]);
  expect(herdr.notes).toEqual([]);
  herdr.calls = [];
  clock.mockReturnValue(5000);
  header();
  expect([stack().active, herdr.focused.terminal]).toEqual(["desk-t7", keyboard]);
  expect(calls("pane.focus")).toEqual([]);
});

it("a column change the app keeps losing is sent once per pause, then lands", async () => {
  // A gone block and a new desk, every layout.set lost: renders don't each rewrite the layout.
  let now = 1_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  d = setup({ terminals: [D("t7", "s1")] });
  stack().children.push({ id: "desk-t40p", type: "block", content: { terminal: "t40p" } });
  herdr.lose = 100;
  show(d, "s1", 20);
  expect(calls("layout.set"), "layout.sets in 20 renders at one time").toHaveLength(1);
  now += 5000;
  show(d, "s1", 20);
  expect(calls("layout.set"), "layout.sets after the pause").toHaveLength(2);
  herdr.lose = 0;
  now += 5000;
  show(d, "s1", 20);
  expect(calls("layout.set"), "layout.sets once they land").toHaveLength(3);
  expect(ids().join(" "), "blocks once they land").toEqual("empty desk-t7");
  expect(stack().active, "shown").toEqual("desk-t7");
  check("kept losing");
});

it("blocks of desks gone from the core are pruned, but not before the core lists terminals", async () => {
  const gone = (t: any) => ({ id: `desk-${t}`, type: "block", content: { terminal: t }, padding: [6, 6] });
  d = setup({ terminals: [] });
  stack().children.push(gone("t40p"), gone("t3yz"));
  show(d, "s1");
  expect(ids().join(" "), "blocks while the core has listed nothing").toEqual("empty desk-t40p desk-t3yz");
  herdr.terminals = [D("t7", "s1")];
  show(d, "s1");
  expect(ids().join(" "), "blocks once the core lists terminals").toEqual("empty desk-t7");
  expect(stack().active, "shown").toEqual("desk-t7");
  check("gone");
});

it("Start the agent in a space whose desk is running starts no second desk", async () => {
  const ran: any[] = [];
  d = setup({ terminals: [{ address: "t-sh", state: "live", labels: {} }, D("t7", "s1")] });
  Object.assign(herdr, {
    spaces: [{ id: "s1", tabs: [{ id: "tab1", named: true }], folder: "/w" }],
    panes: [{ pane: "p1", tab: "tab1", terminal: "t-sh", cwd: "/w" }],
    exec: (cmd: any, args: any) => {
      ran.push([cmd, ...args]);
      return { code: 0, stdout: "{}", stderr: "" };
    },
    notes: [],
  });
  d.starting = {};
  await d.start(herdr.spaces[0]);
  expect(
    ran.some(([c, op]) => c === "hc" && op === "run"),
    "started a second desk",
  ).toBeFalsy();
  expect(herdr.notes[0]?.body, "the person is told which desk runs").toContain("t7");
});

it("a finished desk's block goes and its space shows the placeholder", async () => {
  // A finished desk's block is removed; a desk-less space selects only the placeholder.
  d = setup({ terminals: [D("t7", "s1"), D("t8", "s2")] });
  show(d, "s1");
  show(d, "s2");
  herdr.terminals = [D("t7", "s1", "finished"), D("t8", "s2")];
  show(d, "s1");
  expect(ids(), "a finished desk's block was kept").not.toContain("desk-t7");
  expect(stack().active, "after t7 ended").toBe("empty");
  expect(ids(), "after t7 ended").toContain("desk-t8");
  check("finished");
});

it("spaces are ordered and nested like the sidebar", async () => {
  expect(order.map((r: any) => (r.parent ? `${r.parent}>${r.id}` : r.id)).join(" "), "sidebar order").toEqual(
    "ll ll>ll-wt1 ll>ll-wt2 home b b>b-wt orphan-wt ll-2 far",
  );
});

it("worktree spaces nest under the space made in their checkout, not an earlier one whose shell is there now", async () => {
  const git = (linked: any) => ({ repo: "/p/app/.git", top: linked ? "/p/docs" : "/p/app", linked });
  const order = sidebarOrder([
    { id: "home", machine: null, folder: "/home/me", git: git(false) },
    { id: "sub", machine: null, folder: "/p/app/apps/web", git: git(false) },
    { id: "docs", machine: null, folder: "/p/docs", git: git(true) },
    { id: "app", machine: null, folder: "/p/app", git: git(false) },
  ]);
  expect(order.map((r: any) => (r.parent ? `${r.parent}>${r.id}` : r.id)).join(" "), "made at the top first").toEqual(
    "home sub app app>docs",
  );
  expect(
    sidebarOrder(order.filter((r: any) => r.id !== "app"))
      .map((r: any) => (r.parent ? `${r.parent}>${r.id}` : r.id))
      .join(" "),
    "else made below it",
  ).toEqual("home sub sub>docs");
});

it("space next/prev walk top-level spaces only, wrapping", async () => {
  expect(steps(stepSpace, "ll", 1), "space next").toEqual("home b orphan-wt ll-2 far ll");
  expect(steps(stepSpace, "ll", -1), "space prev").toEqual("far ll-2 orphan-wt b home ll");
  expect(stepSpace(order, "ll-wt2", 1), "space next from a worktree goes past its repo").toEqual("home");
  expect(stepSpace(order, "b-wt", -1), "space prev from a worktree").toEqual("home");
  expect(stepSpace(order, "gone", 1), "space next from an unknown space").toEqual("ll");
});

it("subspace next/prev walk the current repo's checkouts, wrapping", async () => {
  expect(steps(stepSubspace, "ll", 1), "subspace next").toEqual("ll-wt1 ll-wt2 ll-2 ll ll-wt1 ll-wt2");
  expect(steps(stepSubspace, "ll-wt1", -1), "subspace prev").toEqual("ll ll-2 ll-wt2 ll-wt1 ll ll-2");
  expect(stepSubspace(order, "b-wt", 1), "subspace wraps within its repo").toEqual("b");
  expect(String(stepSubspace(order, "home", 1)), "no subspace outside a repo").toEqual("null");
  expect(String(stepSubspace(order, "orphan-wt", 1)), "a lone worktree has no subspace").toEqual("null");
  expect(String(stepSubspace(order, "far", 1)), "another machine's checkout is another repo").toEqual("null");
});

it("agent next/prev walk agents in sidebar space order, wrapping", async () => {
  expect(agentWalk("d-ll", 1), "agent next").toEqual("a-wt2 d-b a-b a-far d-ll a-wt2");
  expect(agentWalk("d-ll", -1), "agent prev").toEqual("a-far a-b d-b a-wt2 d-ll a-far");
  expect(stepAgent(order, ags, "t-shell", "b", 1).address, "agent next from a shell: its space's first").toEqual("d-b");
  expect(stepAgent(order, ags, "t-shell", "b", -1).address, "agent prev from a shell: its space's last").toEqual("a-b");
  expect(stepAgent(order, ags, "t-shell", "home", 1).address, "agent next from a space without agents").toEqual("d-b");
  expect(stepAgent(order, ags, "t-shell", "home", -1).address, "agent prev from a space without agents").toEqual(
    "a-wt2",
  );
});

it("the space, subspace and agent commands select and focus as the keys expect", async () => {
  // The commands: git decides the grouping; a desk is focused in its space's agent block.
  {
    const repoOf: Record<string, string[]> = {
      "/w/ll": ["/w/ll", "/w/ll/.git"],
      "/w/ll.wt": ["/w/ll.wt", "/w/ll/.git"],
      "/w/b": ["/w/b", "/w/b/.git"],
    };
    let gitCalls = 0;
    herdr = state({
      layout: structuredClone(shipped),
      calls: [],
      focused: { space: "s-ll", pane: "p1", terminal: "t-shell" },
      spaces: [
        { id: "s-ll", tabs: [{ id: "tab1" }], folder: "/w/ll" },
        { id: "s-b", tabs: [], folder: "/w/b" },
        { id: "s-wt", tabs: [], folder: "/w/ll.wt" },
      ],
      panes: [{ pane: "p1", tab: "tab1", terminal: "t-shell", cwd: "/w/ll" }],
      terminals: [{ address: "t-desk-b", state: "live", labels: { "bercail.role": "agent", "bercail.space": "s-b" } }],
      agents: [{ address: "t-agent-wt", space: "s-wt" }],
      exec: (cmd, _args, { cwd }) => {
        if (cmd !== "git") return { code: 1, stdout: "", stderr: "" };
        gitCalls++;
        const r = repoOf[cwd];
        return r
          ? { code: 0, stdout: `${r.join("\n")}\n`, stderr: "" }
          : { code: 128, stdout: "", stderr: "not a git repository" };
      },
    });
    const d = new Desk();
    Object.assign(d, {
      cfg: { autoReview: false },
      prev: {},
      pendingReview: {},
      lastAuto: {},
      starting: {},
      git: {},
      hadDesk: new Set(),
    });
    const ran = async (cmd: any) => {
      herdr.calls = [];
      await d.command(cmd);
      // Selecting a space shows it: what space.select would do in the app.
      for (const [n, a] of herdr.calls) if (n === "space.select") herdr.focused = { space: a.id };
      return JSON.stringify(herdr.calls.filter(([n]) => !n.startsWith("layout.")));
    };
    expect(await ran("space-next"), "space-next command (the worktree is nested)").toEqual(
      '[["space.select",{"id":"s-b"}]]',
    );
    herdr.focused = { space: "s-ll", pane: "p1", terminal: "t-shell" };
    expect(await ran("subspace-next"), "subspace-next command").toEqual('[["space.select",{"id":"s-wt"}]]');
    expect(await ran("subspace-next"), "subspace-next command wraps").toEqual('[["space.select",{"id":"s-ll"}]]');
    expect(gitCalls, `git asked ${gitCalls} times, want once per folder within 10s`).toBe(3);
    // From the shell in s-ll (no agents): the sidebar puts s-wt next, then s-b's desk.
    herdr.focused = { space: "s-ll", pane: "p1", terminal: "t-shell" };
    expect(await ran("agent-next"), "agent-next to a pane agent").toEqual(
      '[["agent.focus",{"terminal":"t-agent-wt"}]]',
    );
    herdr.focused = { space: "s-wt", pane: "p9", terminal: "t-agent-wt" };
    expect(await ran("agent-next"), "agent-next to a desk").toEqual(
      '[["space.select",{"id":"s-b"}],["pane.focus",{"terminal":"t-desk-b"}]]',
    );
    expect(find(herdr.layout, "agent-stack").active, "the agent column must show the desk it focuses").toBe(
      "desk-t-desk-b",
    );
  }
});

it("the sheet keeps the desk beside the active tab and the panel under one tab bar", () => {
  expect(find(shipped, "sidebar-top")?.content).toEqual({ mod: "sheet-side", props: { part: "top" } });
  expect(find(shipped, "sidebar-footer").content).toEqual({ mod: "sheet-side", props: { part: "foot" } });
  const work = find(shipped, "work");
  expect(find(work, "tabs").content.mod).toBe("sheet-tabs");
  expect(find(work, "work-body").children.map((c: any) => c.id)).toEqual([
    "sheet-left-margin",
    "sheet",
    "sheet-right-margin",
  ]);
  const sheet = find(work, "sheet");
  expect(sheet.children.map((c: any) => c.id)).toEqual(["desk", "job-stack", "panel"]);
  expect(find(sheet.children[0], "agent-stack").active).toBe("empty");
  expect(find(sheet.children[1], "job").content).toEqual({ mod: "bercail-desk", props: { role: "job" } });
  expect(find(sheet.children[1], "main").content).toMatchObject({
    tab: "active",
    pane: { lone: true, header: { program_background: true, content: { mod: "bercail-pane" } } },
  });
  expect(sheet.children[2].hidden).toBe(true);
});

it("the shipped layout has a panel stack holding panel-body", async () => {
  // The panel: Herdr's tab bar finds a "panel" node holding the "panel-body" stack.
  // A stack: Herdr has saved the layout without the one-child panel column it had.
  {
    const panel = find(shipped, "panel");
    expect(panel?.type, "the shipped layout's panel").toBe("stack");
    expect(
      panel.children.map((c: any) => c.id),
      "the panel stack holds panel-body",
    ).toEqual(["panel-body"]);
    expect(panel.active, "the panel stack shows panel-body").toBe("panel-body");
    expect(find(panel, "panel-body")?.type, "panel-body is a stack inside the panel").toBe("stack");
    expect(
      find(panel, "panel-body").children.map((c: any) => c.id),
      "panel-body must hold files, changes and the decision card",
    ).toEqual(["files", "changes", "desk-card"]);
    expect([panel.min, panel.max], "panel min/max").toEqual([280, 900]);
    expect(panel.size?.px, "panel width").toBeGreaterThanOrEqual(panel.min);
  }
});

it.each([
  ["files", "changes"],
  ["changes", "files"],
  ["files", "hidden"],
  ["hidden", "changes"],
])("a first mount keeps the panel restored by the tab bar (%s to %s)", (from, to) => {
  setupHeader([D("t7", "s2"), D("t8", "s3")]);
  const cx = { notify: vi.fn(), timer: { after: () => 1 } };
  const restore = (choice: string) => {
    if (choice === "hidden") return run("layout.hide", { id: "panel" });
    run("layout.select", { stack: "panel-body", child: choice });
    run("layout.show", { id: "panel" });
  };
  const panel = () => (find(herdr.layout, "panel").hidden ? "hidden" : find(herdr.layout, "panel-body").active);
  restore(from);
  d.render(cx);

  // Both mods read one snapshot. Herdr applies the tab bar's commands before the desk's.
  const switchTo = (space: string, choice: string) => {
    herdr.focused = { space, pane: "p1" };
    const snapshot = stub.layout();
    const frozen = vi.spyOn(stub, "layout").mockImplementation(() => structuredClone(snapshot));
    restore(choice);
    d.render(cx);
    frozen.mockRestore();
  };
  switchTo("s2", to);
  expect(panel()).toBe(to);
  expect(cx.notify).toHaveBeenCalledOnce();
  // Another switch before the redraw must not mount the desk we just left.
  switchTo("s3", from);
  expect(cx.notify).toHaveBeenCalledTimes(2);
  d.render(cx);
  expect([panel(), stack().active]).toEqual([from, "desk-t8"]);
  expect(ids()).not.toContain("desk-t7");
  switchTo("s2", to);
  d.render(cx);
  expect([panel(), stack().active]).toEqual([to, "desk-t7"]);
  switchTo("s3", from);
  expect([panel(), stack().active]).toEqual([from, "desk-t8"]);
  expect(cx.notify).toHaveBeenCalledTimes(3);
});

it("the panel keys and the tab bar's buttons open, switch and close one panel", async () => {
  {
    const d = setup({ terminals: [] });
    const before = JSON.stringify(herdr.layout);
    show(d, "s1");
    expect(calls("layout.set"), "an intact layout is left as it is").toEqual([]);
    expect(JSON.stringify(herdr.layout), "an intact layout is left as it is").toBe(before);
    await panelSteps(d);
  }
});

it("a saved layout that lost its panel gets it back, and Files/Changes work on it", async () => {
  for (const [parent, body, want] of [
    ["work-body", { size: { px: 24 }, active: "changes" }, { px: 280, hidden: undefined }],
    ["sheet", { size: { px: 420 }, hidden: true }, { px: 420, hidden: true }],
  ] as const) {
    const d = setup({ terminals: [] });
    // Older saved layouts put the panel directly in work-body.
    const sheet = find(herdr.layout, "sheet");
    if (parent === "work-body" && sheet) find(herdr.layout, parent).children = sheet.children;
    collapsePanel(herdr.layout, body);
    show(d, "s1");
    const panel = find(herdr.layout, "panel");
    expect(panel, "the panel stack after the repair").toMatchObject({
      type: "stack",
      active: "panel-body",
      size: { px: want.px },
      min: 280,
      max: 900,
    });
    const inner = find(panel, "panel-body");
    expect([inner.size, inner.hidden], "the panel, not panel-body, holds the width and visibility").toEqual([
      undefined,
      undefined,
    ]);
    expect(panel.hidden, "panel hidden").toBe(want.hidden);
    expect(calls("layout.set"), `the repair must be saved once, not ${calls("layout.set").length} times`).toHaveLength(
      1,
    );
    // The app reloads the saved file: nothing is left to repair.
    herdr.layout = JSON.parse(JSON.stringify(herdr.layout));
    show(d, "s1");
    expect(calls("layout.set"), "a repaired layout must not be repaired again").toHaveLength(1);
    await panelSteps(d);
  }
});

it("repairing the panel keeps the desk shown", async () => {
  // The repair lands on the same render as a new desk block, or before selecting a
  // desk already in the layout: either way the desk shows.
  {
    d = setup({ terminals: [D("t7", "s1"), D("t8", "s2")] });
    collapsePanel(herdr.layout, { size: { px: 24 } });
    show(d, "s1");
    const shown = () => `panel ${Boolean(find(herdr.layout, "panel"))}, shown ${stack().active}`;
    expect(shown(), "new desk").toBe("panel true, shown desk-t7");
    show(d, "s2");
    collapsePanel(herdr.layout, { size: { px: 24 } });
    show(d, "s1", 1); // on the render that repairs, not a later one
    expect(shown(), "known desk").toBe("panel true, shown desk-t7");
    check("desk");
  }
});

it("a shown space gets its desk once, under its Shell (no tab of its own); a quit desk stays quit; enabled is not a gate", async () => {
  // A space shown without a desk starts one, under its Shell, once. readConfig
  // does not return bstack, and enabled = false does not stop the start.
  {
    const ran: any[] = [];
    herdr = state({
      layout: structuredClone(shipped),
      calls: [],
      focused: { space: "s1", pane: "p1" },
      spaces: [
        { id: "s1", tabs: [{ id: "tab1", named: true }], folder: "/w" },
        { id: "s2", tabs: [{ id: "tab2" }], folder: "/w2" },
      ],
      panes: [{ pane: "p1", tab: "tab1", terminal: "t-sh", cwd: "/w/sub" }],
      terminals: [],
      exec: (cmd, args) => {
        ran.push([cmd, ...args]);
        return { code: 0, stdout: "{}", stderr: "" };
      },
    });
    // The file the bash reader's tests read: same answers from the mod's reader.
    const hard = readConfig(readFileSync(join(root, "tests/fixtures/config-hard.toml"), "utf8"));
    expect(hard, "the shared fixture").toMatchObject({ review: "hunk diff", autoReview: false });
    const parsed = readConfig("[bstack]\nenabled = true # on\n");
    for (const cfg of [parsed, readConfig("[bstack]\nenabled = false\n"), readConfig("")]) {
      expect(cfg, "readConfig does not return bstack").not.toHaveProperty("bstack");
    }
    const d = new Desk();
    Object.assign(d, {
      cfg: { ...parsed, autoReview: false },
      prev: {},
      pendingReview: {},
      lastAuto: {},
      starting: {},
      git: {},
      hadDesk: new Set(),
    });
    const starts = () => ran.filter(([c, op]) => c === "hc" && op === "run");
    const settle = () => new Promise((r) => setImmediate(r));
    show(d, "s1");
    await settle();
    expect(starts(), "started a desk before the core listed the space's Shell").toHaveLength(0);
    herdr.terminals = [{ address: "t-sh", state: "live", labels: {} }];
    run("layout.show", { id: "card-bar" });
    show(d, "s1");
    await settle();
    expect(starts(), "a card visit must not replace a lost desk").toHaveLength(0);
    run("layout.hide", { id: "card-bar" });
    show(d, "s1");
    await settle();
    expect(JSON.stringify(starts()), "auto-start in the shown space").toEqual(
      JSON.stringify([
        [
          "hc",
          "run",
          "--bg",
          "--json",
          "--keep",
          "--outlive-parent",
          "--no-notify",
          "--parent",
          "t-sh",
          "--cwd",
          "/w/sub",
          "--label",
          "bercail.role=agent",
          "--label",
          "bercail.space=s1",
          "--",
          "bercail",
          "desk",
          "agent",
        ],
      ]),
    );
    show(d, "s1");
    await settle();
    expect(starts(), "auto-start ran again before the desk showed up").toHaveLength(1);
    // The desk comes up as the Shell's sub-agent, with no pane or tab; then the person quits it.
    herdr.terminals.push({ ...D("t-desk", "s1"), parent: "t-sh" });
    herdr.calls = [];
    show(d, "s1", 1);
    expect(calls("tab.rename"), "no tab is renamed for the desk").toHaveLength(0);
    expect(stack().active, "the desk shows in its block").toEqual("desk-t-desk");
    herdr.terminals = [{ address: "t-sh", state: "live", labels: {} }, D("t-desk", "s1", "finished")];
    show(d, "s1");
    await settle();
    expect(starts(), "a desk the person quit must not come back on its own").toHaveLength(1);
    await d.command("agent");
    expect(starts(), "Ctrl+Shift+A starts the desk again").toHaveLength(2);
    // A space whose core terminals aren't known (s2, no live Shell): nothing yet.
    show(d, "s2");
    await settle();
    expect(starts(), "s2 has no live Shell yet").toHaveLength(2);
    // enabled = false is not a gate: clearing hadDesk starts again.
    d.cfg = { ...readConfig("[bstack]\nenabled = false\n"), autoReview: false, bstack: false };
    d.hadDesk.clear();
    show(d, "s1");
    await settle();
    expect(starts(), "enabled = false must not stop auto-start").toHaveLength(3);
    // Ctrl+Shift+A in a space with no Shell: a warning, no desk.
    herdr.spaces.push({ id: "s3", tabs: [], folder: "/w3" });
    herdr.focused = { space: "s3", pane: null };
    herdr.notes = [];
    await d.command("agent");
    expect(starts(), "a space with no Shell must not start a desk").toHaveLength(3);
    expect(herdr.notes[0]?.level, "no Shell: the person is told why").toBe("warning");
  }
});

it("a main checkout's space stays a plain shell until Ctrl+Shift+A, which starts an explore session there; its worktree's space gets a desk", async () => {
  const ran: string[][] = [];
  const repoOf: Record<string, string> = { "/r": "/r", "/r/sub": "/r", "/r.wt": "/r.wt" };
  herdr = state({
    layout: structuredClone(shipped),
    spaces: ["s1", "s2", "s3"].map((id, i) => ({ id, tabs: [{ id: `tab${i}`, named: true }], folder: "/r" })),
    panes: ["/r/sub", "/r.wt", "/r.wt"].map((cwd, i) => ({ pane: `p${i}`, tab: `tab${i}`, terminal: `sh${i}`, cwd })),
    terminals: [0, 1, 2].map((i) => ({ address: `sh${i}`, state: "live", labels: {} })),
    exec: (cmd, args, { cwd }: any = {}) => {
      if (cmd === "git") return { code: 0, stdout: `${repoOf[cwd]}\n/r/.git\n`, stderr: "" };
      if (args[0] === "run") ran.push(args.filter((a) => /^(bercail\.|\/)/.test(a)));
      return { code: 0, stdout: "{}", stderr: "" };
    },
  });
  herdr.spaces[2].folder = "/r.wt";
  const d = new Desk();
  Object.assign(d, { cfg: {}, prev: {}, pendingReview: {}, lastAuto: {}, starting: {}, git: {}, hadDesk: new Set() });
  const settle = () => new Promise((r) => setImmediate(r));
  show(d, "s1");
  await settle();
  // Made on the main checkout, its Shell now in a worktree.
  show(d, "s2");
  await settle();
  expect(ran, "showing a main checkout's space started an agent").toEqual([]);
  show(d, "s3");
  await settle();
  expect(ran, "the worktree's space").toEqual([["/r.wt", "bercail.role=agent", "bercail.space=s3"]]);
  ran.length = 0;
  herdr.focused = { space: "s1", pane: "p0" };
  await d.command("agent");
  expect(ran, "Ctrl+Shift+A on the main checkout").toEqual([["/r/sub", "bercail.role=explore", "bercail.space=s1"]]);
  // The column shows it like a desk, and the key focuses it: never a second one.
  herdr.terminals.push({
    address: "t9",
    state: "live",
    labels: { "bercail.role": "explore", "bercail.space": "s1" },
  });
  show(d, "s1");
  expect(stack().active).toBe("desk-t9");
  await d.command("agent");
  expect(ran).toHaveLength(1);
  expect(calls("pane.focus").at(-1)?.[1]).toEqual({ terminal: "t9" });
});

it("every mod reads [herdr] backend and names ids across machines the same way", () => {
  // The mods can't share a file: each has its own copy of these. They must not drift.
  const mods = readdirSync(join(root, "bercail/mods"))
    .filter((m) => m.startsWith("bercail-"))
    .map((m) => readFileSync(join(root, "bercail/mods", m, "main.js"), "utf8"));
  for (const name of ["backendOf", "machineOf", "qualify", "strip", "bercailArgv", "ON_PATH", "coreExec", "hcError"]) {
    // A function ends at its closing brace, a const at its first line's semicolon.
    const copies = mods.flatMap(
      (src) => src.match(new RegExp(`^export (?:function ${name}\\([\\s\\S]*?^\\}|const ${name}\\b.*;)$`, "m")) ?? [],
    );
    expect(copies.length, `mods that define ${name}`).toBeGreaterThan(0);
    expect(new Set(copies).size, `${name} differs between mods`).toBe(1);
  }
  const docs = readFileSync(join(root, "docs/config.md"), "utf8").match(/```toml\n([\s\S]*?)```/)![1];
  for (const [text, want] of [
    ["", null],
    ['[herdr]\nbackend = "box"\n', "box"],
    ['[herdr]\nbackend = ""\n', null],
    ['[layout]\nbackend = "box"\n', null],
    ['[herdr]\n# backend = "box"\n', null],
    ['[herdr] # where bercail runs\nbackend = "box" # a Herdr machine\n', "box"],
    [docs, null],
  ]) {
    expect(backendOf(text), `backendOf ${JSON.stringify(text!.slice(0, 40))}`).toBe(want);
  }
  expect(backendOf(null), "no config file").toBe(null);
  expect(machineOf("box/t3"), "a terminal on box").toBe("box");
  expect(machineOf("t3"), "a terminal here").toBe(null);
  expect(qualify("sp1", "box"), "box's label, here").toBe("box/sp1");
  expect(qualify("sp1", null), "a label here stays").toBe("sp1");
  expect(strip("box/sp1", "box"), "written back on box").toBe("sp1");
  expect(strip("vps/sp1", "box"), "only box's prefix goes").toBe("vps/sp1");
  expect(strip("sp1", null), "here, nothing to strip").toBe("sp1");
});

it("a desk on another machine shows in its space's column there", async () => {
  // box/t5's bercail.space=sp1 is written on box: its space here is box/sp1.
  d = setup({ terminals: [D("box/t5", "sp1")] });
  herdr.spaces.push({ id: "box/sp1", machine: "box", tabs: [], folder: "/w" });
  show(d, "box/sp1");
  expect(stack().active, "box's desk in its space").toEqual("desk-box/t5");
  show(d, "s1");
  expect(stack().active, "no desk in s1").toEqual("empty");
  check("remote desk");
});

it("Start the agent on a machine hc can't reach says why and starts nothing; one with no bercail gets plain Pi", async () => {
  // An away machine is no proof bercail is missing: no unmanaged Pi labelled as the desk.
  const answers = {
    away: { code: 4, stdout: "", stderr: '{"error":{"kind":"machine_away","message":"box is unreachable"}}' },
    missing: { code: 1, stdout: "", stderr: '{"error":{"kind":"spawn_failed","message":"cannot start bercail"}}' },
  };
  for (const [name, answer] of Object.entries(answers)) {
    vi.resetModules();
    // @ts-expect-error Herdr loads this mod as plain JavaScript.
    const { default: Fresh } = await import("../bercail/mods/bercail-desk/main.js");
    const ran: any[] = [];
    herdr = state({
      layout: structuredClone(shipped),
      calls: [],
      notes: [],
      focused: { space: "box/sp1", pane: "box/p1" },
      spaces: [{ id: "box/sp1", machine: "box", tabs: [{ id: "box/tab1", named: true }], folder: "/w" }],
      panes: [{ pane: "box/p1", tab: "box/tab1", terminal: "box/t1", cwd: "/w" }],
      terminals: [{ address: "box/t1", state: "live", labels: {} }],
      exec: (cmd, args) => {
        ran.push([cmd, ...args]);
        if (cmd === "hc" && args[0] === "exec")
          return args.includes("/usr/bin/env") ? { ...answer, code: 127 } : answer;
        return { code: 0, stdout: "{}", stderr: "" };
      },
    });
    const desk = new Fresh();
    Object.assign(desk, {
      cfg: { autoReview: false },
      prev: {},
      pendingReview: {},
      lastAuto: {},
      starting: {},
      git: {},
      hadDesk: new Set(),
    });
    await desk.start(herdr.spaces[0]);
    const runs = ran.filter(([c, op]) => c === "hc" && op === "run");
    if (name === "away") {
      expect(runs, "away: nothing started").toEqual([]);
      expect(herdr.notes, "away: the person is told why").toMatchObject([
        { level: "error", body: "box is unreachable" },
      ]);
    } else {
      expect(
        runs.map((r) => r.slice(r.indexOf("--") + 1)),
        "missing: plain Pi",
      ).toEqual([["pi"]]);
    }
  }
});

it("Start the agent in a space on another machine starts it there, with that machine's ids", async () => {
  // hc run --on box: its parent and bercail.space are box's own ids (t1, sp1), and box's
  // bercail picks the desk agent there: no path from this computer, and no Unix program.
  const ran: any[] = [];
  herdr = state({
    layout: structuredClone(shipped),
    calls: [],
    focused: { space: "box/sp1", pane: "box/p1" },
    spaces: [{ id: "box/sp1", machine: "box", tabs: [{ id: "box/tab1", named: true }], folder: "/w" }],
    panes: [{ pane: "box/p1", tab: "box/tab1", terminal: "box/t1", cwd: "/w/sub" }],
    terminals: [{ address: "box/t1", state: "live", labels: {} }],
    exec: (cmd, args, opts) => {
      ran.push([cmd, ...args, opts?.on ?? null]);
      return { code: 0, stdout: "{}", stderr: "" };
    },
  });
  d = new Desk();
  Object.assign(d, {
    cfg: { autoReview: false },
    prev: {},
    pendingReview: {},
    lastAuto: {},
    starting: {},
    git: {},
    hadDesk: new Set(),
  });
  show(d, "box/sp1");
  await new Promise((r) => setImmediate(r));
  expect(
    ran.some(([c, op]) => c === "hc" && op === "run"),
    "a space on another machine does not start its desk on its own",
  ).toBeFalsy();
  await d.command("agent");
  expect(
    ran.find(([c, op]) => c === "hc" && op === "exec"),
    "bercail is looked for on box, by its core",
  ).toEqual(["hc", "exec", "--on", "box", "--timeout", "30", "--", "bercail", "version", null]);
  expect(
    ran.some((r) => r.includes("/usr/bin/env")),
    "box's bercail starts: no env, no Unix path",
  ).toBe(false);
  expect(JSON.stringify(ran.filter(([c, op]) => c === "hc" && op === "run")), "Ctrl+Shift+A on box").toEqual(
    JSON.stringify([
      [
        "hc",
        "run",
        "--bg",
        "--json",
        "--keep",
        "--outlive-parent",
        "--no-notify",
        "--on",
        "box",
        "--parent",
        "t1",
        "--cwd",
        "/w/sub",
        "--label",
        "bercail.role=agent",
        "--label",
        "bercail.space=sp1",
        "--",
        "bercail",
        "desk",
        "agent",
        null,
      ],
    ]),
  );
  expect(
    ran.some((r) => r.join(" ").includes("/nonexistent")),
    "this computer's home went to box",
  ).toBeFalsy();
});

it("a remote finish leaves Review alone until requested on that machine", async () => {
  const ran: any[] = [];
  herdr = state({
    layout: structuredClone(shipped),
    calls: [],
    focused: { space: "box/sp1", pane: "box/p1" },
    spaces: [{ id: "box/sp1", machine: "box", tabs: [{ id: "box/tab1", named: true }], folder: "/w" }],
    panes: [{ pane: "box/p1", tab: "box/tab1", terminal: "box/t1", cwd: "/w" }],
    terminals: [{ ...D("box/t5", "sp1"), status: "working", cwd: "/w/job" }],
    exec: (cmd, args, opts) => {
      ran.push([cmd, args[0], opts?.cwd, opts?.on ?? null]);
      return cmd === "git" ? { code: 0, stdout: " M a.txt\n", stderr: "" } : { code: 1, stdout: "", stderr: "" };
    },
  });
  d = new Desk();
  Object.assign(d, {
    cfg: { review: "tuicr", autoReview: true },
    starting: {},
    hadDesk: new Set(["box/sp1"]),
  });
  show(d, "box/sp1", 1);
  herdr.terminals[0].status = "done";
  show(d, "box/sp1", 1);
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  expect(calls("tab.new")).toEqual([]);
  await d.command("review");
  expect(ran).toEqual([["gh", "pr", "/w/job", "box"]]);
  expect(JSON.stringify(calls("tab.new")), "Review opened in box/sp1").toEqual(
    JSON.stringify([
      ["tab.new", { space: "box/sp1", name: "Review", folder: "/w/job", argv: ["tuicr", "-w", "--no-update-check"] }],
    ]),
  );
});

it("the notifier and the routine loop are each kept running once, here or on the backend", async () => {
  // Without a backend, one of each starts here, as bercail.role=notify and =routines,
  // and none while one is live here. With [herdr] backend = "box", bercail is looked for on
  // box, a terminal on this computer does not count, and the ones started are box's.
  // A fresh copy of the mod: where it found bercail is kept for the window's life.
  vi.resetModules();
  // @ts-expect-error Herdr loads this mod as plain JavaScript.
  const { default: Fresh } = await import("../bercail/mods/bercail-desk/main.js");
  const ran: any[] = [];
  // hc server status names this core's version, and hc machine ls box's: CORE for both.
  const start = async (terminals: any, config = '[layout]\nreview = "tuicr"\n', core = "0.1.23") => {
    ran.length = 0;
    herdr = state({
      layout: structuredClone(shipped),
      calls: [],
      spaces: [],
      focused: null,
      terminals,
      props: { role: "header" },
      files: { "/nonexistent/.config/bercail/config.toml": config },
      exec: (cmd, args, opts) => {
        ran.push([cmd, ...args, opts?.on ?? null]);
        const asked = cmd === "hc" ? args.slice(0, 2).join(" ") : "";
        const stdout =
          asked === "server status"
            ? JSON.stringify({ version: core })
            : asked === "machine ls"
              ? JSON.stringify({ machines: [{ name: "box", state: "connected", version: core }] })
              : "";
        return { code: 0, stdout, stderr: "" };
      },
    });
    const d = new Fresh();
    const cx = { spawn: (f: any) => f(cx), notify: () => {}, timer: { every: () => {} } };
    d.init({}, cx);
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  };
  const started = () =>
    ran
      .filter(([c, a]) => c === "hc" && a === "run")
      .map((a) => ({
        name: a[a.indexOf("--name") + 1],
        label: a[a.indexOf("--label") + 1],
        on: a.includes("--on") ? a[a.indexOf("--on") + 1] : null,
        keep: a.includes("--keep"),
        run: a.slice(a.indexOf("--") + 1, -1),
      }));
  const live = (machine: any) =>
    ["bercail-notify", "bercail-routines"].map((name, i) => ({
      address: `${machine ? machine + "/" : ""}t${8 + i}`,
      name,
      state: "live",
    }));
  const box = '[layout]\nreview = "tuicr"\n\n[herdr]\nbackend = "box"\n';

  await start([]);
  expect(JSON.stringify(started().map(({ name, label, on }) => [name, label, on])), "one of each, here").toEqual(
    JSON.stringify([
      ["bercail-notify", "bercail.role=notify", null],
      ["bercail-routines", "bercail.role=routines", null],
    ]),
  );
  expect(started()[1].run, "the loop's command").toEqual(["bercail", "routine", "loop"]);
  // Herdr brings the loop back after a reboot; the notifier waits for a window.
  expect(JSON.stringify(started().map(({ keep }) => keep)), "only the loop is kept").toEqual(
    JSON.stringify([false, true]),
  );
  // An older core would bring a bare shell back under the loop's name.
  await start([], undefined, "0.1.22");
  expect(JSON.stringify(started().map(({ keep }) => keep)), "none kept on 0.1.22").toEqual(
    JSON.stringify([false, false]),
  );
  await start(live(null));
  expect(started(), "both are live").toHaveLength(0);
  // Without a backend, another machine's do not count.
  await start(live("box"));
  expect(JSON.stringify(started().map(({ name, on }) => [name, on])), "box's do not count here").toEqual(
    JSON.stringify([
      ["bercail-notify", null],
      ["bercail-routines", null],
    ]),
  );

  await start(live(null), box);
  const probe = ran.find(([c, op]) => c === "hc" && op === "exec");
  expect(probe?.slice(2, 4), "bercail is looked for on box, by its core").toEqual(["--on", "box"]);
  expect(started()[1].keep, "box's loop is kept, by box's version").toBeTruthy();
  await start(live(null), box, "0.1.22");
  expect(started()[1].keep, "not on 0.1.22").toBeFalsy();
  expect(JSON.stringify(started().map(({ name, on }) => [name, on])), "both start on box").toEqual(
    JSON.stringify([
      ["bercail-notify", "box"],
      ["bercail-routines", "box"],
    ]),
  );
  await start(live("box"), box);
  expect(started(), "box's are live").toHaveLength(0);
});

it("herdr-app check renders the desk header without starting tasks or timers", () => {
  herdr = state({ checking: true });
  const desk = new Desk();
  const spawn = vi.fn();
  const every = vi.fn();
  desk.init({}, { spawn, timer: { every } });
  expect(byId(desk.render({}), "desk-head")).toBeDefined();
  expect(spawn).not.toHaveBeenCalled();
  expect(every).not.toHaveBeenCalled();
  expect(herdr.execs).toEqual([]);
});

it("the minute tick retries the bercail probe and starts the missing helpers once on the backend", async () => {
  // A fresh mod: where it found bercail is kept for the window's life.
  vi.resetModules();
  // @ts-expect-error Herdr loads this mod as plain JavaScript.
  const { default: Fresh } = await import("../bercail/mods/bercail-desk/main.js");
  herdr = state({
    files: { "/nonexistent/.config/bercail/config.toml": '[herdr]\nbackend = "box"\n' },
    exec: (_, args) =>
      args.includes("/usr/bin/env")
        ? { code: 127, stdout: "", stderr: "" }
        : { code: 1, stdout: "", stderr: '{"error":{"kind":"spawn_failed"}}' },
  });
  const every = vi.fn();
  const cx = { spawn: (f: any) => f(cx), notify: () => {}, timer: { every } };
  new Fresh().init({}, cx);
  await new Promise((r) => setImmediate(r));
  const [, tick] = every.mock.calls.find(([ms]) => ms === 60000)!;
  const starts = () => herdr.execs.filter(([cmd, op]) => cmd === "hc" && op === "run");
  expect(herdr.execs[1]).toContain("/usr/bin/env");
  expect(starts(), "bercail absent").toEqual([]);

  herdr.exec = async () => {
    throw new Error("box offline");
  };
  await tick();
  expect(herdr.execs[2]?.slice(0, 4)).toEqual(["hc", "exec", "--on", "box"]);
  expect(starts(), "backend offline").toEqual([]);

  herdr.exec = () => ({ code: 0, stdout: "{}", stderr: "" });
  // Another tick arrives before the first lookup resolves.
  await Promise.all([tick(), tick()]);
  expect(starts().map((a) => [a[a.indexOf("--on") + 1], a[a.indexOf("--name") + 1]])).toEqual([
    ["box", "bercail-notify"],
    ["box", "bercail-routines"],
  ]);
});

it("in the Shep view the desk keys go to bercail-shep; a command for a named terminal acts in place", async () => {
  // The `keys` copy (in the Shep column, shown only in the Shep view) sends each key to
  // bercail-shep to replay in the space view; a command for a named terminal's space acts
  // at once, without a view change.
  d = setup({ terminals: [D("t5", "s2")] });
  herdr.spaces[1].tabs = [{ id: "tab-r", name: "Review" }];
  herdr.props = { role: "keys" };
  herdr.keys = ["space-next", "agent-prev", "close-review:t5"];
  herdr.exec = () => ({ code: 0, stdout: "", stderr: "" });
  const cx = { spawn: (f: any) => f(cx), notify: () => {}, timer: { every: () => {} } };
  d.init({}, cx);
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  const sent = herdr.calls.map(([n, a]) => (a ? `${n} ${JSON.stringify(a)}` : n));
  const want = ["bercail-shep.desk:space-next", "bercail-shep.desk:agent-prev", 'tab.close {"id":"tab-r"}'];
  expect(sent, "keys copy ran").toEqual(want);
  expect(herdr.execs, "the keys copy starts no desk follower").toEqual([]);
});
