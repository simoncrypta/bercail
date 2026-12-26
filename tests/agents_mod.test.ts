// The bercail-agents mod: a desk under a bash Shell gets its own row in the agents list,
// and a click opens the agent's terminal in a dialog.
import { beforeEach, expect, it, vi } from "vite-plus/test";
// @ts-expect-error Herdr loads this mod as plain JavaScript.
import Agents, { deskRows, withDesks } from "../bercail/mods/bercail-agents/main.js";
import { type HerdrState, setHerdr } from "./herdr-stub.ts";

const spaces = [
  { id: "s1", name: "one", tabs: [] as any[] },
  { id: "s2", name: "two", tabs: [] as any[] },
];
const desk = (address: string, space: string, parent: string | null, status = "working") => ({
  address,
  parent,
  state: "live",
  status,
  title: "Pi | a job",
  program: { name: "Pi" },
  labels: { "bercail.role": "agent", "bercail.space": space },
});
const agent = (address: string, space: string, status = "idle") => ({
  address,
  pane: `p-${address}`,
  space,
  space_name: space,
  tab: null as string | null,
  status,
  title: "",
  program: {} as any,
  seq: 1,
  focused: false,
});

let herdr: HerdrState;
let store: Map<string, string>;
beforeEach(() => {
  expect.hasAssertions();
  store = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  });
});

// The list, drawn once from this state.
function render(state: Partial<HerdrState>) {
  herdr = setHerdr({
    focused: { space: "s1" },
    spaces,
    layout: { id: "root", children: [{ id: "sidebar", size: { px: 268 } }] },
    ...state,
  });
  const v = new Agents();
  v.init({}, { timer: { every: () => {} } });
  v.render({});
}
const row = (address: string) => herdr.els.find((e) => e.id === `ag-${address}`);
const sub = (address: string) => herdr.els.find((e) => e.id === `sub-${address}`);
const overlays = () => herdr.calls.filter(([name]) => name === "openOverlay").map(([, spec]) => spec);

// t2 is a desk under bash Shell t1 (not an agent); t9 is a pane agent.
const renderShellDesk = () =>
  render({
    agents: [agent("t9", "s2")],
    terminals: [
      { address: "t1", state: "live", status: null, labels: {} },
      desk("t2", "s1", "t1"),
      { address: "t9", state: "live", status: "idle", labels: {} },
    ],
  });

it("agent titles keep opening brackets, quotes and a leading emoji while dropping spinner and Codex status marks", () => {
  for (const [raw, want] of [
    ["✦  Working", "Working"],
    ["⠋ - Thinking", "Thinking"],
    ["[ ! ] Fix login", "Fix login"],
    ["[ . ] Fix login", "Fix login"],
    ["[web] login", "[web] login"],
    ["“Quoted task”", "“Quoted task”"],
    ["🔴 login", "🔴 login"],
    ["✋ Waiting", "Waiting"],
  ]) {
    expect(deskRows([], [{ ...desk("t2", "s1", "t1"), title: raw }], spaces, null)[0].title, raw).toBe(want);
  }
});

it("a live title equal to the terminal or fallback agent address keeps its tab name", () => {
  const tab = { id: "tab1", name: "Pi", named: false };
  const a = { ...agent("t9", "s1"), tab: tab.id, title: "t9", program: { name: "Pi", agent: true } };
  const titles = () =>
    herdr.els.flatMap((e) => e.kids).filter((k): k is string => typeof k === "string" && k.startsWith("· "));
  render({
    agents: [a],
    terminals: [],
    spaces: [{ ...spaces[0], tabs: [tab] }],
    panes: [{ tab: tab.id, terminal: "t9", title: "t9", program: a.program }],
  });
  expect(titles(), "the terminal id").toEqual(["· Pi"]);
  render({
    agents: [a, { ...a, address: "t10", title: "t10" }],
    terminals: [],
    spaces: [{ ...spaces[0], tabs: [tab] }],
  });
  expect(titles(), "the fallback agent address").toEqual(["· Pi", "· Pi"]);
});

it("agents recover malformed or wrongly shaped persisted status and pin data", () => {
  for (const [key, raw] of [
    ["changed", "{"],
    ["changed", "null"],
    ["changed", "[]"],
    ["pins", "{"],
    ["pins", "null"],
    ["pins", "{}"],
  ]) {
    store.clear();
    store.set(key, raw);
    renderShellDesk();
    expect(row("t2"), `${key}=${raw}`).toBeDefined();
    expect(row("t9"), `${key}=${raw}`).toBeDefined();
    expect(
      herdr.calls.filter(([name]) => name === "terminal.pin"),
      `${key}=${raw} invented a pin`,
    ).toEqual([]);
  }
});

it("a desk on another machine gets its row under its space there", () => {
  // box/t2's bercail.space=s1 is written on box: its space is box/s1 ("far"), not s1 here.
  const sps = [...spaces, { id: "box/s1", name: "far", tabs: [] }];
  const rows = deskRows([], [desk("box/t2", "s1", "box/t1")], sps, null);
  expect(rows).toMatchObject([{ space: "box/s1", space_name: "far" }]);
  const explore = { ...desk("t3", "s1", "t1"), labels: { "bercail.role": "explore", "bercail.space": "s1" } };
  expect(deskRows([], [explore], sps, null), "an explore session has a row too").toMatchObject([
    { address: "t3", space: "s1", desk: true },
  ]);
  const order = withDesks([agent("t9", "s1")], rows, sps).map((a: { address: string }) => a.address);
  expect(order, "box's desk sorts with box/s1, after s1's agents").toEqual(["t9", "box/t2"]);
});

it("clicking a Shell desk or a pane agent opens its terminal without switching spaces", () => {
  renderShellDesk();
  expect(herdr.order).toContain("t2");
  expect(row("t2"), "the Shell sub-agent desk").toBeDefined();
  expect(row("t9"), "the pane agent").toBeDefined();
  // A click opens the agent's own terminal in a dialog, with bercail-shep's bar, and
  // switches nothing: no space, pane or desk command runs.
  herdr.focused = { space: "s1", pane: "p7", terminal: "t7" };
  row("t2")!.on.on_click();
  row("t9")!.on.on_click();
  expect(overlays().map((o) => o.layout.children[1].content.terminal)).toEqual(["t2", "t9"]);
  const [o] = overlays();
  expect(o.kind).toBe("dialog");
  expect(o.layout.children[0].content).toMatchObject({
    mod: "bercail-shep",
    props: { role: "modal", terminal: "t2", back: { pane: "p7", terminal: "t7" } },
  });
  expect(
    herdr.calls.filter(([name]) => name !== "openOverlay"),
    "a click ran",
  ).toEqual([]);
});

it("a desk row's status comes from terminals()", () => {
  // Its status follows terminals(): working, then idle (done reads idle, error blocked).
  const st = (s: string) => deskRows([], [desk("t2", "s1", "t1", s)], spaces, null)[0].status;
  expect(["working", "idle", "done", "error"].map(st)).toEqual(["working", "idle", "idle", "blocked"]);
});

it("pane agents, agents' sub-agents and old desks keep their rows, once", () => {
  // Old desks: a desk with its own pane is an agent already; a desk under an agent is its
  // sub-agent row. Neither gets a second row. Finished desks and other terminals get none.
  render({
    agents: [agent("t5", "s1"), agent("t6", "s2")],
    terminals: [
      { ...desk("t5", "s1", null), status: "idle" },
      { address: "t6", state: "live", status: "idle", labels: {} },
      desk("t7", "s2", "t6"),
      { ...desk("t8", "s2", "t1"), state: "exited" },
      { address: "t3", state: "live", status: "working", parent: "t1", labels: {} },
    ],
  });
  const rows = herdr.els.flatMap((e) => (/^ag-t\d+$/.test(e.id ?? "") ? [e.id] : []));
  expect(
    rows.sort((a, b) => a!.localeCompare(b!)),
    "one row each for the pane agents, none for the rest",
  ).toEqual(["ag-t5", "ag-t6"]);
  expect(sub("t7"), "a desk under an agent stays that agent's sub-agent row").toBeDefined();
  sub("t7")!.on.on_click();
  expect(overlays().at(-1).layout.children[1].content.terminal, "a sub-agent row opens its dialog").toBe("t7");
});

it("a desk row sits first among its space's agents", () => {
  // In spaces() order (what grouped-by-space draws): the desk sits with its space's agents, before them.
  const d = deskRows([], [desk("t2", "s1", "t1")], spaces, { agent: "t2" })[0];
  expect(d).toMatchObject({ space_name: "one", focused: true, pane: null });
  const merged = withDesks(
    [agent("t4", "s1"), agent("t9", "s2"), agent("t10", "s2")],
    [{ ...d, address: "t2", space: "s2" }],
    spaces,
  );
  expect(merged.map((a: { address: string }) => a.address)).toEqual(["t4", "t2", "t9", "t10"]);
});

it("a pin the older mod kept in localStorage moves to the terminal's label, and a pinned desk leads the list", () => {
  // Herdr's agents mod up to 0.1.14, and bercail's copy of it, kept pins in localStorage.
  store.set("pins", JSON.stringify(["t2"]));
  renderShellDesk();
  expect(herdr.calls.filter(([name]) => name === "terminal.pin")).toEqual([
    ["terminal.pin", expect.objectContaining({ terminal: "t2", pinned: true })],
  ]);
  expect(store.has("pins"), "the stored pin was dropped before core confirmed it").toBe(true);

  // Core echoes the label: the stored copy goes, and the desk (space s1) leads t9 either way,
  // so pin the later one to see the order move.
  const pinned = {
    ...desk("t2", "s2", "t1"),
    labels: { "bercail.role": "agent", "bercail.space": "s2", "herdr.pinned": "1" },
  };
  render({
    agents: [agent("t4", "s1")],
    terminals: [
      { address: "t1", state: "live", status: null, labels: {} },
      pinned,
      { address: "t4", state: "live", status: "idle", labels: {} },
    ],
  });
  expect(store.has("pins"), "a pin core holds is still in localStorage").toBe(false);
  expect(herdr.order, "a pinned desk leads").toEqual(["t2", "t4"]);
});
