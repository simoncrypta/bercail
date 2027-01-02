// bercail desk: one sticky agent per space, shown in the layout's agent column.
//
// The desk agent is an hc terminal started as a sub-agent of the space's Shell
// terminal, so it belongs to the space without a pane in any tab. It carries
// labels bercail.role=agent and bercail.space=<space id>, and runs
// bercail-desk-agent: bstack's Pi lead. Each desk shows in a terminal block of
// its own in the layout's `agent-stack`, `desk-<address>` (an agent block can't
// take the keyboard from a command, and agent.focus moves it to the parent pane).
// A sibling picked in the header uses the same stack until the lead is picked,
// the sibling exits or the space changes.
//
// A space shown without a desk gets one, once per app session: an agent the
// person quit stays quit until Ctrl+Shift+A. A space on a repo's main checkout
// stays a plain shell. Ctrl+Shift+A there starts an explore session: the same
// agent, labelled bercail.role=explore, which bercail never counts as a desk.
//
// props.role: "header" (default) runs the logic and takes key commands;
// "empty" is the placeholder shown in the agent column when the space has no desk;
// "keys" sits in the Shep column, so it is the copy that gets the keys in the Shep view.
// Its keys go to bercail-shep, which shows the space view and replays them to the header.
//
// Space keys go by the sidebar's order (Herdr's spaces mod): spaces in order, this
// computer's first and then each machine's, a linked worktree's space nested under the
// space made in its repo's main checkout, else the first there now. space-next/prev
// walk the spaces that aren't nested; subspace-next/prev walk the current repo's (main
// checkout and worktrees).
//
// Across machines: a desk in a space on another machine runs there (hc run --on), its
// labels naming that machine's ids, and git and gh for a space run on its machine. The
// notifier and the routine loop run on the backend ([herdr] backend in config.toml), or here without one.
//
// Focus follows the mouse ([layout] focus_follows_mouse): a desk is a terminal block,
// which has no pointer hook and no pane header, so the header watches every pointer
// move in the window (followDesk).
import { View, div } from "gpui-kit";
import { ScrollHandle, h_flex, v_flex } from "gpui-base";
import {
  agents,
  checking,
  exec,
  focused,
  home,
  layout,
  nextCommand,
  notify,
  panes,
  props,
  readTextFile,
  run,
  settings,
  spaces,
  terminals,
  theme,
  window as appWindow,
} from "herdr";

const CONFIG = "/.config/bercail/config.toml";
// How long a change this copy sent to the agent column may stay unapplied before it is sent again.
const RETRY_MS = 5000;

// herdr-core runs a program with the login shell's PATH, which may lack ~/.local/bin
// and mise's shims (bercail puts them in ~/.bashrc or ~/.zshrc): env -S puts them
// first on that machine, as bash -lc once did, with no shell.
export const ON_PATH = ["/usr/bin/env", "-S", "PATH=${HOME}/.local/bin:${HOME}/.local/share/mise/shims:${PATH}"];
const launchers = new Map();

// ARGV on machine ON (null: here) through hc exec: in the core's environment, which
// the terminals hc run starts get too. Herdr's own exec here has the app's, which may
// differ. hc passes the program's output and exit code through.
export function coreExec(argv, on = null, timeout = 30000) {
  const secs = String(Math.ceil(timeout / 1000));
  return exec("hc", ["exec", ...(on ? ["--on", on] : []), "--timeout", secs, "--", ...argv], {
    timeout: timeout + 5000,
  });
}

// hc's own error ({kind, message}) when coreExec could not start ARGV or reach ON, else null.
export function hcError(r) {
  try {
    return (r.code !== 0 && JSON.parse(r.stderr).error) || null;
  } catch {
    return null;
  }
}

// How to start bercail on a machine (null: here), asked once it is found: its argv,
// or null when it is not there. Rejects with hc's error when the machine can't be asked.
export function bercailArgv(on = null) {
  if (!launchers.has(on)) {
    const found = (async () => {
      const bare = hcError(await coreExec(["bercail", "version"], on));
      if (!bare) return ["bercail"];
      if (bare.kind !== "spawn_failed") throw new Error(bare.message);
      const r = await coreExec([...ON_PATH, "bercail", "version"], on);
      const viaEnv = hcError(r);
      if (viaEnv && viaEnv.kind !== "spawn_failed") throw new Error(viaEnv.message);
      // No env (Windows), env failing (125), or no bercail it can run (126, 127).
      return !viaEnv && r.code < 125 ? [...ON_PATH, "bercail"] : null;
    })();
    launchers.set(on, found);
    // A miss, or a machine that did not answer, is asked again next time.
    found.then((argv) => argv || launchers.delete(on)).catch(() => launchers.delete(on));
  }
  return launchers.get(on);
}

// [herdr] backend in this computer's config.toml: the Herdr machine bercail runs on
// (a name from `hc machine ls`), or null for this computer.
export function backendOf(text) {
  let section = "";
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    const sec = line.match(/^\[(.+)\]$/);
    if (sec) section = sec[1].trim();
    const kv = section === "herdr" && line.match(/^backend\s*=\s*"([^"]*)"$/);
    if (kv) return kv[1] || null;
  }
  return null;
}

// Ids across machines: a terminal on box is box/t3 here, and the labels written there
// name ids as box does (sp1 there is box/sp1 here). Only that machine's prefix is stripped.
export const machineOf = (address) => (address?.includes("/") ? address.slice(0, address.indexOf("/")) : null);
export const qualify = (raw, machine) => (machine && raw ? `${machine}/${raw}` : raw);
export const strip = (id, machine) => (machine && id?.startsWith(`${machine}/`) ? id.slice(machine.length + 1) : id);

// The space a desk's bercail.space label names, as this client's spaces() name it.
const deskSpace = (t) => qualify(t.labels?.["bercail.space"], machineOf(t.address));

function findNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const c of node.children ?? []) {
    const hit = findNode(c, id);
    if (hit) return hit;
  }
  return null;
}

// Herdr has saved this layout with the "panel" column gone and panel-body in its
// place (its one single-child column; the single-child stacks stayed), and the tab
// bar's Files/Changes buttons show and hide "panel". Put it back, as the stack
// bercail ships now.
function restorePanel(tree) {
  if (findNode(tree, "panel")) return false;
  const work = findNode(tree, "sheet") ?? findNode(tree, "work-body");
  const i = work?.children?.findIndex((c) => c.id === "panel-body") ?? -1;
  if (i < 0) return false;
  const { size, hidden, ...body } = work.children[i];
  work.children[i] = {
    id: "panel",
    type: "stack",
    children: [body],
    active: "panel-body",
    size: { px: Math.max(280, size?.px ?? 0) }, // the collapsed copy kept no min
    min: 280,
    max: 900,
    ...(hidden && { hidden }),
  };
  return true;
}

// config.toml's key lines as bercail's TOML reader (lib/toml.sh) sees them: [table, line],
// the line without its comment. A value that opens a """ or ''' string runs to its closing
// delimiter: the lines between are text, and whatever follows the delimiter is dropped.
// Line ends may be CRLF. Table and key names are read bare, as `bercail config set` writes them.
export function tomlLines(text) {
  const out = [];
  let table = "";
  let ml = "";
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    if (ml) {
      if (raw.includes(ml)) ml = "";
      continue;
    }
    const open = raw.match(/^\s*(?:"[^"]*"|'[^']*'|[\w-]+)\s*=\s*('''|""")(.*)$/);
    if (open && !open[2].includes(open[1])) {
      ml = open[1];
      continue;
    }
    const line = raw.replace(/"(?:[^"\\]|\\.)*"|'[^']*'|#.*$/g, (m) => (m[0] === "#" ? "" : m)).trim();
    const sec = line.match(/^\[(.+)\]$/);
    if (sec) table = sec[1].trim();
    else if (line) out.push([table, line]);
  }
  return out;
}

// The keys bercail needs from config.toml: [layout] review, auto_review and focus_follows_mouse.
export function readConfig(text) {
  const cfg = { review: "tuicr", autoReview: true, follow: false };
  for (const [table, line] of tomlLines(text)) {
    const kv = line.match(/^(\w+)\s*=\s*(.+)$/);
    if (table !== "layout" || !kv) continue;
    const value = kv[2].trim().replace(/^"(.*)"$/, "$1");
    if (kv[1] === "review" && value) cfg.review = value === "hunk" ? "hunk diff" : value;
    if (kv[1] === "auto_review") cfg.autoReview = value !== "false";
    if (kv[1] === "focus_follows_mouse") cfg.follow = kv[2].trim() === "true";
  }
  return cfg;
}

// Where pointer move `e`, seen by a header block's on_window_mouse_move, went: "enter"
// when it moved into the column below that header (above `bottom`), the terminal block
// under it, "in" when it moved within it, else "". `last` holds the last position, so a
// still pointer (a layout change under it) moves no keyboard. Only a move while Herdr is
// the active window and no button is held counts.
export function overBlock(e, last, bottom = Infinity) {
  const p = e.position,
    b = e.bounds,
    at = `${p.x},${p.y}`;
  if (last.at === at) return "";
  last.at = at;
  const inside = p.x >= b.x && p.x < b.x + b.width && p.y >= b.y + b.height && p.y < bottom;
  const was = last.inside;
  last.inside = inside;
  if (!inside || e.pressed_button || !window.is_window_active()) return "";
  return was ? "in" : "enter";
}

// The space's agent: its desk, or the explore session of a main checkout's space.
function deskFor(spaceId) {
  return (
    terminals().find(
      (t) =>
        t.state === "live" && ["agent", "explore"].includes(t.labels?.["bercail.role"]) && deskSpace(t) === spaceId,
    ) ?? null
  );
}

// bercail sibling copies the space label and runs under the lead. A shared space
// or folder alone doesn't make a terminal one of this desk's agents.
const siblingRole = (t) => /^bstack-(builder|judge|autopilot)(?:-|$)/.exec(t.labels?.["bercail.role"])?.[1];

function deskTeam(lead) {
  if (!lead) return [];
  if (lead.labels["bercail.role"] !== "agent") return [lead];
  const space = deskSpace(lead);
  return [
    lead,
    ...terminals().filter(
      (t) => t.state === "live" && t.parent === lead.address && deskSpace(t) === space && siblingRole(t),
    ),
  ];
}

// The space a terminal belongs to: a desk by its label, else the tab of its pane,
// else its parent's (sub-agents have no pane).
function spaceOfTerminal(address) {
  const seen = new Set();
  let t = terminals().find((x) => x.address === address);
  while (t && !seen.has(t.address)) {
    seen.add(t.address);
    const label = deskSpace(t);
    if (label) return spaces().find((s) => s.id === label) ?? null;
    const tab = panes().find((p) => p.terminal === t.address)?.tab;
    if (tab) return spaces().find((s) => s.tabs.some((x) => x.id === tab)) ?? null;
    t = terminals().find((x) => x.address === t.parent);
  }
  return null;
}

// Someone else's PR on this checkout (on machine `on`): its number, for `tuicr pr`.
async function foreignPr(folder, on) {
  try {
    const pr = await exec("gh", ["pr", "view", "--json", "number,author"], { cwd: folder, on });
    if (pr.code !== 0) return null;
    const { number, author } = JSON.parse(pr.stdout);
    const me = await exec("gh", ["api", "user", "--jq", ".login"], { cwd: folder, on });
    if (me.code !== 0 || !me.stdout.trim() || author?.login === me.stdout.trim()) return null;
    return number ?? null;
  } catch {
    return null;
  }
}

// What Review runs. `review = "tuicr"`: own work is the uncommitted tree, watched
// (agents stage and never commit unreviewed work); someone else's PR is `tuicr pr N`.
// Any other `review` is run as written.
async function reviewArgv(review, folder, on) {
  const argv = review.split(/\s+/).filter(Boolean);
  if (argv[0] !== "tuicr") return argv;
  if (argv.length === 1) {
    const pr = await foreignPr(folder, on);
    argv.push(...(pr ? ["pr", String(pr)] : ["-w"]));
  }
  if (!argv.includes("--no-update-check")) argv.push("--no-update-check");
  return argv;
}

// Where a space is now: its first terminal's live folder, else where it was made.
function placeOf(space, ps) {
  const tabs = new Set((space.tabs ?? []).map((t) => t.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || space.folder;
}

// rows: { id, machine, folder, git: { repo, top, linked } | null } in spaces() order. Returns
// them in the sidebar's order, each with `parent`: the space it is nested under, or null.
export function sidebarOrder(rows) {
  const machines = [...new Set(rows.map((r) => r.machine ?? null))].sort((a, b) =>
    a === null ? -1 : b === null ? 1 : a.localeCompare(b),
  );
  const out = [];
  for (const m of machines) {
    const list = rows.filter((r) => (r.machine ?? null) === m);
    // repo -> { id, rank }: its main checkout's first space made at its top, else below it,
    // else the first there now
    const main = new Map();
    for (const r of list) {
      if (!r.git || r.git.linked) continue;
      const rank = r.folder === r.git.top ? 2 : r.folder?.startsWith(`${r.git.top}/`) ? 1 : 0;
      if (!main.has(r.git.repo) || rank > main.get(r.git.repo).rank) main.set(r.git.repo, { id: r.id, rank });
    }
    for (const r of list) {
      if (r.git?.linked && main.has(r.git.repo)) continue;
      out.push({ ...r, parent: null });
      if (!r.git || main.get(r.git.repo)?.id !== r.id) continue;
      for (const k of list) if (k.git?.linked && k.git.repo === r.git.repo) out.push({ ...k, parent: r.id });
    }
  }
  return out;
}

const wrap = (list, i) => list[(i + list.length) % list.length];

// The top-level space dir (1 or -1) away from current's (its parent's, when nested).
export function stepSpace(order, current, dir) {
  const tops = order.filter((r) => !r.parent);
  if (!tops.length) return null;
  const at = order.find((r) => r.id === current);
  const i = tops.findIndex((r) => r.id === (at?.parent ?? current));
  return (i < 0 ? tops[dir > 0 ? 0 : tops.length - 1] : wrap(tops, i + dir)).id;
}

// The space dir away from current among its repo's spaces, in sidebar order; null outside a repo.
export function stepSubspace(order, current, dir) {
  const at = order.find((r) => r.id === current);
  if (!at?.git) return null;
  const same = order.filter((r) => (r.machine ?? null) === (at.machine ?? null) && r.git?.repo === at.git.repo);
  return same.length > 1 ? wrap(same, same.indexOf(at) + dir).id : null;
}

// list: { address, space } in each space's own order. The agent dir away from current,
// spaces in sidebar order; from a terminal that isn't one, the first (dir 1) or last
// (dir -1) agent of the shown space or, if it has none, the next one that way.
export function stepAgent(order, list, current, space, dir) {
  const rank = new Map(order.map((r, i) => [r.id, i]));
  const all = list.filter((a) => rank.has(a.space)).sort((a, b) => rank.get(a.space) - rank.get(b.space));
  if (!all.length) return null;
  const i = all.findIndex((a) => a.address === current);
  if (i >= 0) return wrap(all, i + dir);
  const here = rank.get(space) ?? -1;
  return dir > 0
    ? (all.find((a) => rank.get(a.space) >= here) ?? all[0])
    : ([...all].reverse().find((a) => rank.get(a.space) <= here) ?? all[all.length - 1]);
}

// Hidden hc terminals kept running here, so they live as long as herdr-core, window
// open or not: the desk follower (`bercail notify run`), which feeds Shep's inbox, and
// the routines' scheduler (`bercail routine loop`, docs/routines.md). The loop's
// terminal is kept where that core resumes it (herdr-core 0.1.23 and later): it reports
// its resume, so Herdr brings it back after a reboot. An older core would bring back a
// bare shell under its name, which would pass for the loop.
const KEPT = [
  { name: "bercail-notify", role: "notify", args: ["notify", "run"] },
  { name: "bercail-routines", role: "routines", args: ["routine", "loop"], keep: true },
];

// Whether the core on machine ON (null: this one) is herdr-core 0.1.23 or newer: hc server
// status names this one's version, hc machine ls the one ON's core said when it connected.
async function coreResumes(on) {
  let version;
  try {
    const r = await exec("hc", on ? ["machine", "ls", "--json"] : ["server", "status", "--json"]);
    const json = JSON.parse(r.stdout);
    version = on ? json.machines?.find((m) => m.name === on && m.state === "connected")?.version : json.version;
  } catch {
    return false;
  }
  const v = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(version ?? ""));
  if (!v) return false;
  const [major, minor, patch] = v.slice(1).map(Number);
  return major > 0 || minor > 1 || (minor === 1 && patch >= 23);
}

function shellOf(space) {
  const first = space?.tabs?.[0];
  if (!first) return null;
  return panes().find((p) => p.tab === first.id && p.terminal)?.terminal ?? null;
}

// Header selects the stack; its job child owns the keys. A new visit (even back
// to the same desk) invalidates the last one, but never frees its reader slot.
const jobs = new Map(); // per client: last ready tree seen and whether Shell was requested
let visit, jobFocus, reading;

function jobTarget(space) {
  const tab = space?.tabs[0];
  if (tab?.name !== "Shell") return;
  const ps = panes().filter((p) => p.tab === tab.id);
  const [p] = ps;
  if (ps.length !== 1 || p.program?.key !== "shell") return;
  const live = terminals().filter((t) => t.state === "live");
  const shell = live.find((t) => t.address === p.terminal);
  if (!shell?.pid || shell.foreground?.pid !== shell.pid) return;
  const leads = live.filter((t) => t.labels?.["bercail.role"] === "agent" && deskSpace(t) === space.id);
  const [lead] = leads;
  const issue = lead?.labels["bercail.issue"];
  if (leads.length !== 1 || !issue || lead.labels["bercail.shep"] === "bg" || lead.parent !== shell.address) return;
  const { address, cwd, status } = lead;
  const on = space.machine ?? null;
  if (!cwd || cwd !== space.folder || p.cwd !== cwd || machineOf(address) !== on) return;
  const id = JSON.stringify([on, space.id, issue]);
  const finished = status === "done" || status === "idle";
  const key = JSON.stringify([id, address, cwd, tab.id, p.pane, shell.pid, lead.turn, finished || status]);
  if (!jobs.has(id)) jobs.set(id, {});
  const job = jobs.get(id);
  const desk = strip(address, on);
  return { key, job, on, cwd, issue, finished, desk, space: strip(space.id, on), pane: p.pane, tab: tab.id };
}

function current(v) {
  if (!v || visit !== v || !appWindow()?.visible) return false;
  const f = focused(),
    tree = layout();
  return (
    f?.tab === v.tab &&
    !f.shown &&
    !findNode(tree, "work")?.hidden &&
    (!v.probe || !f.pane) &&
    findNode(tree, "job-stack")?.active === (v.probe ? "main" : "job") &&
    jobTarget(spaces().find((s) => s.id === f.space))?.key === v.key
  );
}

function reveal(v) {
  v.job.dismissed = true;
  // null: dismissed before ready. undefined: first probe must establish a baseline.
  if (v.finished && visit?.data?.overview !== null) v.job.tree = visit?.data?.overview?.tree || undefined;
  else v.job.tree ??= null;
  visit = null;
  run("layout.select", { stack: "job-stack", child: "main" });
  run("pane.focus", { pane: v.pane });
}

async function readJob(v, cx) {
  let data = null;
  try {
    if (!current(v)) return;
    // Use the read itself as the probe. The shared version lookup can outlive
    // a visit, and its PATH retry and transport grace don't share our deadline.
    const until = Date.now() + 5000;
    const git = await v.header.gitOf(v.cwd, v.on, 5000);
    if (git?.top !== v.cwd) return;
    const read = (prefix) => {
      const timeout = until - Date.now();
      if (timeout < 1000 || !current(v)) return;
      const machine = v.on ? ["--on", v.on] : [];
      const args = ["exec", ...machine, "--timeout", String(Math.floor(timeout / 1000)), "--", ...prefix];
      return exec("hc", [...args, "bercail", "desk", "job", v.desk], { timeout });
    };
    let r = await read([]);
    if (r && hcError(r)?.kind === "spawn_failed") r = await read(ON_PATH);
    if (r?.code !== 0 || !current(v)) return;
    const j = JSON.parse(r.stdout);
    if (j.desk !== v.desk || j.space !== v.space || j.issue !== v.issue) return;
    if (j.worktree === v.cwd && git.repo === `${j.repo}/.git` && j.title) data = j;
  } catch {
    // Transport and tracker errors can contain raw hc JSON. Show one retryable state.
  } finally {
    reading = false;
    if (current(v)) {
      v.data = data;
      const tree = v.finished && data?.overview?.tree;
      if (v.probe && tree && v.job.tree !== undefined && tree !== v.job.tree) {
        v.job.dismissed = false;
        v.probe = false;
        run("layout.select", { stack: "job-stack", child: "job" });
      } else if (v.probe) visit = null;
      if (tree) v.job.tree = tree;
    }
    if (current(visit)) cx.notify();
  }
}

export default class BercailDesk extends View {
  init(_props, cx) {
    this.role = props()?.role ?? "header";
    if (checking()) return;
    if (this.role === "job") {
      jobFocus = cx.focus_handle();
      this.scroll = ScrollHandle.new();
      return;
    }
    this.cfg = readConfig("");
    this.starting = {}; // space id -> true while hc run is in flight
    this.lastPane = null; // the pane the keyboard was last in, to come back from the desk
    this.git = {}; // [machine, folder] -> { at, git: { repo, linked } | null }
    this.hadDesk = new Set(); // space ids that had a desk or got one started: no auto-start again
    this.backend = null; // [herdr] backend: where the notifier and the routine loop run
    this.loaded = (async () => {
      try {
        const text = await readTextFile(home() + CONFIG);
        this.cfg = readConfig(text);
        this.backend = backendOf(text);
      } catch {
        /* defaults */
      }
    })();
    cx.spawn(async (cx) => {
      await this.loaded;
      cx.notify();
    });
    if (this.role === "keys") {
      // A command for a named terminal's space doesn't need the space view.
      cx.spawn(async () => {
        for (;;) {
          const c = await nextCommand();
          if (c.includes(":")) await this.command(c);
          else run(`bercail-shep.desk:${c}`);
        }
      });
      return;
    }
    if (this.role !== "header") return;
    this.scroll = ScrollHandle.new();
    // On a timer, not on render: an idle window doesn't render, and the follower
    // must come back after it exits.
    // A slow lookup can span a tick. Only one caller should start the helpers.
    let keeping = false;
    const keep = async () => {
      if (keeping) return;
      keeping = true;
      try {
        await this.loaded;
        await this.ensureKept();
      } finally {
        keeping = false;
      }
    };
    cx.spawn(keep);
    cx.timer.every(60000, keep);
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        await this.command(c);
        cx.notify();
      }
    });
  }

  space() {
    const id = focused()?.space;
    return spaces().find((s) => s.id === id) ?? null;
  }

  // "<command>" acts on the shown space; "<command>:<terminal>" (from an agent,
  // `herdr-app do bercail-desk.review:$HC_TERMINAL_ID`) on that terminal's space.
  async command(raw) {
    // A search pick names both the space and the exact desk. Unlike Ctrl+Shift+A,
    // it must never start a desk or focus a replacement while the view switches.
    if (raw.startsWith("visit:")) {
      const [, id, terminal] = raw.split(":");
      if (!spaces().some((s) => s.id === id)) {
        notify({ title: "bercail", body: "That space closed. Search again from Home.", level: "warning" });
        return;
      }
      if (terminal) this.hadDesk.add(id);
      if (terminal && deskFor(id)?.address === terminal) this.focusAgent({ address: terminal, space: id, desk: true });
      else run("space.select", { id });
      return;
    }
    const [c, address] = raw.split(":");
    const space = address ? spaceOfTerminal(address) : this.space();
    if (!space) {
      if (address) notify({ title: "bercail", body: `No space has terminal ${address}.`, level: "warning" });
      return;
    }
    const desk = deskFor(space.id);
    switch (c) {
      case "agent":
        if (desk) this.focusAgent({ address: desk.address, space: space.id, desk: true });
        else await this.start(space);
        break;
      case "review":
        await this.review(space, desk?.cwd ?? space.folder);
        break;
      case "close-review": {
        const tab = space.tabs.find((t) => t.name === "Review");
        if (tab) run("tab.close", { id: tab.id });
        break;
      }
      case "shell": {
        const target = jobTarget(space);
        run("tab.select", { index: 1 });
        if (target && findNode(layout(), "job-stack")) reveal(target);
        break;
      }
      case "job":
        this.selectJob(space, true);
        break;
      case "go-left":
      case "go-right":
      case "go-up":
      case "go-down":
        this.go(c.slice(3), this.sibling?.parent === desk?.address ? this.sibling : desk);
        break;
      case "space-next":
      case "space-prev":
      case "subspace-next":
      case "subspace-prev": {
        const step = c.startsWith("sub") ? stepSubspace : stepSpace;
        const id = step(await this.spaceOrder(), space.id, c.endsWith("next") ? 1 : -1);
        if (id && id !== space.id) run("space.select", { id });
        break;
      }
      case "agent-next":
      case "agent-prev": {
        const a = stepAgent(
          await this.spaceOrder(),
          this.agentList(),
          focused()?.terminal,
          space.id,
          c.endsWith("next") ? 1 : -1,
        );
        if (a) this.focusAgent(a);
        break;
      }
      case "files":
      case "changes": {
        // Toggle, as the tab bar's Files/Changes buttons do: the same key again hides the panel.
        const tree = layout();
        const panel = findNode(tree, "panel"),
          body = findNode(tree, "panel-body");
        if (panel && !panel.hidden && body?.active === c) {
          run("layout.hide", { id: "panel" });
          break;
        }
        run("layout.select", { stack: "panel-body", child: c });
        run("layout.show", { id: "panel" });
        break;
      }
    }
  }

  // The desk is a layout block, not a pane of the tab: pane.go neither reaches it nor
  // leaves it. Left from the leftmost pane goes to the desk, right from the desk back.
  // Up/down on the desk do nothing (they'd reach the agent as arrow keys otherwise).
  go(direction, desk) {
    const f = focused();
    if (current(visit)) {
      if (direction === "right") jobFocus?.focus();
      if (direction === "left" && desk) run("pane.focus", { terminal: desk.address });
      return;
    }
    const onDesk = desk && !f?.pane && f?.terminal === desk.address;
    if (onDesk) {
      if (direction !== "right") return;
      const tabPanes = panes().filter((p) => p.tab === f.tab && p.terminal);
      const back = tabPanes.find((p) => p.pane === this.lastPane) ?? tabPanes[0];
      if (back) run("pane.focus", { pane: back.pane });
      return;
    }
    const before = f?.pane;
    run("pane.go", { direction });
    if (direction === "left" && desk && focused()?.pane === before) run("pane.focus", { terminal: desk.address });
  }

  // The checkout folder `cwd` on machine `on` is in, or null; git asked again after 10s.
  async gitOf(cwd, on, timeout = 30000) {
    const now = Date.now();
    const key = JSON.stringify([on, cwd]);
    if (!(now - (this.git[key]?.at ?? 0) < 10000)) {
      let git = null;
      try {
        const r = await exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], {
          cwd,
          on,
          timeout,
        });
        const [top, repo] = r.stdout.trim().split("\n");
        if (r.code === 0 && top && repo) git = { repo, top, linked: repo !== `${top}/.git` };
      } catch {
        /* no folder, or its machine is away: not a repo for now */
      }
      this.git[key] = { at: now, git };
    }
    return this.git[key].git;
  }

  // The spaces in sidebar order (see sidebarOrder).
  async spaceOrder() {
    const ps = panes();
    const rows = await Promise.all(
      spaces().map(async (s) => {
        const on = s.machine ?? null;
        return { id: s.id, machine: on, folder: s.folder, git: await this.gitOf(placeOf(s, ps), on) };
      }),
    );
    return sidebarOrder(rows);
  }

  // Every space's desk first, then the agents list's agents (Herdr's order: tab, pane).
  agentList() {
    const out = [];
    for (const s of spaces()) {
      const desk = deskFor(s.id);
      if (desk) out.push({ address: desk.address, space: s.id, desk: true });
    }
    for (const a of agents())
      if (!out.some((o) => o.address === a.address)) out.push({ address: a.address, space: a.space });
    return out;
  }

  // agent.focus would put the keyboard on a desk's parent pane (the Shell): a desk is
  // shown in its space's agent block and focused there.
  focusAgent(a) {
    if (!a.desk) {
      run("agent.focus", { terminal: a.address });
      return;
    }
    if (focused()?.space !== a.space) run("space.select", { id: a.space });
    // Only a first visit needs to mount the lead. Leave unrelated adds and prunes to render.
    if (!findNode(layout(), `desk-${a.address}`)) {
      this.sibling = null;
      const { mountSent } = this.sync(spaces().find((s) => s.id === a.space));
      // layout() still sees the old tree. Queue focus behind this mount, never its retry.
      if (mountSent === a.address) return run("pane.focus", { terminal: a.address });
    }
    this.focusBlock(a.space, a.address);
  }

  // A layout.set can be lost. Never select a pending block or save focus for a retry.
  focusBlock(space, address) {
    const lead = deskFor(space);
    const target = deskTeam(lead).find((m) => m.address === address);
    const stack = findNode(layout(), "agent-stack");
    const child = `desk-${address}`;
    if (!target || !stack?.children?.some((c) => c.id === child && c.content?.terminal === address)) {
      notify({ title: "bercail", body: "Agent not ready. Try again.", level: "warning" });
      return false;
    }
    this.sibling = target === lead ? null : target;
    if (stack.active !== child) run("layout.select", { stack: "agent-stack", child });
    run("pane.focus", { terminal: address });
    return true;
  }

  // The desk agent, a sub-agent of the space's Shell: `bercail desk agent` on the
  // space's machine, which starts bercail-desk-agent there; without bercail (the
  // layout on its own), plain pi. On a main checkout it is an explore session, and
  // auto (the space was only shown) starts nothing.
  async start(space, auto = false) {
    if (this.starting[space.id]) return;
    // One desk per space: a second would never show (deskFor picks the first).
    const desk = deskFor(space.id);
    if (desk) {
      notify({ title: "bercail", body: `This space's agent, ${desk.address}, is already running.`, level: "info" });
      return;
    }
    const shell = shellOf(space);
    if (!shell) {
      notify({ title: "bercail", body: "This space has no Shell terminal to start the agent from.", level: "warning" });
      return;
    }
    this.starting[space.id] = true;
    this.hadDesk.add(space.id);
    // On another machine: started there, under its Shell, labelled with its ids.
    const on = space.machine ?? null;
    try {
      const cwd = placeOf(space, panes());
      const onMain = async (folder) => (await this.gitOf(folder, on))?.linked === false;
      const explore = await onMain(cwd);
      // The Shell of a main checkout's space may have moved to another folder.
      if (auto && (explore || (await onMain(space.folder)))) return;
      const bercail = await bercailArgv(on);
      const argv = bercail ? [...bercail, "desk", "agent"] : ["pi"];
      const args = [
        "run",
        "--bg",
        "--json",
        "--keep",
        "--outlive-parent",
        "--no-notify",
        ...(on ? ["--on", on] : []),
        "--parent",
        strip(shell, on),
        "--cwd",
        cwd,
        "--label",
        `bercail.role=${explore ? "explore" : "agent"}`,
        "--label",
        `bercail.space=${strip(space.id, on)}`,
        "--",
        ...argv,
      ];
      // When installed, share handoff's lock on the original folder, not the Shell's live cwd.
      const helper = home() + "/.config/worktrunk/herdr-layout.sh";
      const start = 'source "$1" && _wt_herdr_locked "$2" bercail_run_desk "${@:3}"';
      const r =
        !on && !explore && (await readTextFile(helper)) !== null
          ? await exec("bash", ["-c", start, "desk", helper, space.folder || cwd, space.id, "keep", ...args])
          : await exec("hc", args);
      if (r.code !== 0) throw new Error(r.stderr || r.stdout);
      const first = space.tabs[0];
      if (first && !first.named) run("tab.rename", { id: first.id, name: "Shell" });
    } catch (e) {
      notify({ title: "bercail: agent did not start", body: String(e?.message ?? e), level: "error" });
    } finally {
      this.starting[space.id] = false;
    }
  }

  // Select the space's Review tab, or open the review tool in a new one. A live Review
  // is never restarted (tuicr's watch keeps it current). Quitting the tool leaves a
  // shell in the tab: that tab is replaced.
  async review(space, folder) {
    const shown = focused()?.space === space.id;
    const tab = space.tabs.find((t) => t.name === "Review");
    if (tab) {
      const live = panes().some((p) => p.tab === tab.id && p.terminal && p.program?.key !== "shell");
      if (live) {
        if (shown) run("tab.select", { id: tab.id });
        return;
      }
      run("tab.close", { id: tab.id, confirmed: true });
    }
    try {
      const on = space.machine ?? null;
      run("tab.new", { space: space.id, name: "Review", folder, argv: await reviewArgv(this.cfg.review, folder, on) });
    } catch (e) {
      notify({ title: "bercail: Review did not open", body: String(e?.message ?? e), level: "error" });
    }
  }

  // With a backend, the one there counts and a new one starts there: it follows the
  // desks where they run, whichever window is open.
  async ensureKept() {
    // bercailArgv caches successes only. A missing launcher or backend can come back.
    const bercail = await bercailArgv(this.backend).catch(() => null);
    if (!bercail) return;
    const here = (t) => machineOf(t.address) === (this.backend ?? null);
    for (const { name, role, args, keep } of KEPT) {
      if (terminals().some((t) => t.name === name && t.state === "live" && here(t))) continue;
      // Asked at each start: the core may have been updated since the window opened.
      const kept = keep && (await coreResumes(this.backend));
      exec("hc", [
        "run",
        "--bg",
        "--no-parent",
        "--no-notify",
        "--rm",
        ...(kept ? ["--keep"] : []),
        ...(this.backend ? ["--on", this.backend] : []),
        "--name",
        name,
        "--label",
        `bercail.role=${role}`,
        "--",
        ...bercail,
        ...args,
      ]).catch(() => {});
    }
  }

  // Runs on every render: Herdr re-renders on any live change.
  sync(space = this.space(), switching = false) {
    this.retry = false;
    if (!space || checking()) return { desk: null, team: [] };
    const lead = deskFor(space.id);
    const bar = findNode(layout(), "card-bar");
    const f = focused();
    if (f?.pane) this.lastPane = f.pane;
    if (lead) {
      this.hadDesk.add(space.id);
    } else if (
      !this.hadDesk.has(space.id) &&
      // A card visit must never replace a desk lost during the switch.
      (!bar || bar.hidden) &&
      !space.machine &&
      terminals().some((t) => t.address === shellOf(space) && t.state === "live")
    ) {
      // The desk starts on its own in a space shown without one. Only once the
      // core lists the space's Shell: before that, terminals() can't tell
      // whether the space already has a desk.
      this.start(space, true);
    }
    const team = deskTeam(lead);
    const desk = team.find((t) => t.address === this.sibling?.address) ?? lead;
    // A sibling that left reveals the lead without redirecting the keyboard.
    this.sibling = desk === lead ? null : desk;
    this.deskFocused = Boolean(desk && !f?.pane && f?.terminal === desk.address);

    let mountSent;
    // Give each team member a block in the agent column, `desk-<address>`, before
    // a click needs it. Switching spaces or members only selects the block, like
    // a tab. (One shared block repointed per space could show a desk blank until its
    // agent redrew.) The app drops a block when its terminal ends. A change to the
    // column that did not land (an add, a prune, or a block the app dropped for a live
    // desk) is sent again on a later wake-up while the column still differs: the same
    // change at most once per RETRY_MS, not on every render.
    // Only children that exist are selected, since a failed layout.select is a toast,
    // not a throw, and this runs on every render.
    try {
      const tree = layout();
      if (restorePanel(tree)) {
        if (switching) this.retry = true;
        else run("layout.set", { layout: tree });
      }
      const stack = findNode(tree, "agent-stack");
      if (stack) {
        const id = desk ? `desk-${desk.address}` : null;
        const kids = stack.children ?? [];
        const all = terminals();
        const live = new Set(all.filter((t) => t.state === "live").map((t) => t.address));
        // The shared block of older layouts, and blocks whose desk is not live: finished,
        // or gone from the core (once it has listed its terminals at all).
        const ended = (c) =>
          c.id === "agent" || (c.id.startsWith("desk-") && all.length > 0 && !live.has(c.content?.terminal));
        const shown = kids.some((c) => c.id === id);
        const children = kids.filter((c) => !ended(c));
        for (const { address } of team) {
          const block = `desk-${address}`;
          if (!children.some((c) => c.id === block))
            children.push({ id: block, type: "block", content: { terminal: address }, padding: [6, 6] });
        }
        const want = id ?? "empty";
        const change = children.length !== kids.length || children.some((c, i) => c !== kids[i]);
        this.retry ||= change; // render() wakes this copy to see whether it landed
        const goal = change && JSON.stringify([children.map((c) => c.id), want]);
        const now = Date.now();
        if (change && !switching && (goal !== this.lastSet?.goal || !(now - this.lastSet.at < RETRY_MS))) {
          this.lastSet = { goal, at: now };
          stack.children = children;
          stack.active = want; // set with the tree: a separate select can lose to the file
          run("layout.set", { layout: tree });
          if (!shown) mountSent = desk?.address;
        } else {
          const show = shown ? id : "empty";
          if (stack.active !== show && kids.some((c) => c.id === show))
            run("layout.select", { stack: "agent-stack", child: show });
        }
      }
    } catch {
      /* a layout without the agent column: show nothing extra */
    }

    return { desk, team, mountSent };
  }

  // A pointer move into the desk's block (the column below this header, down to the
  // window's edge) gives the desk the keyboard, as a click on it does; so does a move
  // within it while another pane has it. Only while the block shows that desk. Entering
  // also takes the keyboard back from a mod that took it (Herdr still reports the desk
  // focused then). A dialog keeps the keyboard while it is open.
  followDesk(e, desk) {
    if (!this.cfg.follow || !desk) return;
    const at = overBlock(e, (this.lastMove ??= {}));
    if (!at) return;
    if (findNode(layout(), "agent-stack")?.active !== `desk-${desk.address}`) return;
    if (at === "enter" || focused()?.terminal !== desk.address) run("pane.focus", { terminal: desk.address });
  }

  agentStrip(head, t, team, desk) {
    const space = deskSpace(desk);
    const at = team.indexOf(desk);
    if (this.stripIndex !== at) this.scroll.scroll_to_item(at);
    this.stripIndex = at;
    return head
      .px(4)
      .gap(2)
      .text_size(11)
      .overflow_x_scrollbar()
      .mode("hover")
      .track_scroll(this.scroll)
      .children(
        team.map((member, i) => {
          const { address, status } = member;
          const state = status === "error" ? "blocked" : status;
          return h_flex()
            .id(`agent-${address}`)
            .flex_none()
            .whitespace_nowrap()
            .items_center()
            .gap(4)
            .px(5)
            .py(3)
            .rounded(5)
            .border_1()
            .border_color(i === at ? t.accent : t.chrome)
            .when(i === at, (el) => el.underline())
            .hover((s) => s.bg(t.hover))
            .tooltip(member.name ?? address)
            .on_click((_e, cx) => {
              if (focused()?.space === space && this.focusBlock(space, address)) cx.notify();
            })
            .child(
              div()
                .font_semibold()
                .text_color(t.foreground)
                .child(i ? siblingRole(member) : "lead"),
            )
            .when(Boolean(state), (el) =>
              el.child(
                div()
                  .text_color(t[state] ?? t.dim)
                  .child(state),
              ),
            );
        }),
      );
  }

  selectJob(space, open = false, cx) {
    const tree = layout(),
      stack = findNode(tree, "job-stack");
    if (!stack || checking()) return;
    const f = focused();
    if (!appWindow()?.visible || findNode(tree, "work")?.hidden) {
      visit = null;
      if (!f?.pane) this.jobTab = null;
      return;
    }
    const v = jobTarget(space);
    const eligible = v && v.tab === f?.tab && !f.shown;
    if (open && !eligible) return notify({ title: "bercail", body: "No job is available on this tab.", level: "info" });
    if (open) v.job.dismissed = false;
    // Never cover a prompt in use when a command ends or a binding arrives late.
    const prompt = this.jobTab === f?.tab || (visit === undefined && f?.pane);
    const staying = prompt && !visit && stack.active === "main";
    this.jobTab = f?.tab;
    if (!eligible || (staying && !open)) visit = null;
    else if (v.job.dismissed) {
      // Check once on re-entry, with Pi still holding the keyboard. Keep Shell
      // visible until we know there's a new tree, and drop a late answer.
      if (f.pane || visit?.key !== v.key) visit = null;
      if (!prompt && !f.pane && v.finished && this.cfg.autoReview) visit = { ...v, header: this, probe: true };
    } else if (visit?.key !== v.key || visit.probe) visit = { ...v, header: this };
    const child = visit && !visit.probe ? "job" : "main";
    if (stack.active !== child) run("layout.select", { stack: stack.id, child });
    if (visit?.probe && !reading) {
      const pending = visit;
      reading = true;
      cx.spawn((cx) => readJob(pending, cx));
    }
  }

  jobView(cx, t) {
    const v = visit;
    if (v?.probe || !current(v)) return div();
    if (this.shown !== v) {
      this.shown = v;
      this.scroll.scroll_to_item(0);
      // GPUI permits focus only after layout. Don't take it back from Pi.
      if (focused()?.pane === v.pane)
        cx.timer.after(0, () => {
          if (current(v) && focused()?.pane === v.pane) jobFocus.focus();
        });
    }
    if (v.data === undefined && !reading) {
      reading = true;
      cx.spawn((cx) => readJob(v, cx));
    }
    const rows = [];
    const heights = (this.heights ??= []);
    // GPUI pages by child. A whole diagram as one child can trap PageDown.
    const row = (el, spaced = true) => {
      const i = rows.length;
      if (i && spaced) el.pt(12);
      rows.push(
        el
          .id(`job-${i}`)
          .flex_none()
          .on_size_change(({ height }) => (heights[i] = height / (settings().zoom || 1))),
      );
    };
    const line = (s, color = t.foreground, size = 15) => {
      const el = div().text_size(size).text_color(color).child(s);
      if (size !== 15) el.font_semibold();
      row(el);
    };
    const colors = { border: t.muted, edge: t.accent, edgeLabel: t.accent };
    // JetBrains Mono advances 0.6 em. Leave room for the scrollbar.
    const available = this.scroll.viewport_size().width - 16;
    const mono = (el, size = 13) =>
      el.font_family("JetBrains Mono").text_size(size).line_height(1.25).text_color(t.foreground);
    const chart = ({ source, width, art, transitions }) => {
      const size = Math.min(13, Math.floor(available / (width * 0.6)));
      const fits = art?.length && size >= 11;
      if (fits) {
        art.forEach(({ text, role }, i) => {
          row(
            mono(div(), size)
              .whitespace_nowrap()
              .text_color(colors[role] ?? t.foreground)
              .child(text || " "),
            !i,
          );
        });
      }
      const lines = fits ? transitions : source.split("\n");
      if (!lines?.length) return;
      let first = true;
      for (const s of lines) {
        for (const part of s.match(/.{1,120}/gu) ?? [" "]) {
          row(div().child(mono(div()).bg(t.chrome).px(6).child(part)), first);
          first = false;
        }
      }
    };
    const section = (name, text, blocks) => {
      line(name, t.accent, 13);
      let left = v.details ? Infinity : 280;
      // Older machines send only the original text. Don't cut through a fence.
      if (!blocks && !v.details) {
        const fence = text.search(/^[ \t]*`{3,}[ \t]*mermaid\s*$/im);
        if (fence >= 0) left = Math.min(left, fence);
      }
      for (const part of blocks ?? [text]) {
        if (typeof part !== "string") {
          left -= part.source.length + 15;
          if (left < 0) return line("Mermaid chart · d for Details", t.muted);
          chart(part);
          continue;
        }
        const excerpt = part.length > left ? `${part.slice(0, left)}…` : part;
        for (const chunk of excerpt.match(/.{1,300}(?:\s|$)|.{1,300}/gu) ?? []) if (chunk.trim()) line(chunk.trim());
        left -= part.length;
        if (left < 0) return;
      }
    };
    const j = v.data;
    if (!j) line(j === null ? "This desk’s job is unavailable. Press u to retry." : "Reading the job…");
    else {
      const overview = v.header.cfg.autoReview && v.finished && j.overview;
      const desc = overview?.description;
      line(desc?.title || j.title, t.foreground, 21);
      if (overview) {
        line("Ready for review", t.accent, 13);
        if (desc?.body) {
          const intro = desc.body.split(/^#+ +(?:tests?|validation|proof|how to test)\b/im, 1)[0];
          const paragraphs = intro
            .replace(/^#+ .*$/gm, "")
            .trim()
            .split(/\n{2,}/, 2);
          const summary = paragraphs.join(" ").replaceAll("\n", " ");
          section(v.details ? "Description and proof" : "What changed and why", v.details ? desc.body : summary);
        } else line(desc === "stale" ? "The description is for another version." : "No description for this change.");
        if (j.report && !overview.reportCurrent) line("Desk report unverified for this version.", t.muted);
      } else {
        const state = { working: "Working", blocked: "Blocked", error: "Blocked", idle: "Idle", done: "Done" }[j.state];
        line(`${state ?? "Status unknown"}   ·   Check Decisions`, t.muted);
      }
      if (!overview || v.details) section("Asked", j.request || "No request recorded", j.requestBlocks);
      if (!overview || v.details || !desc?.body) {
        let blocks = j.reportBlocks;
        let report = j.report || "None yet";
        if (overview && !v.details) {
          // Even a short unverified report can put its footer in the preview.
          report = (blocks?.filter((part) => typeof part === "string").join("") ?? report).replace(
            /^Desk-Choice:.*$/gm,
            "",
          );
          blocks = undefined;
        } else if (overview && !overview.reportCurrent)
          blocks = blocks?.map((part) => (typeof part === "string" ? part : { source: part.source }));
        section("Desk report", report, blocks);
      }
      const s = j.staged;
      const count = (n, unit) => `${n} ${unit}${n === 1 ? "" : "s"}`;
      const extra = s?.leftOut ? ` + ${s.leftOut} excluded` : "";
      const size = s ? `${count(s.files, "file")} · ${count(s.lines, "line")}${extra}` : "Count unavailable";
      if (overview && s?.split) {
        line(`Staged   ·   ${size}`, t.accent, 13);
        const { code, tests, docs, generated, other } = s.split;
        const groups = [`Code ${count(code.lines, "line")}`, `Tests ${tests.lines}`, `Docs ${docs.lines}`];
        if (generated.files) groups.push(`Generated ${generated.lines}`);
        if (other.files) groups.push(`Locks/binary ${other.lines}`);
        line(groups.join("  ·  "));
      } else section("Staged", size);
      if (overview && s) {
        const stakes = s.highStakes.length ? "High" : "Low";
        line(`${stakes} stakes   ·   LGTM ${s.review}   ·   Check Decisions`, t.muted);
      }
      if (overview?.unstaged) line("Unstaged changes aren’t counted here.", t.muted);
      if (s?.highStakes?.length) section("High stakes", s.highStakes.join(", "));
      if (!v.details && overview?.reportCurrent) {
        const diagram = j.reportBlocks?.find((part) => typeof part !== "string");
        if (diagram) chart(diagram);
        if (overview.choices?.length) {
          line("Desk choices", t.accent, 13);
          for (const { choice, cost } of overview.choices) line(`${choice}  ·  Cost: ${cost}`);
        }
      }
      if (overview && s?.readFirst?.length) {
        line("Read first", t.accent, 13);
        line(s.readFirst.map(({ path, lines }) => `${path} (${count(lines, "line")})`).join("   ·   "));
      }
      if (v.details) section("Source", j.url || j.issue);
    }
    const body = v_flex()
      .id("job-text")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .track_scroll(this.scroll)
      .on_size_change((_size, cx) => cx.notify());
    const keys = `r  Review     d  ${v.details ? "Summary" : "Details"}     u  Refresh     q  Shell`;
    return v_flex()
      .id("job-view")
      .size_full()
      .bg(t.background)
      .border_1()
      .border_color(jobFocus.is_focused() ? t.accent : t.border)
      .rounded(10)
      .p(18)
      .gap(12)
      .track_focus(jobFocus)
      .on_click(() => {
        if (current(v)) jobFocus.focus();
      })
      .on_key_down((e, cx) => {
        cx.stop_propagation();
        if (!jobFocus.is_focused() || !current(v) || e.is_held) return;
        const k = e.keystroke;
        if (k === "q") return reveal(v);
        if (k === "r") return cx.spawn(() => current(v) && v.header.command("review"));
        if (k === "u") visit = { ...v, data: undefined };
        if (k === "d") {
          v.details = !v.details;
          this.scroll.scroll_to_item(0);
        }
        if (k === "pageup" || k === "pagedown") {
          // Reveal the far row of the next page, keeping a little overlap.
          let y = this.scroll.offset().y + this.scroll.viewport_size().height * (k === "pageup" ? -0.85 : 1.85);
          let i = 0;
          while (i < rows.length - 1 && y > heights[i]) y -= heights[i++];
          this.scroll.scroll_to_item(i);
        }
        cx.notify();
      })
      .child(body.children(rows))
      .child(div().text_size(13).text_color(t.muted).child(keys));
  }

  render(cx) {
    if (this.role === "keys") {
      visit = null;
      return div();
    }
    if (this.role === "job") return this.jobView(cx, theme());
    const t = theme();
    if (this.role === "empty") {
      return v_flex()
        .size_full()
        .items_center()
        .justify_center()
        .gap(12)
        .bg(t.background)
        .text_color(t.muted)
        .text_size(13)
        .child("No agent in this space")
        .child(
          div()
            .id("start-agent")
            .px(14)
            .py(6)
            .rounded(6)
            .bg(t.solid)
            .text_color(t.solid_foreground)
            .hover((s) => s.opacity(0.85))
            .on_click((_e, cx) =>
              cx.spawn(async (cx) => {
                const sp = this.space();
                if (sp) await this.start(sp);
                cx.notify();
              }),
            )
            .child("Start the agent"),
        )
        .child(div().text_color(t.dim).text_size(12).child("Ctrl+Shift+A"));
    }
    // On a space switch sheet-tabs restores the panel. A layout.set from this
    // frame would write the previous panel back. Read the fresh tree on redraw.
    const space = this.space();
    const switching = this.renderedSpace !== undefined && this.renderedSpace !== space?.id;
    if (space) this.renderedSpace = space.id;
    const { desk, team } = this.sync(space, switching);
    this.selectJob(space, false, cx);
    if (this.retry && switching) cx.notify();
    // An idle window doesn't render: wake this copy when a change it sent is due again.
    else if (this.retry && !this.retryTimer) {
      this.retryTimer = cx.timer.after(RETRY_MS, (cx) => {
        this.retryTimer = null;
        cx.notify();
      });
    }
    const head = h_flex()
      .id("desk-head")
      .size_full()
      .items_center()
      .bg(t.chrome)
      .on_window_mouse_move((e) => this.followDesk(e, desk))
      .border_b_2()
      .border_color(this.deskFocused ? t.accent : t.chrome);
    if (team.length > 1) return this.agentStrip(head, t, team, desk);
    const info = desk ? agents().find((a) => a.address === desk.address) : null;
    const status = info?.status ?? desk?.status ?? null;
    const color = { working: t.working, blocked: t.blocked, done: t.done, idle: t.idle }[status] ?? t.dim;
    return head
      .px(12)
      .gap(8)
      .text_size(12.5)
      .text_color(t.muted)
      .child(div().size(7).rounded(4).bg(color))
      .child(
        div()
          .text_color(t.foreground)
          .font_semibold()
          .child(info?.program?.name ?? desk?.program?.name ?? (desk ? "agent" : "desk")),
      )
      .child(
        div()
          .flex_1()
          .truncate()
          .text_color(t.dim)
          .child(desk ? (info?.title ?? desk.title ?? "") : "Ctrl+Shift+A starts the agent"),
      )
      .when(Boolean(status), (el) => el.child(div().text_color(color).child(status)));
  }
}
