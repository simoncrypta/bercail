// The desk sidebar and Review list, against tests/herdr-stub.ts and a fixed queue.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import Spaces, {
  reviewRows,
  nextReview,
  ago,
  STALE,
  adoptedNames,
  // @ts-expect-error Herdr loads this mod as plain JavaScript.
} from "../bercail/mods/bercail-spaces/main.js";
import { type HerdrState, all, elementRecord, setHerdr, text } from "./herdr-stub.ts";

const root = join(import.meta.dirname, "..");
const shipped = JSON.parse(readFileSync(join(root, "bercail/layouts/bercail.json"), "utf8"));
// The queue, oldest first: s1's high-stakes job, a PR, s2's big job, s3's unknown
// (found by its folder; high-stakes), and work in no space (a space on another
// machine has its folder); then s4's cleanup (high-stakes too), s5's superseded, and
// a stale worktree whose space is closed.
const Q = {
  schema: "bercail.queue/v1",
  at: "2026-11-14T12:00:00Z",
  items: [
    {
      kind: "staged",
      path: "/w/app.one",
      issue: "app-1",
      title: "Export",
      space: "s1",
      since: "2026-11-14T09:00:00Z",
      state: "lgtm",
      counts: true,
      change: { lines: 6, stakes: "high", review: "required" },
    },
    {
      kind: "pr",
      repo: "/w/app",
      number: 12,
      title: "Teammate fix",
      url: "https://github.com/o/app/pull/12",
      lines: 4,
      since: "2026-11-13T12:00:00Z",
      state: "review",
      counts: true,
    },
    {
      kind: "staged",
      path: "/w/app.two",
      issue: "app-2",
      title: "Sessions",
      space: "s2",
      since: "2026-11-14T11:30:00Z",
      state: "review",
      counts: true,
      change: { lines: 1234, stakes: "low" },
    },
    {
      kind: "staged",
      path: "/w/web.x",
      issue: "web-7",
      space: "gone-id",
      since: "2026-11-14T11:58:00Z",
      state: "unknown",
      why: "bd does not answer for web-7",
      counts: true,
      change: { lines: 7, stakes: "high", review: "required" },
    },
    {
      kind: "staged",
      path: "/w/far",
      issue: null,
      since: null,
      state: "review",
      counts: true,
      change: { lines: 2, stakes: "low" },
    },
    {
      kind: "staged",
      path: "/w/app.three",
      issue: "app-3",
      title: "Old",
      space: "s4",
      since: "2026-11-10T12:00:00Z",
      state: "cleanup",
      why: "issue closed",
      counts: false,
      change: { lines: 40, stakes: "high", review: "required" },
    },
    {
      kind: "staged",
      path: "/w/app.four",
      issue: "app-4",
      space: "s5",
      since: "2026-11-11T12:00:00Z",
      state: "superseded",
      why: "its job moved to another worktree",
      by: "/home/me/w/app.five",
      counts: false,
      change: { lines: 9, stakes: "low" },
    },
    {
      kind: "staged",
      path: "/w/app.gone",
      issue: "app-6",
      space: "sp-gone",
      since: "2026-11-12T12:00:00Z",
      state: "stale",
      why: "no Herdr space",
      counts: false,
      change: { lines: 50, stakes: "low" },
    },
  ] as any[],
  repos: [],
};
const queue = JSON.stringify(Q);
const NOW = Date.parse(Q.at) + 60000;
const tick = () => new Promise((r) => setImmediate(r));
// What an hc exec ran (its words after --, or "" for anything else), and on which machine.
const core = (e: any[]) =>
  e[0] === "hc" && e[1] === "exec"
    ? { argv: e.slice(e.indexOf("--") + 1).join(" "), on: e.includes("--on") ? e[e.indexOf("--on") + 1] : null }
    : { argv: "", on: null };
const DESK = (address: string, space: string, status: string, issue?: string) => ({
  address,
  state: "live",
  status,
  labels: { "bercail.role": "agent", "bercail.space": space, ...(issue && { "bercail.issue": issue }) },
});
const S = (id: string, name: string, folder = `/w/${id}`): any => ({ id, name, folder, tabs: [{ id: `tab-${id}` }] });
const views =
  (id: string) =>
  (n: any): any =>
    all(n).find((e) => e.id === id);

let herdr: HerdrState;
let now: number;
let store: Record<string, string>;
// As in gpui: a timer callback and a task each get a cx.
let timers: { ms: number; f: (cx: any) => void }[];
const cx = (): any => ({
  timer: { every: (ms: number, f: (cx: any) => void) => timers.push({ ms, f }) },
  spawn: (f: (cx: any) => unknown) => f(cx()),
  notify() {},
  focus_handle: () => ({ is_focused: () => false }),
  open_url: (u: string) => herdr.calls.push(["open_url", u]),
});
// The callback the mod gave timer.every for this period.
const timer = (ms: number) => timers.find((t) => t.ms === ms)!.f;
const viewCalls = () => herdr.calls.filter(([n]) => n !== "openOverlay");

beforeEach(() => {
  expect.hasAssertions();
  now = NOW;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  store = {};
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store[k] ?? null,
    setItem: (k: string, v: string) => {
      store[k] = v;
    },
  });
  timers = [];
  const layout = structuredClone(shipped);
  for (const n of layout.children) n.hidden = n.id !== "work" && n.id !== "sidebar";
  herdr = setHerdr({
    layout,
    shared: {},
    spaces: [
      S("s0", "home"),
      S("s1", "export"),
      S("s2", "sessions"),
      S("s3", "web-x", "/w/web.x"),
      S("s4", "old"),
      S("s5", "four"),
      { ...S("s6", "far-box", "/w/far"), machine: "box" },
    ],
    focused: { space: "s0", pane: "p0" },
    terminals: [DESK("t1", "s1", "done", "app-1"), DESK("t2", "s2", "idle", "app-2")],
    window: { active: true },
    exec: (cmd, args) =>
      core([cmd, ...args]).argv === "bercail shep queue --json"
        ? { code: 0, stdout: queue, stderr: "" }
        : { code: 1, stdout: "", stderr: "" },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

it("review-next order: spaces whose work waits, in queue order, wrapping; cleanup, superseded and spaceless work are skipped", async () => {
  const rows = reviewRows(Q, herdr.spaces, []);
  expect(
    rows.map((r: any) => r.space?.id ?? null),
    "spaces: by id, else by folder, this machine's only",
  ).toEqual(["s1", null, "s2", "s3", null, "s4", "s5", null]);
  const walk = [];
  let at = "s0";
  for (let i = 0; i < 4; i++) walk.push((at = nextReview(rows, at)));
  expect(walk, "next review from a space with nothing waiting").toEqual(["s1", "s2", "s3", "s1"]);
  expect(nextReview(rows, "s4"), "from a cleanup candidate's space: the first").toEqual("s1");
  expect(
    nextReview(reviewRows({ items: Q.items.filter((i) => !i.counts) }, herdr.spaces, []), "s0"),
    "nothing waits",
  ).toEqual(null);
  expect(ago("2026-11-14T09:00:00Z", NOW), "waited").toEqual("3h");
});

it("reading the queue adds no marks or count and never moves the view or keyboard", async () => {
  const v = new Spaces();
  v.init({}, cx());
  const tick250 = timer(250);
  tick250(cx());
  await tick();
  const reads = () => herdr.execs.filter((e) => core(e).argv === "bercail shep queue --json").length;
  expect(reads(), "the first look reads the queue").toEqual(1);
  expect(herdr.shared["bercail.review"].q.at, "the queue is shared").toEqual(Q.at);
  tick250(cx());
  await tick();
  expect(reads(), "no desk changed: no read").toEqual(1);
  herdr.terminals = [DESK("t1", "s1", "idle", "app-1"), DESK("t2", "s2", "working", "app-2")];
  tick250(cx());
  await tick();
  expect(reads(), "a desk changed within 30s of a read: not yet").toEqual(1);
  now = NOW + 30000;
  tick250(cx());
  await tick();
  expect(reads(), "a desk's status changed: read again, 30s after the last").toEqual(2);
  tick250(cx());
  await tick();
  expect(reads(), "one read per change").toEqual(2);
  timer(300000)(cx());
  await tick();
  expect(reads(), "the five-minute timer reads it").toEqual(3);
  now = NOW;
  expect(viewCalls(), "reading the queue ran commands").toEqual([]);

  herdr.spaces[1].active = true;
  const tree = v.render();
  expect(text(tree).join(" ")).not.toMatch(/◆|to review|cleanup|superseded/);
  const reviews = views("review-list")(tree);
  expect(text(reviews)).toEqual(["Reviews"]);
  reviews.on.on_click();
  expect(herdr.calls.at(-1)![1].props).toEqual({ role: "reviews" });
  expect(viewCalls(), "rendering ran commands").toEqual([]);
});

it("with a backend, the queue is read there, and its space ids and folders are that machine's", async () => {
  // [herdr] backend = "box": bercail shep queue runs on box. Its item in space sp1 is in
  // box/sp1 here, not in a space here that happens to be sp1; its worktree /w/far is box's
  // folder, so box/sp2 matches and a space here with that folder does not.
  herdr.files = { "/home/me/.config/bercail/config.toml": '[herdr]\nbackend = "box"\n' };
  const boxQ = {
    ...Q,
    items: [
      {
        kind: "staged",
        path: "/w/a",
        issue: "a-1",
        space: "sp1",
        since: Q.at,
        state: "review",
        counts: true,
        change: { lines: 3, stakes: "low" },
      },
      {
        kind: "staged",
        path: "/w/far",
        issue: "a-2",
        since: Q.at,
        state: "review",
        counts: true,
        change: { lines: 5, stakes: "low" },
      },
    ],
  };
  const on: [string, string | null][] = [];
  herdr.exec = (cmd, args, opts) => {
    const ran = core([cmd, ...args]);
    if (ran.argv) on.push([ran.argv, ran.on ?? opts?.on ?? null]);
    return { code: 0, stdout: JSON.stringify(boxQ), stderr: "" };
  };
  herdr.spaces = [
    S("sp1", "here-sp1"),
    { ...S("box/sp1", "far-one"), machine: "box" },
    S("near", "near", "/w/far"),
    { ...S("box/sp2", "far-two", "/w/far"), machine: "box" },
  ];
  const v = new Spaces();
  v.init({}, cx());
  timer(250)(cx());
  for (let i = 0; i < 4; i++) await tick();
  expect(on, "bercail is looked for, then the queue is read, on box, by hc exec").toEqual([
    ["bercail version", "box"],
    ["bercail shep queue --json", "box"],
  ]);
  const r = herdr.shared["bercail.review"];
  expect(r.backend, "the read says where it was made").toEqual("box");
  expect(
    reviewRows(r.q, herdr.spaces, [], r.backend).map((x: any) => x.space?.id ?? null),
    "box's spaces",
  ).toEqual(["box/sp1", "box/sp2"]);
  herdr.calls = [];
  herdr.send("review-next");
  await tick();
  expect(
    herdr.calls.find(([n]) => n === "space.select"),
    "review-next goes to box/sp1",
  ).toEqual(["space.select", { id: "box/sp1" }]);
  herdr.exec = () => ({ code: 124, stdout: "", stderr: "box is away" });
  v.readQueue(cx());
  await tick();
  expect(herdr.shared["bercail.review"], "a failed read clears the previous queue").toEqual({
    q: null,
    backend: "box",
    error: "box is away",
  });
  herdr.calls = [];
  herdr.send("review-next");
  await tick();
  expect(herdr.calls, "a failed read does not navigate to a stale row").toEqual([]);
});

it("review-next goes to the next space that waits, from either view; with nothing waiting it says so", async () => {
  const v = new Spaces();
  v.init({}, cx());
  herdr.shared["bercail.review"] = { q: Q, error: null };
  const press = async () => {
    herdr.calls = [];
    herdr.send("review-next");
    await tick();
    return herdr.calls;
  };
  // From the Shep view: the space is selected and the space view shows, as a click on it does.
  let c = await press();
  expect(c, "from Shep").toEqual([
    ["space.select", { id: "s1" }],
    ["layout.hide", { id: "shep" }],
    ["layout.show", { id: "work" }],
  ]);
  herdr.focused = { space: "s1", pane: "p1" };
  c = await press();
  expect(
    c.filter(([n]) => n === "space.select"),
    "s1 to s2",
  ).toEqual([["space.select", { id: "s2" }]]);
  herdr.shared["bercail.review"] = { q: { ...Q, items: Q.items.filter((i) => !i.counts) } };
  c = await press();
  expect([c, herdr.notes.at(-1)?.body], "nothing waits").toEqual([[], "Nothing in a space waits on your review."]);
  herdr.shared["bercail.review"] = { q: null, error: "bercail shep queue exited 1" };
  c = await press();
  expect([c, herdr.notes.at(-1)?.body, herdr.notes.at(-1)?.level], 'an unread queue is not "nothing waits"').toEqual([
    [],
    "The review queue is not read: queue unread: bercail shep queue exited 1",
    "warning",
  ]);
});

it("the Review list: every item with space, title, size, stakes, LGTM and wait; open targets only; stale and failed reads show", async () => {
  herdr.props = { role: "reviews", overlay: "o7" };
  herdr.shared["bercail.review"] = { q: Q, error: null };
  const v = new Spaces();
  v.init({}, cx());
  expect(timers, "the list copy reads the queue itself").toHaveLength(0);
  const tree = v.render();
  const row = (n: number) => text(views(`review-row-${n}`)(tree));
  expect(text(tree).slice(0, 3), "header").toEqual(["Review", "5 waiting · 1.3k lines", "as of 12:00"]);
  expect(row(0), "lgtm row").toEqual([
    "export",
    "app-1: Export",
    "6 lines",
    "stakes high · needs your LGTM",
    "3h",
    "Open space",
    "Open review",
  ]);
  expect(row(1), "PR row").toEqual(["/w/app", "PR #12: Teammate fix", "4 lines", "PR", "1d", "Open PR"]);
  expect(row(3), "unknown row, found by folder, keeps its LGTM").toEqual([
    "web-x",
    "web-7",
    "7 lines",
    "stakes high · needs your LGTM · unknown: bd does not answer for web-7",
    "3m",
    "Open space",
    "Open review",
  ]);
  const facts = (n: number) =>
    all(views(`review-row-${n}`)(tree)).find((e) => typeof e.kids[0] === "string" && e.kids[0].startsWith("stakes"));
  expect(
    [facts(0).styles.text_color[0], facts(2).styles.text_color[0], facts(5).styles.text_color[0]],
    "the list: needs your LGTM in red, optional muted, not counted dim",
  ).toEqual(["ansi1", "muted", "dim"]);
  expect(row(4), "no space").toEqual(["/w/far", "no issue", "2 lines", "stakes low", "–", "no space"]);
  expect(text(tree), "no section for what does not count").toContain("Not counted against the review budget");
  expect(row(5).slice(0, 4), "cleanup row: no LGTM for what does not count").toEqual([
    "old",
    "app-3: Old",
    "40 lines",
    "stakes high · issue closed: clean up",
  ]);
  expect(row(6)[3], "superseded row").toEqual("stakes low · its job moved to another worktree (~/w/app.five)");
  const at = (s: string) => text(tree).indexOf(s);
  // Not counted, then app-4 (superseded), then the cleanup line, then the stale worktree.
  const order = [
    "Not counted against the review budget",
    "app-4",
    "1 stale worktree with no Herdr space: cleanup candidates",
    "/w/app.gone",
  ].map(at);
  expect(order, "stale work is under its own cleanup line").toEqual(order.toSorted((a, b) => a - b));
  expect(order, "each line shows").not.toContain(-1);
  expect(row(7), "stale row, last").toEqual([
    "/w/app.gone",
    "app-6",
    "50 lines",
    "stakes low · no Herdr space: clean up",
    "2d",
    "no space",
  ]);
  const clickable = all(tree)
    .filter((e) => e.on.on_click)
    .map((e) => e.id.replace(/-[0-9]+$/, ""));
  expect(
    [...new Set(clickable)].sort((a, b) => a.localeCompare(b)),
    "only open targets and close",
  ).toEqual(["review-close", "review-open", "review-pr", "review-space"]);
  elementRecord(views("review-open-0")(tree)).on.on_click();
  expect(herdr.calls, "open review").toEqual([
    ["closeOverlay", "o7"],
    ["space.select", { id: "s1" }],
    ["bercail-shep.desk:review", undefined],
  ]);
  herdr.calls = [];
  elementRecord(views("review-pr-1")(tree)).on.on_click({}, cx());
  expect(herdr.calls, "open PR").toEqual([["open_url", "https://github.com/o/app/pull/12"]]);

  herdr.shared["bercail.review"] = { q: Q, error: "bd: database locked" };
  now = NOW + STALE + 60000;
  const head = all(v.render()).find((e) => typeof e.kids[0] === "string" && e.kids[0].startsWith("as of"));
  expect([head.kids[0], head.styles.text_color[0]], "stale and failed").toEqual([
    "as of 12:00, stale (17m old); last read failed: bd: database locked",
    "blocked",
  ]);
  herdr.shared["bercail.review"] = { q: null, error: "bercail shep queue exited 1" };
  expect(text(v.render()), "an unread queue is not shown").toContain("queue unread: bercail shep queue exited 1");
});

it("the Review list: a trail change shows its findings and gates and links the trail; its desk's space opens it", async () => {
  herdr.props = { role: "reviews", overlay: "o7" };
  const trail = (extra: any) => ({
    kind: "trail",
    repo: "/w/kvm",
    trail: 7,
    repository: "kvm",
    number: 9,
    title: "Read the frames",
    url: "https://entire.com/et/lab/-/trails/7/changes/kvm/9",
    branch: "fix",
    state: "review",
    counts: true,
    lines: 0,
    since: "2026-11-14T11:00:00Z",
    findings: { open: 3, high: 1, medium: 0, low: 2 },
    gates: { state: "pending", text: "waiting on approvals" },
    ...extra,
  });
  herdr.shared["bercail.review"] = {
    q: { ...Q, items: [trail({ path: "/w/s1", space: "s1" }), trail({ trail: 6, number: 11, findings: { open: 1 } })] },
    error: null,
  };
  const v = new Spaces();
  v.init({}, cx());
  const tree = v.render();
  const row = (n: number) => text(views(`review-row-${n}`)(tree));
  expect(row(0), "trail row in its desk's space").toEqual([
    "export",
    "Trail 7: Read the frames",
    "3 findings",
    "gates: waiting on approvals",
    "1h",
    "Open space",
    "Open trail",
  ]);
  expect(row(1).slice(0, 3), "trail row with no desk: its repo").toEqual([
    "/w/kvm",
    "Trail 6: Read the frames",
    "1 finding",
  ]);
  elementRecord(views("review-trail-0")(tree)).on.on_click({}, cx());
  expect(herdr.calls, "open trail").toEqual([["open_url", "https://entire.com/et/lab/-/trails/7/changes/kvm/9"]]);
});

it("a space bercail made with no window is named from its Shell's label, once, on its own machine, without moving the view", async () => {
  const SHELL = (address: string, space: string, name: string) => ({
    address,
    state: "live",
    labels: { "herdr.space": space, "bercail.space_name": name },
  });
  herdr.spaces = [
    S("s0", "home"),
    S("sp-l", "app.feat"),
    { ...S("box/sp7", "api.fix"), machine: "box" },
    { ...S("box/sp8", "Mine"), machine: "box", named: true },
    { ...S("box/sp9", "api"), machine: "box" },
  ];
  // box/t2 is a window's terminal in box/sp7: herdr.space, no name. It comes first.
  herdr.terminals = [
    { address: "box/t2", state: "live", labels: { "herdr.space": "sp7" } },
    SHELL("t5", "sp-l", "Feat_App"),
    SHELL("box/t3", "sp7", "Fix_Api"),
    SHELL("box/t4", "sp8", "Other_Api"),
    SHELL("t6", "sp9", "Wrong_Machine"),
    { ...SHELL("box/t9", "sp9", "Gone_Api"), state: "exited" },
  ];
  expect(
    adoptedNames(herdr.spaces, herdr.terminals).map(({ space, name }: any) => [space.id, name]),
    "unnamed spaces whose live Shell on their machine carries a name",
  ).toEqual([
    ["sp-l", "Feat_App"],
    ["box/sp7", "Fix_Api"],
  ]);
  const v = new Spaces();
  v.init({}, cx());
  const tick250 = timer(250);
  tick250(cx());
  expect(viewCalls(), "renames only, no select: the view and the keyboard stay").toEqual([
    ["space.rename", { id: "sp-l", name: "Feat_App" }],
    ["tab.rename", { id: "tab-sp-l", name: "Shell" }],
    ["space.rename", { id: "box/sp7", name: "Fix_Api" }],
    ["tab.rename", { id: "tab-box/sp7", name: "Shell" }],
  ]);
  tick250(cx());
  expect(viewCalls(), "a rename the app has not echoed yet is not sent again at once").toHaveLength(4);
});

it("36 spaces on another machine nest under their checkouts within its core's 16 execs; a refused look is retried in seconds and keeps what it showed", async () => {
  // box's core runs 16 execs at once and refuses the rest (exit 5), as hc 0.1.21 does.
  // Six repos there, each a checkout and five worktrees, listed worktrees first.
  const repos = ["a", "b", "c", "d", "e", "f"];
  const dirs = [...[1, 2, 3, 4, 5].flatMap((n) => repos.map((r) => `/w/${r}.w${n}`)), ...repos.map((r) => `/w/${r}`)];
  herdr.spaces = dirs.map((d) => ({ ...S(`box/${d.slice(3)}`, d.slice(3), d), machine: "box" }));
  let running = 0,
    most = 0,
    refuse = (_cwd: string) => false;
  herdr.exec = async (cmd, args, opts) => {
    if (cmd !== "git") return { code: 1, stdout: "", stderr: "" };
    if (running >= 16 || refuse(opts.cwd))
      return {
        code: 5,
        stdout: "",
        stderr: '{"error":{"kind":"unavailable","message":"16 execs are running already"}}',
      };
    most = Math.max(most, ++running);
    for (let i = 0; i < 3; i++) await tick();
    running--;
    const top = opts.cwd,
      repo = top.replace(/\.w\d$/, "");
    const out = ({ "--show-toplevel": top, "--git-common-dir": `${repo}/.git` } as Record<string, string>)[
      args.at(-1)!
    ];
    if (out) return { code: 0, stdout: `${out}\n`, stderr: "" };
    if (args[0] === "symbolic-ref")
      return { code: 0, stdout: `refs/heads/${top === repo ? "main" : top.slice(-2)}\n`, stderr: "" };
    return { code: 128, stdout: "", stderr: "fatal: no upstream configured" };
  };
  const v = new Spaces();
  v.init({}, cx());
  const tick250 = timer(250);
  const settle = async () => {
    tick250(cx());
    for (let i = 0; i < 500 && (v.refreshing || i < 2); i++) await tick();
  };
  const unnested = () =>
    v
      .ordered()
      .filter((r: any) => /\.w\d$/.test(r.w.folder) && !r.tree)
      .map((r: any) => r.w.name);
  // /w/c.w3's first look is refused: another mod holds the core's slots then.
  let refused = 0;
  refuse = (cwd: any) => cwd === "/w/c.w3" && refused++ === 0;
  await settle();
  expect(unnested(), "one refused look leaves only its space out").toEqual(["c.w3"]);
  expect(most, "execs on box at once: four places, two each").toBeLessThanOrEqual(8);
  now = NOW + 2500;
  await settle();
  expect(unnested(), "the refused place is asked again within seconds and nests").toEqual([]);
  expect(
    v
      .ordered()
      .map((r: any) => r.w.name)
      .slice(0, 6),
    "a's worktrees under it",
  ).toEqual(["a", "a.w1", "a.w2", "a.w3", "a.w4", "a.w5"]);
  // A minute on, every place is looked at again and box refuses them all: what they showed stays.
  refuse = () => true;
  now = NOW + 2500 + 61000;
  await settle();
  expect(unnested(), "refused looks keep each space's nesting").toEqual([]);
});

it("a window still waiting on a place on another machine leaves that machine's order alone, and sorts its own", async () => {
  // Here: a worktree listed before its checkout. On box the same, plus box/x, whose first look box refuses.
  herdr.spaces = [
    S("l.w1", "l.w1", "/l.w1"),
    S("l", "l", "/l"),
    ...[
      ["a.w1", "/b/a.w1"],
      ["a", "/b/a"],
      ["x", "/b/x"],
    ].map(([id, d]) => ({ ...S(`box/${id}`, id, d), machine: "box" })),
  ];
  let refused = 0;
  herdr.exec = async (cmd, args, opts) => {
    if (cmd !== "git") return { code: 1, stdout: "", stderr: "" };
    if (opts.cwd === "/b/x" && refused++ === 0) return { code: 5, stdout: "", stderr: "16 execs are running already" };
    await tick();
    const top = opts.cwd,
      repo = top.replace(/\.w\d$/, "");
    const out = ({ "--show-toplevel": top, "--git-common-dir": `${repo}/.git` } as Record<string, string>)[
      args.at(-1)!
    ];
    return out ? { code: 0, stdout: `${out}\n`, stderr: "" } : { code: 128, stdout: "", stderr: "" };
  };
  const v = new Spaces();
  v.init({}, cx());
  const tick250 = timer(250);
  const settle = async () => {
    tick250(cx());
    for (let i = 0; i < 100 && (v.refreshing || i < 2); i++) await tick();
  };
  await settle();
  const moves = () => herdr.calls.filter(([n]) => n === "space.move").map(([, a]) => a.id);
  expect(
    v.ordered().map((r: any) => [r.w.id, r.tree]),
    "both machines' worktrees show under their checkouts",
  ).toEqual([
    ["l", null],
    ["l.w1", "└─"],
    ["box/a", null],
    ["box/a.w1", "└─"],
    ["box/x", null],
  ]);
  expect(moves(), "only this computer's spaces move while box/x waits for an answer").toEqual(["l"]);
  now = NOW + 2500;
  await settle();
  herdr.calls = [];
  v.ordered();
  expect(moves(), "box/x answered: box's spaces are sorted too").toEqual(["l", "box/a"]);
});

it("worktrees nest under the space made in their checkout, not an earlier space whose shell wandered into it", async () => {
  // As on Simon's machine: home's Shell cd'd into the main checkout /p/app, the worktrees
  // /p/docs and /p/run (named <project>/<branch>) come next, and the app space, made in
  // /p/app with its first terminal in apps/web, comes last. nest was made in a folder
  // below /p/app (a worktree nested there) and its Shell cd'd to /p/app too.
  herdr.spaces = [
    S("home", "home", "/home/me"),
    S("nest", "nest", "/p/app/.wt/x"),
    S("docs", "docs", "/p/docs"),
    S("run", "run", "/p/run"),
    S("app", "app", "/p/app"),
  ];
  herdr.panes = [
    { tab: "tab-home", pane: "p1", terminal: "t1", cwd: "/p/app" },
    { tab: "tab-nest", pane: "p3", terminal: "t3", cwd: "/p/app" },
    { tab: "tab-app", pane: "p2", terminal: "t2", cwd: "/p/app/apps/web" },
  ];
  herdr.exec = async (cmd, args, opts) => {
    await tick();
    const top = opts.cwd.replace(/\/apps\/web$/, "");
    const out = ({ "--show-toplevel": top, "--git-common-dir": "/p/app/.git" } as Record<string, string>)[args.at(-1)!];
    return out ? { code: 0, stdout: `${out}\n`, stderr: "" } : { code: 128, stdout: "", stderr: "" };
  };
  const v = new Spaces();
  v.init({}, cx());
  timer(250)(cx());
  for (let i = 0; i < 100 && (v.refreshing || i < 2); i++) await tick();
  expect(
    v.ordered().map((r: any) => [r.w.id, r.tree]),
    "the worktrees go under app",
  ).toEqual([
    ["home", null],
    ["nest", null],
    ["app", null],
    ["docs", "├─"],
    ["run", "└─"],
  ]);
});

it("a worktree arriving outside a desk still moves under its repo and stops requesting redraws", async () => {
  herdr.spaces = [S("app", "app"), S("plain", "plain")];
  herdr.exec = (cmd, args, opts) => {
    if (cmd === "git" && opts.cwd !== "/w/plain") {
      if (args.at(-1) === "--show-toplevel") return { code: 0, stdout: opts.cwd, stderr: "" };
      if (args.at(-1) === "--git-common-dir") return { code: 0, stdout: "/w/app/.git", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "" };
  };
  const v = new Spaces();
  v.init({}, cx());
  herdr.spaces.push({ ...S("new", "new"), active: true });
  const poll = timer(250);
  poll(cx());
  await tick();
  expect(text(v.render())).not.toContain("Desks");
  const notify = vi.fn();
  now += 250;
  poll({ ...cx(), notify });
  expect(herdr.calls).toContainEqual(["space.move", { id: "new", index: 2 }]);
  expect(notify).not.toHaveBeenCalled();
});

it("a rejected git run keeps its global worker slot until its sibling finishes", async () => {
  herdr.spaces = Array.from({ length: 5 }, (_, i) => ({
    ...S(`s${i}`, `s${i}`, `/w/${i}`),
    machine: i % 2 ? "box" : null,
  }));
  const started = new Set(),
    release: (() => void)[] = [];
  let finishSibling;
  herdr.exec = async (cmd, args, opts) => {
    if (cmd !== "git") return { code: 1, stdout: "", stderr: "" };
    started.add(opts.cwd);
    if (opts.cwd === "/w/0" && args.at(-1) === "--show-toplevel") throw new Error("connection lost");
    return new Promise((resolve) => {
      const done = () => resolve({ code: 5, stdout: "", stderr: "busy" });
      if (opts.cwd === "/w/0") finishSibling = done;
      else release.push(done);
    });
  };
  const v = new Spaces();
  v.init({}, cx());
  timer(250)(cx());
  await tick();
  expect([...started], "four workers include rejected run's unfinished sibling").toEqual([
    "/w/0",
    "/w/1",
    "/w/2",
    "/w/3",
  ]);
  finishSibling!();
  await tick();
  expect([...started], "finishing the sibling releases the slot").toEqual(["/w/0", "/w/1", "/w/2", "/w/3", "/w/4"]);
  for (const done of release) done();
  for (let i = 0; i < 100 && v.refreshing; i++) await tick();
  expect(v.refreshing, "all work drains after release").toEqual(false);
});

it("spaces recover corrupt persisted machine reconnect and fold state", async () => {
  for (const [key, raw] of [
    ["machines.reconnecting", "{"],
    ["machines.reconnecting", "null"],
    ["machines.reconnecting", "[]"],
    ["machines.folded", "{"],
  ]) {
    for (const k of Object.keys(store)) delete store[k];
    store[key] = raw;
    const v = new Spaces();
    expect(() => {
      v.init({}, cx());
      v.render();
    }, `${key}=${raw}`).not.toThrow();
    expect(v.reconnecting, `${key}=${raw}: no reconnects invented`).toEqual({});
    expect([...v.folded], `${key}=${raw}: no folds invented`).toEqual([]);
  }
});

it("Desks groups by machine and repo without a main space, keeping the desk root when a shell moves", async () => {
  herdr.spaces = [
    S("s1", "Export_App", "/w/app.one"),
    { ...S("box/s1", "Far_App", "/w/app.one"), machine: "box", active: true },
    S("s2", "Sessions_App", "/w/app.two"),
    S("main", "Main"),
    S("plain", "Plain"),
  ];
  herdr.focused = { space: "box/s1" };
  herdr.panes = [
    { tab: "tab-s1", terminal: "shell", cwd: "/moved" },
    { tab: "tab-plain", terminal: "plain", cwd: "/moved" },
  ];
  herdr.terminals = [
    DESK("t1", "s1", "done", "app-1"),
    DESK("t2", "s2", "idle", "app-2"),
    DESK("box/t1", "s1", "working", "app-3"),
    {
      ...DESK("t3", "main", "done"),
      labels: { "bercail.role": "explore", "bercail.space": "main", "bercail.issue": "app-4" },
    },
    { ...DESK("t4", "plain", "done", "app-5"), state: "exited" },
  ];
  herdr.machineList = [{ name: "box", state: "connected" }];
  herdr.machines = [{ name: "box", layout: "ready" }];
  herdr.exec = (cmd, args, opts) => {
    if (cmd !== "git") return { code: 1, stdout: "", stderr: "" };
    const top = opts.cwd;
    const repo = top.replace(/\.(one|two)$/, "");
    const out = args.at(-1) === "--git-common-dir" ? `${repo}/.git` : top;
    return { code: 0, stdout: args[0] === "rev-parse" ? out : "", stderr: "" };
  };
  const v = new Spaces();
  v.init({}, cx());
  timer(250)(cx());
  await tick();
  const tree = v.render();
  const list = all(tree).find((e) => e.styles.track_scroll);
  const labels = list.kids.map((k: any) => text(k)[0]);
  expect(labels.slice(0, 5)).toEqual(["app", "app-1", "app-2", "box · app", "app-3"]);
  expect(text(views("desk-s1")(tree))).toContain("Export_App · lead");
  expect(text(views("desk-s2")(tree))).toContain("Sessions_App · lead");
  expect(text(views("desk-box/s1")(tree))).toContain("Far_App · lead");
  expect(labels.slice(5)).toEqual(["Other spaces", "This computer", "M", "P", "box", "New space there"]);
  expect(text(views("space-plain")(tree))).toContain("moved");
  expect(views("desk-box/s1")(tree).styles.bg).toEqual(["selected"]);
  expect(herdr.scrolls).toEqual([4]);
  herdr.layout.children.find((n: any) => n.id === "sidebar").size = { px: 44 };
  const rail = views("desk-box/s1")(v.render());
  expect(rail.styles.tooltip[0]).toContain("Far_App");
  rail.on.on_click();
  expect(herdr.calls.at(-1)).toEqual(["bercail-desk.visit:box/s1:box/t1", undefined]);
  herdr.spaces[1].active = false;
  herdr.spaces[4].active = true;
  expect(text(v.render()), "no lists in a plain shell").not.toContain("Other spaces");
});

it("Home shares only changed live assignments, grouped as Git answers, without running sidebar actions", async () => {
  herdr.props = { role: "home" };
  herdr.spaces = ["main", "plain", "one", "two"].map((id) => ({ ...S(`box/${id}`, id, `/w/${id}`), machine: "box" }));
  const lead = DESK("box/t1", "one", "working", "app-1");
  Object.assign(lead.labels, { "bercail.issue_title": "Export" });
  const labels = { "bercail.space": "one", "bercail.role": "bstack-judge" };
  herdr.terminals = [
    DESK("box/t0", "main", "idle"),
    { ...DESK("box/t4", "plain", "done", "app-4"), state: "exited" },
    lead,
    { state: "live", address: "box/t3", parent: "box/t1", labels },
    DESK("box/t2", "two", "idle", "app-2"),
    { state: "live", address: "box/t5", labels: { "herdr.space": "one", "bercail.space_name": "Export" } },
  ];
  herdr.exec = (_, args, opts) => {
    const stdout = args.at(-1) === "--git-common-dir" ? "/w/main/.git" : opts.cwd;
    return { code: 0, stdout, stderr: "" };
  };
  const v = new Spaces();
  v.init({}, cx());
  const one = { id: "box/one", terminal: "box/t1", issue: "app-1", title: "Export", roles: ["lead", "judge"] };
  const two = { id: "box/two", terminal: "box/t2", issue: "app-2", title: "", roles: ["lead"] };
  const shared = () => herdr.shared["bercail.desks"];
  v.render();
  expect(shared()).toEqual([
    { name: "box · one", repo: null, desks: [one] },
    { name: "box · two", repo: null, desks: [two] },
  ]);
  timer(250)(cx());
  await tick();
  expect(text(v.render())).toEqual([]);
  const groups = shared();
  expect(groups).toEqual([{ name: "box · main", repo: JSON.stringify(["box", "/w/main/.git"]), desks: [one, two] }]);
  v.render();
  expect(shared()).toBe(groups);
  expect(herdr.calls).toEqual([]);
  expect(herdr.execs.every(([cmd]) => cmd === "git")).toBe(true);
  const good = herdr.exec;
  herdr.exec = () => ({ code: 1, stdout: "", stderr: "busy" });
  now += 61000;
  timer(250)(cx());
  await tick();
  v.render();
  expect(shared().map((g: any) => g.repo)).toEqual([null, null]);
  let answer!: () => void;
  const asked = new Promise<void>((resolve) => (answer = resolve));
  herdr.exec = async (...args: any) => (await asked, (good as any)(...args));
  now += 3000;
  timer(250)(cx());
  await tick();
  v.render();
  expect(
    shared().map((g: any) => g.repo),
    "still unknown while Git is asked again",
  ).toEqual([null, null]);
  herdr.exec = good;
  answer();
  await tick();
  v.render();
  expect(shared()).toEqual(groups);
  herdr.terminals = [];
  v.render();
  expect(shared()).toEqual([]);
});

it("Other spaces keeps unassigned leads in a worktree and in a main checkout after cd", () => {
  herdr.spaces = [
    { ...S("s1", "Export_App", "/w/app.one"), active: true },
    S("worktree", "Scratch", "/w/app.two"),
    S("main", "Main", "/w/app"),
  ];
  herdr.panes = [{ tab: "tab-main", terminal: "shell", cwd: "/w/app.two" }];
  herdr.terminals = [DESK("t1", "s1", "done", "app-1"), DESK("t2", "worktree", "idle"), DESK("t3", "main", "working")];
  const v = new Spaces();
  v.init({}, cx());
  const tree = v.render();
  expect(text(tree)).toContain("Other spaces");
  for (const id of ["worktree", "main"]) {
    expect(views(`space-${id}`)(tree)).toBeTruthy();
    expect(views(`desk-${id}`)(tree)).toBeUndefined();
  }
});

it("one desk state comes only from its live lead and direct bstack children in that space", () => {
  herdr.spaces = [{ ...S("s1", "Export_App"), active: true }];
  herdr.focused = { space: "s1" };
  const lead = DESK("t1", "s1", "done");
  Object.assign(lead.labels, { "bercail.issue": "app-1", "bercail.issue_title": "Export" });
  const helper = (role: string, parent = "t1", space = "s1") => ({
    ...DESK(`${role}-${parent}-${space}`, space, "error"),
    parent,
    labels: { "bercail.role": role, "bercail.space": space },
  });
  const builder = helper("bstack-builder-gpt");
  herdr.terminals = [
    lead,
    builder,
    helper("bstack-judge", builder.address),
    helper("bstack-judge", "t1", "s2"),
    helper("shell"),
    { ...helper("bstack-judge"), address: "box/child" },
    { ...helper("bstack-judge"), state: "exited" },
  ];
  const v = new Spaces();
  v.init({}, cx());
  const row = () => views("desk-s1")(v.render());
  for (const [status, state] of [
    ["error", "blocked"],
    ["blocked", "blocked"],
    ["working", "working"],
    ["idle", "done"],
  ]) {
    builder.status = status;
    expect(text(row())).toEqual(["app-1: Export", state, "Export_App · lead · builder"]);
  }
  lead.status = "idle";
  expect(text(row())).toContain("idle");
  herdr.terminals = [{ ...lead, status: undefined }];
  expect(text(row())).toEqual(["app-1: Export", "Export_App · lead"]);
  row().on.on_click();
  expect(herdr.calls).toEqual([["bercail-desk.visit:s1:t1", undefined]]);
});

it("a space's avatar is its leading emoji, whole, else its first letter", async () => {
  herdr.terminals = [DESK("t1", "s4", "idle", "app-3")];
  herdr.spaces = [
    S("s0", "🚀 deploy"),
    S("s1", "👍🏽 ok"),
    S("s2", "🇨🇦 flag"),
    S("s3", "work"),
    { ...S("s4", "desk"), active: true },
  ];
  const v = new Spaces();
  v.init({}, cx());
  const shown = text(v.render());
  for (const avatar of ["🚀", "👍🏽", "🇨🇦", "W"])
    expect(shown, `no avatar ${avatar}: ${JSON.stringify(shown)}`).toContain(avatar);
});

it("active space is revealed on selection and list resize but unchanged renders keep scroll position", async () => {
  herdr.spaces = [{ ...S("s1", "one"), active: true }, S("s2", "two")];
  const v = new Spaces();
  v.init({}, cx());
  const list = () => all(v.render()).find((e) => e.styles.track_scroll);
  let shown = list();
  expect(shown, "spaces list does not track a ScrollHandle").toBeTruthy();
  expect(shown.styles.track_scroll[0].revealed, "initial active row").toEqual([1]);
  list();
  expect(shown.styles.track_scroll[0].revealed, "unchanged render leaves scrolling alone").toEqual([1]);
  herdr.spaces[0].active = false;
  herdr.spaces[1].active = true;
  shown = list();
  expect(shown.styles.track_scroll[0].revealed, "new active row").toEqual([1, 3]);
  expect(shown.on.on_size_change, "list resize does not reveal the active row").toBeTruthy();
  shown.on.on_size_change({ width: 100, height: 30 }, cx());
  expect(shown.styles.track_scroll[0].revealed, "resize reveals active row again").toEqual([1, 3, 3]);
  expect(viewCalls(), "reveal never selects, focuses or switches views").toEqual([]);
});

it("Other spaces includes machine headers and login notes and skips folded or rebuilt rows in wide and rail layouts", async () => {
  herdr.spaces = [
    { ...S("s1", "desk"), active: true },
    S("local", "home"),
    { ...S("box/one", "one"), machine: "box" },
    { ...S("box/two", "two"), machine: "box" },
  ];
  herdr.machineList = [{ name: "box", state: "needs_login" }];
  const v = new Spaces();
  v.init({}, cx());
  await tick();
  const pos = () =>
    all(v.render())
      .find((e) => e.styles.track_scroll)
      .kids.findIndex((k: any) => views("space-box/two")(k));
  expect(pos(), "desk, Other spaces, local header/row, box header/login note, box rows").toEqual(8);
  const clickHeader = (id: string) => views(`machine-${id}`)(v.render()).on.on_click({}, cx());
  clickHeader("local");
  expect(pos(), "folded local group loses its row").toEqual(7);
  clickHeader("box");
  expect(pos(), "folded machine has no rows").toEqual(-1);
  clickHeader("box");
  herdr.layout.children.find((n: any) => n.id === "sidebar").size = { px: 44 };
  expect(pos(), "rail has no login guidance and local remains folded").toEqual(6);
  herdr.layout.children.find((n: any) => n.id === "sidebar").size = { px: 268 };
  herdr.machineList.unshift({ name: "a", state: "unreachable", why: 'a different core answers there ("new")' });
  // The scheduled machine-list read supplies the changed snapshot.
  timer(15000)(cx());
  await tick();
  expect(pos(), "rebuilt machine contributes only its header before box").toEqual(8);
  expect(viewCalls(), "reveal and folding never switch views").toEqual([]);
});

it("logout warning opens the machine fix dialog without folding or switching views", async () => {
  herdr.spaces = [
    { ...S("s1", "desk"), active: true },
    { ...S("box/one", "one"), machine: "box" },
  ];
  herdr.machineList = [{ name: "box", state: "connected", keeps_running_after_logout: false }];
  const v = new Spaces();
  v.init({}, cx());
  await tick();
  const warning = views("machine-logout-box")(v.render());
  expect(warning, "machine whose agents stop on logout has no warning").toBeTruthy();
  expect(warning.styles.tooltip[0], "warning explains the risk").toEqual(
    "Agents stop when you disconnect. Click for the fix.",
  );
  let stopped = false;
  warning.on.on_click(
    {},
    {
      stop_propagation: () => {
        stopped = true;
      },
    },
  );
  expect(stopped, "warning click does not reach the fold handler").toEqual(true);
  expect(herdr.calls, "only opens the fix dialog").toEqual([
    ["openOverlay", { mod: "machine-add", kind: "dialog", width: 560 }],
  ]);
  expect([...v.folded], "warning leaves group unfolded").toEqual([]);
});

it("closing the last space prunes its git cache and cancels its watch without rearming it", async () => {
  herdr.spaces = [S("s0", "app", "/w/app")];
  herdr.exec = async (_cmd, args) => {
    const out = ({ "--show-toplevel": "/w/app", "--git-common-dir": "/w/app/.git" } as Record<string, string>)[
      args.at(-1)!
    ];
    return {
      code: 0,
      stdout: out ? `${out}\n` : args[0] === "symbolic-ref" ? "refs/heads/main\n" : "0 0\n",
      stderr: "",
    };
  };
  const v = new Spaces();
  v.init({}, cx());
  const poll = timer(250);
  poll(cx());
  for (let i = 0; i < 100 && (v.refreshing || i < 2); i++) await tick();
  expect(
    herdr.watches?.map((w: any) => w.path),
    "local git is watched",
  ).toEqual(["/w/app/.git"]);
  const key = JSON.stringify([null, "/w/app"]);
  // A transient refusal leaves retry state for this same place before it disappears.
  herdr.exec = async () => ({ code: 5, stdout: "", stderr: "busy" });
  now = NOW + 61000;
  poll(cx());
  for (let i = 0; i < 100 && (v.refreshing || i < 2); i++) await tick();
  expect(v.tries[key], "transient failure records a retry").toEqual(1);
  herdr.spaces = [];
  poll(cx());
  await tick();
  expect(Object.keys(v.git), "closed space leaves no git cache").toEqual([]);
  expect(Object.keys(v.checked), "closed space leaves no checked time").toEqual([]);
  expect([...v.unsure], "closed space leaves no unsure key").toEqual([]);
  expect(Object.keys(v.tries), "closed space leaves no retry count").toEqual([]);
  expect(herdr.watches[0].pending.canceled, "unused watch canceled").toEqual(true);
  expect(herdr.watches, "canceled watch does not rearm").toHaveLength(1);
});
