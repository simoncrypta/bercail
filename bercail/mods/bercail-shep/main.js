// Launch on Home. Ctrl+Shift+H opens Shep from Home and returns Home from Shep
// or a space. Hidden columns keep their terminals running. The sidebar sits
// right of Shep and left of the work column, and stays hidden on Home.
//
// Shep is one hc terminal, `bercail-shep` (label bercail.role=shep), not in any space.
// It is found again by its label, so the same session shows after a restart and no
// second one starts. It starts on its own once per app session; one the person quit
// stays quit until "Start Shep". The terminal runs `bercail shep run`: Shep on Pi.
// With a backend in config.toml ([herdr] backend, the Herdr machine bercail runs on),
// Shep is looked for and started there, and desks' labels name that machine's ids.
//
// props.role:
// - "nav" (default): always mounted for launch, Shep's block, focus and key commands.
// - "home": launch cards. "button": the sidebar's Home button.
// - "search": the desk, job and space dialog opened by bercail-shep.search.
// - "settings": the bercail side of Home's Settings dialog.
// - "header": the bar above Shep's terminal.
// - "empty": the placeholder in `shep-stack` while Shep isn't running.
// - "decisions": the Decisions panel left of Shep's terminal (`shep-decisions`, hidden
//   until the header's Decisions toggle shows it): Shep's pending questions as cards,
//   each with Shep's brief and a picker. Weighty cards start empty, the rest on Shep's
//   recommendation if there is one.
//   A two-way door counts down to its deadline; one that defaulted stays until the person
//   OKs it, or reverses it and Shep withdraws it. Close takes any card off but a landing one.
//   Ask again on a stale card tells Shep to refresh it and revise it; it answers nothing,
//   and the card says it is refreshing until Shep does.
// - "discuss": the bar of a Discuss dialog: a read-only Pi on a branch of the session
//   the question came from (`bercail shep discuss`). props.token is the question.
// - "routines": the Routines panel left of Shep's terminal (`shep-routines`, hidden until
//   the header's Routines toggle shows it): each [routine.<name>] with its schedule and
//   state, its last run and what it last found, and Ask Shep, which sends Shep the
//   person's words about one. It reads `bercail routine list --json` and runs nothing else.
//   Shep decides what the request becomes (SHEP.md, Routine requests).
// - "modal": the bar of an agent's terminal opened over either view (bercail-agents
//   opens it); props.terminal is the agent, props.back where the keyboard was.
import { View, div, image, svg } from "gpui-kit";
import { Input, InputState, ScrollHandle, h_flex, v_flex } from "gpui-base";
import {
  agents,
  closeOverlay,
  exec,
  focused,
  home,
  layout,
  machines,
  nextCommand,
  notify,
  openOverlay,
  panes,
  props,
  readTextFile,
  run,
  settings,
  shared,
  spaces,
  terminals,
  theme,
  watchFolder,
} from "herdr";

const NAME = "bercail-shep";
const ROLE = "shep";
const KEY = "Ctrl+Shift+H";
const CONFIG = "/.config/bercail/config.toml";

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

async function launcher(on) {
  const argv = await bercailArgv(on);
  if (!argv) throw new Error(`bercail is not installed${on ? ` on ${on}` : ""}`);
  return argv;
}

// bercail ARGS where it runs, in the core's environment. Rejects with hc's error.
async function bercail(args, { on, timeout }) {
  const r = await coreExec([...(await launcher(on)), ...args], on, timeout);
  const e = hcError(r);
  if (e) throw new Error(e.message);
  return r;
}

// Ids across machines: a terminal on box is box/t3 here, and the labels written there
// name ids as box does (sp1 there is box/sp1 here).
export const machineOf = (address) => (address?.includes("/") ? address.slice(0, address.indexOf("/")) : null);
export const qualify = (raw, machine) => (machine && raw ? `${machine}/${raw}` : raw);
// The Decisions panel reads Shep's question ledger through bercail. The person's pick
// (a click or a key in the panel) is recorded by `question answer`, which checks the
// question live first: a local record, not proof of who picked (docs/shep.md,
// "Answering"). Discuss runs `bercail shep discuss` in a dialog; closing it tells Shep.
const PANEL_ID = "shep-decisions";
// The Routines panel reads the routines, and Ask Shep writes the person's request into
// Shep's inbox, both through bercail where it runs (docs/routines.md).
const ROUTINES_ID = "shep-routines";
// The Routines list's item for the open Ask Shep field: its own item, so the list can scroll
// to the field itself and not to the top of a card taller than the list.
const FIELD = Symbol("Ask Shep field");
const ROUTINE_GAP = 8; // between the Routines list's items, in px: where the field starts follows
// The column left of Shep's terminal that holds both panels.
const SIDE_ID = "shep-side";
const DISCUSS_ROLE = "shep-discuss";
// The Decisions cards' gap and padding, in px: where a card and its prompt start follow from them.
const CARD_GAP = 8;
const CARD_PAD = 10;
const REPEAT_MS = 50; // a key pressed again this soon after its release is a repeat, not a person
const HOLD_MS = 300; // a key down this long is held: autorepeat starts later, a press ends sooner

export function find(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const c of node.children ?? []) {
    const hit = find(c, id);
    if (hit) return hit;
  }
  return null;
}

// Only the bercail layout has these views.
export function viewOf(tree) {
  const shep = find(tree, "shep");
  const home = find(tree, "home");
  if (!shep || !find(tree, "work")) return null;
  if (home && !home.hidden) return "home";
  return shep.hidden ? "space" : "shep";
}

// With a backend, only the Shep there; before the config is read, or without one, any.
export function shepTerminal(all = terminals(), backend = S.backend) {
  return (
    all.find(
      (t) =>
        t.state === "live" && t.labels?.["bercail.role"] === ROLE && (!backend || machineOf(t.address) === backend),
    ) ?? null
  );
}

// Gives the keyboard to Shep's terminal, when Shep is live.
function focusShep() {
  const shep = shepTerminal();
  if (shep) run("pane.focus", { terminal: shep.address });
}

function columns(tree, view) {
  const visible = { shep: view === "shep", work: view === "space" };
  // Pre-Home layouts only switch Shep and work. Their sidebar can be custom.
  if (!find(tree, "home")) return Object.entries(visible);
  return Object.entries({ home: view === "home", sidebar: view !== "home", ...visible });
}

function setView(view) {
  const tree = layout();
  for (const [id, show] of columns(tree, view)) {
    if (Boolean(find(tree, id).hidden) === show) run(show ? "layout.show" : "layout.hide", { id });
  }
}

// The view written into a tree, for a layout.set made before a setView has shown.
export function withView(tree, view) {
  for (const [id, show] of columns(tree, view)) find(tree, id).hidden = !show;
  return tree;
}

// Shep's block in `shep-stack`: `shep-<address>`, added once per terminal and kept,
// like a desk's. Returns the tree to layout.set (with the child to show), a child to
// select, or nothing. `added`: block ids already added, never added twice (the app
// drops a block whose terminal ends; adding it back could loop).
export function stackPlan(tree, shep, added) {
  const stack = find(tree, "shep-stack");
  if (!stack) return {};
  const id = shep ? `shep-${shep.address}` : null;
  const kids = stack.children ?? [];
  const stale = (c) => c.id !== "shep-empty" && c.id !== id;
  const add = Boolean(id) && !kids.some((c) => c.id === id) && !added.has(id);
  const want = id && (add || kids.some((c) => c.id === id)) ? id : "shep-empty";
  if (add || kids.some(stale)) {
    stack.children = kids.filter((c) => !stale(c));
    if (add) stack.children.push({ id, type: "block", content: { terminal: shep.address }, padding: [6, 6] });
    stack.active = want; // with the tree: a separate select can lose to the file
    return { set: tree, added: add ? id : null };
  }
  if (stack.active !== want && kids.some((c) => c.id === want)) return { select: want };
  return {};
}

// The strip can hide a live lead, and an overlay can focus a sibling outside the stack.
function deskShown(tree, address, space) {
  const stack = find(tree, "agent-stack");
  if (stack?.active !== `desk-${address}`) return false;
  const block = stack.children?.find((c) => c.id === stack.active);
  if (block?.content?.terminal !== address) return false;
  const t = terminals().find((t) => t.address === address);
  return t?.state === "live" && qualify(t.labels?.["bercail.space"], machineOf(address)) === space;
}

// Where the keyboard must go so it never types into a hidden terminal: in the Shep
// view, out of a (hidden) pane into Shep; coming back to the space view (`was`: the
// view at the last render), or still on Shep there, to where it was in the space
// (`back`: { pane } or { terminal } of its desk), else the shown tab's first pane.
// `ready`: Shep's block is in the layout (pane.focus fails before). Returns pane.focus
// args, or null.
export function focusPlan(view, was, f, shep, ready, back, ps, space) {
  // Home's focus handle holds the keys even if focused() still names the destination.
  if (view === "shep") return (was === "home" || f?.pane) && shep && ready ? { terminal: shep.address } : null;
  if (!f || view !== "space") return null;
  const onShep = Boolean(shep) && !f.pane && f.terminal === shep.address;
  if (was !== "home" && was !== "shep" && !onShep) return null;
  let to = null;
  if (back?.pane && ps.some((p) => p.pane === back.pane)) to = { pane: back.pane };
  else if (back?.terminal) to = { terminal: back.terminal };
  else if (onShep || was === "home") {
    const tab = space?.tabs.find((t) => t.active);
    const pane = ps.find((p) => p.tab === tab?.id && p.terminal) ?? ps.find((p) => p.tab === tab?.id);
    if (pane) to = { pane: pane.pane };
  }
  if (was === "home") return to;
  if (!to || (to.pane && to.pane === f.pane) || (to.terminal && !f.pane && to.terminal === f.terminal)) return null;
  return to;
}

// Shared by every copy: whether bercail is installed (and why a check could not tell),
// a start in flight, and the backend (undefined until config.toml is read).
const S = {
  found: null,
  checkError: null,
  check: null,
  starting: false,
  error: null,
  backend: undefined,
  config: null,
};

function readBackend() {
  S.config ??= readTextFile(home() + CONFIG)
    .catch(() => null)
    .then((text) => {
      S.backend = backendOf(text);
      F.follow = followsMouse(text);
    });
  return S.config;
}

// Focus follows the mouse ([layout] focus_follows_mouse): Shep is a terminal block, which
// has no pointer hook and no pane header, so the header watches every pointer move in the
// window (followShep). The Decisions and Routines panels left of Shep's block report where
// they end (edges: their right edge, by role), so the header knows where the block starts.
const F = { follow: false, edges: {} };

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

// [layout] focus_follows_mouse from config.toml's text: true only when it says true.
export function followsMouse(text) {
  return tomlLines(text).some(([table, line]) => table === "layout" && /^focus_follows_mouse\s*=\s*true$/.test(line));
}

// Where pointer move `e`, seen by a header block's on_window_mouse_move, went: "enter"
// when it moved into the column below that header (right of `left`), the terminal block
// under it, "in" when it moved within it, else "". `last` holds the last position, so a
// still pointer (a layout change under it) moves no keyboard. Only a move while Herdr is
// the active window and no button is held counts.
export function overBlock(e, last, left = -Infinity) {
  const p = e.position,
    b = e.bounds,
    at = `${p.x},${p.y}`;
  if (last.at === at) return "";
  last.at = at;
  const inside = p.x >= Math.max(b.x, left) && p.x < b.x + b.width && p.y >= b.y + b.height;
  const was = last.inside;
  last.inside = inside;
  if (!inside || e.pressed_button || !window.is_window_active()) return "";
  return was ? "in" : "enter";
}

// Shared by every copy: the last panel JSON, its error, the load in flight (and whether
// the ledger changed during it), and the copies waiting to redraw.
const D = { view: null, error: null, loading: null, again: false, waiters: [], note: null, done: null };
// One action per revision across panel copies, through the read that checks its result.
const records = new Map();
// Nav and the card can both ask for Discuss before its terminal shows up.
const openingDiscussions = new Set();
// A shared read can retire several cards with refused picks or failed inbox deliveries.
const failures = new Map();
// Store errors can quote internal revision keys, including another card's.
const diagnostic = (text) => text.replace(/Q\d+@\d+/g, "a question");
const refusal = (card, note) => `${cardWords(card).title}: “${card.prompt}” — ${note}`;

// A held click or key can outlive the revision on screen. Keep any more specific reply.
function late(card, current, home = false, unchecked = false) {
  if (!home && failures.has(card.token)) return;
  const w = current && cardWords(current);
  let reason;
  if (!current) {
    const id = card.token.split("@")[0];
    reason = D.view.cards.some((c) => c.token.startsWith(`${id}@`))
      ? "this revision was superseded"
      : "this card is no longer open";
  } else if (home && (D.error || unchecked)) reason = "can't check the card";
  else if (home && card.canUndo === true && current.canUndo !== true && confirmable(current))
    reason = undoUnavailable(current);
  else if (home && confirmable(card) && confirmable(current)) reason = "the card changed; check it again";
  else if (w.state) reason = w.state;
  else if (card.status !== "fresh") reason = `when pressed, ${cardWords(card).state}`;
  else if (card.deadline && !current.deadline) reason = "the deadline was removed; pick a choice";
  else if (home && answerable(current)) reason = "the card changed; pick again";
  else reason = weighty(current) && !weighty(card) ? "the review now needs an explicit choice" : w.timer;
  const message = refusal(card, `Not recorded: ${reason}.`);
  (home ? board.failures : failures).set(card.token, message);
  decisionsChanged();
}

function decisionsChanged() {
  const waiting = D.waiters;
  D.waiters = [];
  for (const wake of waiting) wake();
}
const nextDecisions = () => new Promise((wake) => D.waiters.push(wake));
// The cards that wait on the person's pick, and the defaults that wait on their OK or
// Reverse. A reversed one waits on Shep, and a land card they shipped on its worker.
const waiting = () => (D.view?.cards ?? []).filter((c) => !c.defaulted && !c.landing);
const defaults = () => (D.view?.cards ?? []).filter((c) => c.defaulted && !c.reversed);
// "2 waiting on you · 1 defaulted", or "" with neither.
function counts(n, m) {
  return [n ? `${n} waiting on you` : "", m ? `${m} defaulted` : ""].filter(Boolean).join(" · ");
}

// A panel shows when it and the column that holds it do.
function panelShown(id, tree = layout()) {
  const node = find(tree, id);
  return viewOf(tree) === "shep" && Boolean(node) && !node.hidden && !find(tree, SIDE_ID)?.hidden;
}

const decisionsShown = (tree) => panelShown(PANEL_ID, tree);

// The header's click on a panel's toggle. The column shows with the first panel and hides
// with the last: with neither panel shown, it would still take its width. A panel left
// shown in the hidden column (one shown under Shep before an update) stays hidden.
function togglePanel(id, open) {
  const tree = layout();
  const side = find(tree, SIDE_ID);
  const other = id === PANEL_ID ? ROUTINES_ID : PANEL_ID;
  if (open) {
    run("layout.hide", { id });
    if (side && !panelShown(other, tree)) run("layout.hide", { id: SIDE_ID });
  } else {
    run("layout.show", { id });
    if (side?.hidden) {
      if (!find(tree, other)?.hidden) run("layout.hide", { id: other });
      run("layout.show", { id: SIDE_ID });
    }
  }
}

export function loadDecisions() {
  // A change during a load may not be in what it read: load once more after it.
  if (D.loading) {
    D.again = true;
    return D.loading;
  }
  // A read already in flight when the answer returned cannot unlock its card.
  const checking = new Set([...records.values()].filter((r) => r.busy === "checking"));
  // Shep's ledger is where bercail runs: on the backend when there is one.
  D.loading = readBackend()
    .then(() => bercail(["shep", "question", "panel"], { timeout: 60000, on: S.backend }))
    .then((r) => {
      if (r.code !== 0) throw new Error(r.stderr.trim() || `bercail shep question panel exited ${r.code}`);
      const view = JSON.parse(r.stdout);
      if (!Array.isArray(view?.cards)) throw new Error("no cards from bercail");
      for (const [token, record] of records) {
        if (!view.cards.some((c) => c.token === token && !c.landing)) {
          // The ledger can commit a pick before writing Shep's inbox fails.
          if (record.failure) failures.set(token, record.failure);
          records.delete(token);
        } else if (checking.has(record)) {
          // An open card rules out a lost delivery, but the refusal still matters if it leaves later.
          if (record.note) records.set(token, { note: record.note, failure: record.refused && record.failure });
          else records.delete(token);
        }
      }
      if (D.done && !view.cards.some((c) => c.token === D.done.token)) D.done = null;
      D.view = view;
      D.error = null;
    })
    .catch((e) => {
      D.error = String(e?.message ?? e);
    })
    .finally(() => {
      D.loading = null;
      // Even two reads between frames (changed, then fresh again) cancel a pick.
      if (board.selected) checkHome(homeNeeds());
      decisionsChanged();
      if (D.again) {
        D.again = false;
        loadDecisions();
      }
    });
  return D.loading;
}

// Each Home, header and Decisions copy watches on its own cx, so one closing stops no other;
// loads in flight are shared. A new question rewrites questions.json; a staged tree or
// a desk changes elsewhere, and a two-way door's countdown runs down, so the open panel
// also looks again (and redraws) every 30 seconds. A
// ledger on the backend can't be watched from here: the count looks every 30 seconds.
// Data never moves the view or the keyboard: only the count and the cards change.
function watchDecisions(cx, onHome = false) {
  const deskCard = props()?.role === "desk-card";
  // A clock comes within the header's hour, then its 10 minutes, then runs out, with no
  // ledger change: redraw while one runs, and once more when the last one drawn has run out.
  let ran = false;
  const redraw = (cx) => {
    ran = Boolean(soonest());
    cx.notify();
  };
  cx.spawn(async (cx) => {
    for (;;) {
      await nextDecisions();
      redraw(cx);
    }
  });
  cx.timer.every(30000, (cx) => {
    if (onHome || S.backend || decisionsShown()) loadDecisions();
    if (!D.loading && (ran || soonest())) redraw(cx); // a load redraws when it ends
  });
  cx.spawn(async (cx) => {
    // The desk card gets one fresh read once its space shows.
    if (!deskCard) await (D.loading ?? loadDecisions());
    for (;;) {
      const dir = S.backend ? null : D.view?.state; // a backend's path is not this computer's
      let paths = null;
      try {
        if (dir) paths = await watchFolder(dir);
      } catch {}
      // Shep's session files change all the time: only the ledger reloads (and redraws).
      if (paths?.some((p) => p === dir || p.endsWith("/questions.json"))) {
        await loadDecisions();
        cx.notify(); // also ends this loop once a newer mod version runs
      } else if (!paths) await nextDecisions();
    }
  });
}

const REASONS = {
  "repo changed": "the repo",
  "head changed": "new commits",
  "branch changed": "the branch",
  "stagedTree changed": "the staged change",
  "base changed": "the base",
  "worktree changed": "the worktree",
};

function clock(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "at an unknown time";
  const pad = (n) => String(n).padStart(2, "0");
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? time
    : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`;
}

// The time to a deadline, in words: "29 min", "1 h 5 min", "under a minute".
function timeLeft(ms) {
  const min = Math.floor(ms / 60000);
  if (min < 1) return "under a minute";
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`;
}

// When a card's clock runs out and what it then does, in the words its card, the Next line
// and the header share: "auth after 14:30", "a Deny after 15:00".
function lapse(card, now = Date.now()) {
  const g = card.guard;
  const [what, iso] = g
    ? [g.defaults ? "an Allow" : "a Deny", g.expires]
    : [card.recommendation?.choice, card.deadline];
  const at = clock(iso);
  return { what, at, ms: Date.parse(iso) - now, words: `${what} after ${at}` };
}

// A clock within the hour shows in the header; under 10 minutes it is ansi3, there and on
// the Next line.
const NEAR_MS = 60 * 60000;
const SOON_MS = 10 * 60000;

// The card whose clock runs out first while it still runs, or null: a guard card's expiry
// counts whatever its check says, a two-way door's deadline only while it is fresh (a stale
// one waits). Of two that run out together, the first in the ledger: all are measured from
// one now.
function soonest(cards = D.view?.cards ?? []) {
  const now = Date.now();
  let next = null;
  for (const card of cards) {
    if (card.defaulted || card.reversed || card.landing) continue;
    if (card.guard ? !card.guard.expires : !card.deadline || card.status !== "fresh") continue;
    const { ms, words } = lapse(card, now);
    if (ms > 0 && (!next || ms < next.ms)) next = { card, ms, words };
  }
  return next;
}

// Nav holds the keyboard. Keep the cards Home actually drew, not a newer ledger order.
// A selection is local to Home. A frame binds a press to that selection and order.
const board = {
  order: [],
  cards: [],
  selected: null,
  frame: null,
  pointer: null,
  resume: [],
  failures: new Map(),
  open: null,
  showingJobs: false,
};

// One visit per window. Keep the painted revision and the binding checked by panel,
// never a new occupant of the same space. A stale staged tree alone doesn't break it.
let beside = null;
const cardShown = (tree) => !find(tree, "panel")?.hidden && find(tree, "panel-body")?.active === "desk-card";

function routeProblem({ card, space, terminal }, tree) {
  const current = D.view?.cards.find((c) => c.token === card.token);
  if (D.error) return "Couldn't verify the desk. Check Shep’s questions.";
  if (!current) return "This revision is no longer open.";
  const t = card.target;
  if (!t.space || !t.desk || !t.session) return "No verified desk for this card.";
  const lead = terminals().find((a) => a.address === terminal && a.state === "live")?.labels;
  if (
    JSON.stringify(current.target) !== JSON.stringify(t) ||
    !spaces().some((s) => s.id === space && s.folder === t.worktree) ||
    lead?.["bercail.role"] !== "agent" ||
    lead["bercail.space"] !== t.space ||
    (lead["bercail.issue"] || null) !== (t.issue || null)
  )
    return "The desk or its session changed.";
  const body = find(find(tree, "panel"), "panel-body");
  if (!find(tree, "card-bar") || !find(body, "desk-card") || !find(tree, "agent-stack"))
    return "This layout has no desk card panel.";
  return null;
}

function leaveCard() {
  beside = null;
  const tree = layout();
  const bar = find(tree, "card-bar");
  if (bar && !bar.hidden) run("layout.hide", { id: bar.id });
  if (cardShown(tree)) run("layout.hide", { id: "panel" });
}

function highlight(card, choice = null) {
  board.selected = { card, choice };
  board.resume = [];
  board.failures.clear();
  decisionsChanged();
}

// A new revision gets no highlight. A changed card keeps the highlight but no pick.
// A reorder alone keeps both, but a press on the old layout cannot answer.
function checkHome(needs) {
  const selected = board.selected;
  if (!selected) return;
  const card = needs.find((x) => x.card.token === selected.card.token)?.card;
  if (!card) board.selected = null;
  else if (
    (card !== selected.card && JSON.stringify(card) !== JSON.stringify(selected.card)) ||
    (selected.choice !== null && !homePick(card, selected.choice))
  )
    board.selected = { card, choice: null };
  // Keep the painted actions until redraw, even if a poll invalidates the pick.
  const frame = board.frame;
  if (!frame || frame.selected !== selected) return;
  // A successful retry before release must not erase a failed read.
  if (D.error) frame.unchecked = true;
  if (selected !== board.selected) frame.changed = card ?? null;
  else if (
    frame.mode !== homeMode(card) ||
    board.order.length !== needs.length ||
    needs.some((x, i) => x.card.token !== board.order[i])
  )
    frame.moved = true;
}

const jobKey = (repo, issue) => `${repo}\u001f${issue}`;

async function readJobs() {
  await readBackend();
  const r = await bercail(["shep", "board", "--json"], { timeout: 20000, on: S.backend });
  if (r.code !== 0) return null;
  const { jobs, orphans = [] } = JSON.parse(r.stdout);
  if (!Array.isArray(jobs) || !Array.isArray(orphans)) return null;
  const present = (s) => typeof s === "string" && s;
  const key = (job) => jobKey(JSON.stringify([S.backend, job.repo]), job.issue);
  const byId = new Map();
  for (const job of jobs) {
    if (![job.repo, job.issue, job.project].every(present)) return null;
    byId.set(key(job), job);
  }
  const missing = new Map();
  for (const { terminal, space, issue, folder, project } of orphans) {
    if (![terminal, space, issue, folder].every(present) || (project !== null && !present(project))) return null;
    const job = jobs.find((j) => j.project === project && j.issue === issue);
    missing.set(qualify(terminal, S.backend), { id: qualify(space, S.backend), issue, folder, key: job && key(job) });
  }
  return { byId, missing };
}

function homeNeeds() {
  const cards = (D.view?.cards ?? []).filter((c) => !c.landing);
  const needs = cards.map((card) => {
    // Older Guards can expire without a default.
    const iso = card.guard ? card.guard.defaults && card.guard.expires : card.status === "fresh" && card.deadline;
    const due = !card.defaulted && iso ? Date.parse(iso) : Infinity;
    return { card, due, repo: JSON.stringify([S.backend, card.target.repo]) };
  });
  return needs.sort((a, b) => a.due - b.due || Date.parse(a.card.createdAt) - Date.parse(b.card.createdAt));
}

function homeCards(jobs) {
  const needs = homeNeeds();
  const groups = shared("bercail.desks");
  const ready = machines().some((m) => m.name === S.backend && m.layout === "ready");
  let without = groups && ready && jobs ? new Map(jobs.byId) : null;
  const work = [];
  let count = 0;
  let checking = false;
  for (const { name, repo, desks } of groups ?? []) {
    const live = [];
    for (const desk of desks) {
      // A desk in Needs you still counts. Don't guess while Git is identifying its project.
      if (!repo && machineOf(desk.terminal) === S.backend) {
        // Only Shep can match a missing checkout. The space may have moved since that read.
        const orphan = jobs?.missing.get(desk.terminal);
        if (
          !orphan ||
          orphan.id !== desk.id ||
          orphan.issue !== desk.issue ||
          !spaces().some((s) => s.id === desk.id && s.folder === orphan.folder)
        )
          without = null;
        else if (orphan.key) without?.delete(orphan.key);
      } else without?.delete(jobKey(repo, desk.issue));
      const matches = needs.filter(
        ({ card, repo: key }) =>
          card.target.issue === desk.issue && (repo ? repo === key : machineOf(desk.terminal) === S.backend),
      );
      if (!matches.length) live.push(desk);
      // Trail numbers in particular repeat across repos. Until Git answers, only an
      // explicit space can identify the team. Don't show a possible duplicate below.
      for (const item of matches) {
        if (repo || qualify(item.card.target.space, S.backend) === desk.id) item.team = desk.roles;
        else checking = true;
      }
    }
    if (live.length) work.push({ name, live });
    count += live.length;
  }
  return { needs, work, count: groups ? count : null, checking, without };
}

// A card's clock, the time of day first, then how long is left. A two-way door waits for
// the person until its deadline, then Shep's next check takes the recommendation, unless
// the question changed since Shep asked. Null on a card with no pick left to wait for
// (defaulted, reversed, landing). `word`: the card's state in a word.
function countdown(card, word) {
  if (card.defaulted || card.reversed || card.landing) return null;
  if (card.guard?.expires) return guardClock(card);
  if (!card.deadline) return "no deadline";
  const { what: pick, at: due, ms, words } = lapse(card);
  if (card.status !== "fresh") return `due ${due} · waits while ${word}`;
  return ms > 0 ? `${words} if unchanged · ${timeLeft(ms)}` : `${pick} at Shep's next check (due ${due})`;
}

// Cards already on the panel before deadline-free waits keep their Deny clock.
function guardClock(card) {
  const { what, at, ms, words } = lapse(card);
  const unless = card.guard.defaults ? " if still private or local" : "";
  return ms > 0 ? `${words}${unless} · ${timeLeft(ms)}` : `expired ${at}: ${what}${unless}`;
}

// The worker, not the clock hitting zero, decides whether the default still holds.
function homeGuardClock(card) {
  const { expires, defaults } = card.guard;
  if (!expires) return "Waiting for you · no deadline";
  if (defaults && Date.parse(expires) <= Date.now()) return "Due · checking default";
  return guardClock(card);
}

// A card's kind, as its title starts.
const KINDS = { planning: "PLAN", review: "REVIEW", action: "ACTION", guard: "GUARD", land: "LAND" };

// A card in words: its kind, where (its issue, else the space as Herdr names it), what (size
// and stakes), its clock, its state in one line (`state`) and in full (`why`), and its desk
// warnings (a desk that is gone or elsewhere still lets the card be answered).
// Question tokens are the ledger's keys, never shown.
export function cardWords(card, all = spaces(), backend = S.backend) {
  const t = card.target ?? {};
  const space = all.find((x) => x.id === qualify(t.space, backend)); // the backend's sp1 is box/sp1 here
  const folder = (t.worktree || t.repo || "")
    .replace(/\/\.git$/, "")
    .split("/")
    .filter(Boolean)
    .pop();
  const where = t.issue || space?.name || (t.space ? `${folder || "a desk"} (its space is closed)` : folder || t.topic);
  const change = card.change;
  const what = [
    KINDS[card.kind],
    where,
    change ? `${change.lines} ${change.lines === 1 ? "line" : "lines"}` : null,
    change?.stakes === "high" ? "high-stakes" : null,
  ].filter(Boolean);
  const reasons = (card.reasons ?? []).map((r) =>
    r.startsWith("target unavailable: ")
      ? r.slice(20).replace(/^Question target: /, "")
      : r === "policy unavailable; not checked"
        ? "the repo's policy could not be read"
        : (REASONS[r] ?? r),
  );
  const took = card.defaulted
    ? `two-way door: nobody picked by ${clock(card.deadline)}, so it took Shep's recommendation, ${card.defaulted.choice}.`
    : null;
  const to = card.reversed?.choice;
  const changed = reasons.join(", ");
  const unchecked = reasons.join("; ") || "no answer from bercail";
  const defaulted = card.defaulted ? `defaulted to ${card.defaulted.choice} at ${clock(card.defaulted.at)}` : null;
  // A land card the person shipped: how far its chain got, step by step, until its one result.
  const is = card.landing
    ? {
        word: "landing",
        state: card.landing.step
          ? `landing: at its ${card.landing.step} step`
          : "landing: picked; waiting for its worker",
        why: card.landing.step
          ? `You shipped it. Landing, at its ${card.landing.step} step${card.landing.detail ? `: ${card.landing.detail}` : ""}. Shep tells you how it ends.`
          : "You shipped it. Picked; waiting for its worker to start.",
      }
    : card.reversed
      ? {
          word: "reversed",
          state: to ? `reversed to ${to}` : "reversed",
          why: `You reversed its default, ${card.defaulted.choice}, ${to ? `to ${to}` : "with no other choice"}. Shep undoes what it did on it${to ? "" : " or asks again"}; the card leaves once Shep has.`,
        }
      : took
        ? card.status === "fresh"
          ? {
              word: "defaulted",
              state: defaulted,
              why: `${took} OK keeps it as your pick; Reverse tells Shep to undo it; Close leaves it Shep's default.`,
            }
          : card.status === "stale"
            ? {
                word: "defaulted",
                state: `${defaulted} · stale: ${changed}`,
                why: `${took} Changed since: ${changed}. Nothing to confirm: OK and Reverse need it unchanged. Close leaves it Shep's default.`,
              }
            : {
                word: "defaulted",
                state: `${defaulted} · can't check: ${unchecked}`,
                why: `${took} Can't check it now: ${unchecked}. OK and Reverse wait until it can; Close leaves it Shep's default.`,
              }
        : card.status === "fresh"
          ? { word: null, state: null, why: null }
          : card.status === "stale" && card.refreshing
            ? {
                word: "refreshing",
                state: `refreshing: ${changed}`,
                why: `Changed since Shep asked: ${changed}. You asked again at ${clock(card.refreshing.since)}: Shep is refreshing it${card.refreshing.onto ? `, with the desk rebasing onto ${card.refreshing.onto.slice(0, 7)}` : ""}, then revises or withdraws this card.`,
              }
            : card.status === "stale"
              ? {
                  word: "stale",
                  state: `stale: ${changed}`,
                  why: `Changed since Shep asked: ${changed}. Shep must ask again.`,
                }
              : { word: "unknown", state: `can't check: ${unchecked}`, why: `Can't check it now: ${unchecked}.` };
  return {
    title: what.join(" · "),
    where,
    ...is,
    asked: `asked ${clock(card.createdAt)}`,
    timer: countdown(card, is.word),
    // Discuss says the same, and that its /pick does not approve the push (shep/pi/discuss.ts pushLine).
    push: card.push
      ? `Picking "${card.push.approves}" lets Shep push ${card.push.commit ? `commit ${card.push.commit}` : "the answered commit"} to ${card.push.remote} (${card.push.url}): ${card.push.refs.join(", ")}, once.` +
        (card.push.policyTrust
          ? ` Once it is on the trunk, it trusts the commit's .bercail/policy.toml, sha256 ${card.push.policyTrust}, as bercail policy trust would.`
          : "")
      : null,
    warnings: (card.warnings ?? []).map((x) => `Warning: ${x}.`),
  };
}

// What a card shows of its brief: a long one starts cut, so the prompt, the recommendation
// and the choices are read first; More shows the rest. Nothing is cut on a weighty card.
export function briefShown(card, expanded) {
  const brief = card.brief ?? "";
  const lines = brief.split("\n");
  // Characters are code points: a cut through an emoji's UTF-16 pair is no text Herdr can draw.
  const chars = (s) => [...s];
  const long = lines.length > 3 || chars(brief).length > 240;
  if (!long || weighty(card)) return { text: brief, more: null };
  if (expanded) return { text: brief, more: "Less" };
  const start = lines.slice(0, 3).join("\n");
  // Cut before the word the limit falls in; the 241st character tells a word that ends at 240.
  const all = chars(start);
  const cut =
    all.length > 240
      ? chars(
          all
            .slice(0, 241)
            .join("")
            .replace(/\s+\S*$/, ""),
        )
          .slice(0, 240)
          .join("")
      : start;
  return { text: `${cut.trimEnd()}…`, more: "More" };
}

// A card can be answered when the live check found nothing changed and it has choices,
// until a two-way door's deadline: past it, the door takes Shep's recommendation. A guard
// card's deadline is its expiry: past it, the ledger refuses its Allow.
export const answerable = (card) => {
  const due = card.guard?.expires ?? card.deadline;
  return card.status === "fresh" && card.options?.length > 0 && !(due && Date.parse(due) <= Date.now());
};

// A default the person can OK or reverse: not yet, and the live check found nothing
// changed since it defaulted.
export const confirmable = (card) => Boolean(card.defaulted) && !card.reversed && card.status === "fresh";
// A card the person can close: any but a land card whose chain runs, which a close would
// only hide. Whatever its live check says, so none sits stuck.
const closable = (card) => !card.landing;
// A card the person can have Shep ask again: a stale one waiting on their pick, of a kind
// Shep revises in place (a guard card follows its worker; a land card is made anew). It
// answers nothing; the backend checks it live and tells Shep once per revision.
export const reaskable = (card) =>
  card.status === "stale" && !card.defaulted && !card.landing && ["planning", "review", "action"].includes(card.kind);
// A guard card's Deny grants nothing, so the ledger takes it with no live check while the
// card waits (bercail-mdfb): stale, unknown or past its deadline, it is still offered.
const vetoable = (card) => Boolean(card.guard) && card.options?.includes("Deny");
// Whether the person's pick of `choice` on the card is recorded.
export const takes = (card, choice) => answerable(card) || (vetoable(card) && choice === "Deny");
// A card whose choices the keys and clicks move: one to answer, or a default to reverse.
const pickable = (card) => answerable(card) || confirmable(card) || vetoable(card);
// A default can still be fresh after reversal, but it no longer takes OK or Reverse.
const available = (card) => !records.get(card.token)?.busy && (card.defaulted ? confirmable(card) : pickable(card));

// The keys the card takes now, as the panel's hint: what picks or records on it, then
// what any card takes. `at`: the picked choice's index; `busy`: a record on its way
// (which takes no other). Short words, so it fits two lines: the card's chips and
// buttons name the choices.
function cardKeys(card, at, busy) {
  const n = card.options?.length ?? 0;
  const choice = at === null ? null : card.options[at];
  const free = (key) => !busy && key;
  return [
    [
      choice !== null && takes(card, choice) && free("Enter answer"),
      pickable(card) && n > 0 && (n > 9 ? "←→ 1-9 choice" : n > 1 ? `1-${n} choice` : "1 choice"),
      confirmable(card) && free("o OK"),
      confirmable(card) && free("r reverse"),
      reaskable(card) && free("a ask again"),
    ],
    ["d discuss", closable(card) && free("x close")],
  ];
}

// An older panel omits the action. Never guess which write it approves. A commit
// can also approve the staged tree (reviewOf in shep/pi/questions.ts).
function decisionsOnly(c) {
  if (c.guard) return c.kind !== "guard" || Boolean(c.defaulted);
  return (
    !["planning", "action"].includes(c.kind) ||
    ["guard", "review", "land", "merge"].includes(c.target.action) ||
    (c.kind === "action" &&
      (typeof c.target.action !== "string" || !c.target.action.trim() || c.options.some((o) => /^LGTM(?:,|$)/.test(o))))
  );
}

function homeMode(c) {
  if (D.error || decisionsOnly(c) || c.landing || c.reversed || records.get(c.token)?.busy) return null;
  if (c.guard) return "answer";
  if (c.defaulted)
    return confirmable(c) && !c.push && (c.kind === "planning" || c.target.action === "commit") ? "confirm" : null;
  return (!c.deadline || Number.isFinite(Date.parse(c.deadline))) && answerable(c) ? "answer" : null;
}

// A pending guard can still take Deny when it can't take Allow.
const homePick = (c, i) =>
  homeMode(c) === "answer" &&
  takes(c, c.options[i]) &&
  (!c.guard || c.options[i] === "Deny" || Boolean(c.brief?.trim()));

const undoUnavailable = (c) =>
  c.canUndo === false ? "a newer card covers this topic" : "this version of bercail can't check for a newer card";

// Keep the button, key and exact record together for the life of this frame.
function homeActions(c, mode, choice) {
  if (mode === "confirm") {
    const actions = [{ id: "ok", key: "o", label: `o OK ${c.defaulted.choice}`, fields: { outcome: "ok" } }];
    if (c.canUndo === true) actions.push({ id: "undo", key: "r", label: "r Undo", fields: { outcome: "reversed" } });
    return actions;
  }
  if (mode !== "answer") return [];
  const at = choice ?? startChoice(c);
  if (at === null || !homePick(c, at)) return [];
  const option = c.options[at];
  const key = choice === null ? null : "enter";
  return [{ id: "answer", key, label: `Answer ${option}`, fields: { choice: option } }];
}

// Numbers name a choice directly. Arrows wrap, starting at either end of an empty picker.
function pickIndex(key, n, at) {
  if (key === "right" && n) return ((at ?? -1) + 1) % n;
  if (key === "left" && n) return ((at ?? 0) - 1 + n) % n;
  return /^[1-9]$/.test(key) && Number(key) <= n ? Number(key) - 1 : null;
}

const choiceLabel = (c, option) => `${option}${option === c.recommendation?.choice ? " ★" : ""}`;

// A plan or action with no deadline can be hard to undo, even a commit.
const weighty = (card) =>
  Boolean(card.push || card.guard) ||
  card.kind === "land" ||
  (card.kind === "review" ? card.change?.stakes !== "low" : !card.deadline);

// The choice a card starts on: Shep's recommendation, else none (Enter waits for a pick).
// A weighty card starts on none, its ★ still shown: the person picks it.
export function startChoice(card) {
  if (weighty(card)) return null;
  const i = card.options?.indexOf(card.recommendation?.choice) ?? -1;
  return i >= 0 ? i : null;
}

// The question's Discuss terminal, while one runs (with a backend, only there).
export function discussTerminal(token, all = terminals(), backend = S.backend) {
  return (
    all.find(
      (t) =>
        t.state === "live" &&
        t.labels?.["bercail.role"] === DISCUSS_ROLE &&
        t.labels?.["bercail.question"] === token &&
        (!backend || machineOf(t.address) === backend),
    ) ?? null
  );
}

// The branch's terminal in a dialog that a click beside it doesn't close: closing
// tells Shep, so only ✕ (or the branch ending after /pick) does.
export function discussDialog(address, token, opening, f) {
  const back = { pane: f?.pane ?? null, terminal: f?.terminal ?? null };
  return {
    kind: "dialog",
    modal: true,
    width: 0.86,
    height: 0.86,
    layout: {
      type: "column",
      children: [
        {
          type: "block",
          size: { px: 34 },
          content: { mod: NAME, props: { role: "discuss", terminal: address, token, opening, back } },
        },
        { type: "block", content: { terminal: address }, padding: [6, 6] },
      ],
    },
  };
}

// Starts the question's branch (or finds the one running) and opens it in a dialog.
async function openDiscuss(token) {
  await readBackend();
  let address = discussTerminal(token)?.address;
  if (!address) {
    const r = await exec("hc", [
      "run",
      "--bg",
      "--json",
      "--no-parent",
      "--no-notify",
      "--rm",
      "--name",
      `shep-discuss-${token.replace("@", "-").toLowerCase()}`,
      ...(S.backend ? ["--on", S.backend] : ["--cwd", home()]),
      "--label",
      `bercail.role=${DISCUSS_ROLE}`,
      "--label",
      `bercail.question=${token}`,
      "--",
      ...(await launcher(S.backend)),
      "shep",
      "discuss",
      token,
    ]);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `hc run exited ${r.code}`);
    const raw = JSON.parse(r.stdout).address;
    address = raw.includes("/") ? raw : qualify(raw, S.backend);
  }
  const opening = `o${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  openOverlay(discussDialog(address, token, opening, focused()));
}

// Shared by every copy, as D is: the last routines list, its error, the load in flight,
// and the copies waiting to redraw.
const R = { view: null, error: null, loading: null, waiters: [] };
const nextRoutines = () => new Promise((wake) => R.waiters.push(wake));

const routinesShown = (tree) => panelShown(ROUTINES_ID, tree);
// The person's zoom: Herdr gives sizes in window px, a scroll handle in the px a script writes.
const zoom = () => Number(settings().zoom) || 1;

// Home always opens the panel, even when Shep last left it open.
function showRoutines() {
  if (!find(layout(), ROUTINES_ID)) return;
  if (!routinesShown()) togglePanel(ROUTINES_ID, false);
  loadRoutines();
}

// The routines are where bercail runs: on the backend when there is one.
function loadRoutines() {
  R.loading ??= readBackend()
    .then(() => bercail(["routine", "list", "--json"], { timeout: 30000, on: S.backend }))
    .then((r) => {
      if (r.code !== 0) throw new Error(r.stderr.trim() || `bercail routine list exited ${r.code}`);
      R.view = JSON.parse(r.stdout);
      R.error = null;
    })
    .catch((e) => {
      R.error = String(e?.message ?? e);
    })
    .finally(() => {
      R.loading = null;
      const waiting = R.waiters;
      R.waiters = [];
      for (const wake of waiting) wake();
    });
  return R.loading;
}

// A routine in words: its state, a problem to fix, its next and last run, and what its
// last emitted run found that was new or changed, at most 3 of them. Quiet runs keep no
// findings, so those can be older than the last run.
export function routineWords(r) {
  const bad = r.errors?.length > 0 || Boolean(r.state_error);
  const word = r.errors?.length
    ? "invalid"
    : r.state_error
      ? "unreadable"
      : r.running
        ? r.paused
          ? "running, paused"
          : "running"
        : r.paused
          ? "paused"
          : "active";
  const problem = r.errors?.length
    ? r.errors.join("; ")
    : (r.state_error ??
      (r.paused && r.failures
        ? `paused after ${r.failures} failures in a row`
        : r.failures
          ? `failed ${r.failures} ${r.failures === 1 ? "time" : "times"} in a row`
          : null));
  const l = r.last;
  const said = !l
    ? null
    : l.outcome === "emitted"
      ? `emitted, ${l.counts.new} new and ${l.counts.changed} changed of ${l.counts.found}`
      : l.outcome === "failed"
        ? `failed: ${l.error}`
        : l.reason === "quiet"
          ? `skipped (quiet), ${l.counts.found} found, nothing new or changed`
          : `skipped (${l.reason})`;
  const fresh = (r.found?.findings ?? []).filter((f) => f.status !== "same");
  return {
    word,
    problem,
    next: r.next_due && !r.paused && !bad ? `next ${clock(r.next_due)}` : null,
    last: bad ? null : l ? `last run ${clock(l.end)}: ${said}` : "never run",
    found:
      fresh.length && r.found.run !== l?.id
        ? r.found.end
          ? `found ${clock(r.found.end)}`
          : "found in an earlier run"
        : null,
    findings: fresh.slice(0, 3).map((f) => `${f.status}  ${f.title}`),
    more: fresh.length > 3 ? `and ${fresh.length - 3} more: bercail routine show ${r.name} --run ${r.found.run}` : null,
  };
}

// The panel's header line: how many, and how many need a look.
function routinesCount(list) {
  const n = (f) => list.filter(f).length;
  const parts = {
    paused: n((r) => r.paused),
    running: n((r) => r.running),
    invalid: n((r) => r.errors?.length > 0),
    unreadable: n((r) => Boolean(r.state_error)),
  };
  return [
    `${list.length} ${list.length === 1 ? "routine" : "routines"}`,
    ...Object.entries(parts).map(([w, k]) => (k ? `${k} ${w}` : "")),
  ]
    .filter(Boolean)
    .join(" · ");
}

// The routines that need a look: each one with a problem (routineWords), in config order.
// A pause alone is not one. The line names one with its problem, several by name; its
// tooltip (`all`) gives each one's problem, for a column too narrow for the line.
function routinesLook(list) {
  const bad = list.map((r) => [r.name, routineWords(r).problem]).filter(([, p]) => p);
  const names = bad.map(([n]) => n);
  const text = !bad.length
    ? null
    : bad.length === 1
      ? `${names[0]}, ${bad[0][1]}`
      : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return { names, text, all: bad.map(([n, p]) => `${n}, ${p}`).join("\n") };
}

function checkBercail() {
  S.check ??= readBackend()
    .then(() => bercailArgv(S.backend))
    .then((argv) => {
      S.found = Boolean(argv);
      S.checkError = null;
    })
    .catch((e) => {
      S.found = false;
      S.checkError = String(e?.message ?? e);
    })
    .finally(() => {
      S.check = null;
    });
  return S.check;
}

// One Shep: none while one is live or starting. hc names are unique among live
// terminals, so a start that races one the list doesn't show yet is refused: fine.
async function startShep() {
  await readBackend(); // which Shep counts depends on it
  if (S.starting || shepTerminal()) return;
  S.starting = true;
  S.error = null;
  try {
    await checkBercail();
    if (!S.found) return;
    const r = await exec("hc", [
      "run",
      "--bg",
      "--json",
      "--no-parent",
      "--no-notify",
      "--rm",
      "--name",
      NAME,
      // On the backend, hc starts it in that machine's home.
      ...(S.backend ? ["--on", S.backend] : ["--cwd", home()]),
      "--label",
      `bercail.role=${ROLE}`,
      // It keeps the message of a Pi that fails on screen until Enter; quitting
      // normally closes the terminal.
      "--",
      ...(await launcher(S.backend)),
      "shep",
      "run",
    ]);
    if (r.code !== 0 && !/"name_taken"/.test(r.stderr + r.stdout)) throw new Error((r.stderr || r.stdout).trim());
  } catch (e) {
    S.error = String(e?.message ?? e);
    notify({ title: "bercail: Shep did not start", body: S.error, level: "error" });
  } finally {
    S.starting = false;
  }
}

function shepStatus(t) {
  const shep = shepTerminal();
  const word = shep ? "running" : S.found === false ? "bercail missing" : S.starting ? "starting" : "stopped";
  const color = shep ? t.ansi2 : S.found === false ? t.blocked : t.dim;
  return { shep, word, color };
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// A label on a surviving terminal can't bring a closed space back.
function searchRows(query) {
  const desks = new Map();
  const aliases = new Map();
  for (const t of terminals()) {
    if (t.state !== "live" || !t.labels) continue;
    const machine = machineOf(t.address);
    const id = qualify(t.labels["bercail.space"], machine);
    if (t.labels["bercail.role"] === "agent" && !desks.has(id)) desks.set(id, t);
    const alias = t.labels["bercail.space_name"];
    if (alias) aliases.set(qualify(t.labels["herdr.space"], machine), alias);
  }
  const needle = query.trim().toLowerCase();
  const rows = [];
  for (const { id, machine, name } of spaces()) {
    const desk = desks.get(id);
    const alias = aliases.get(id);
    const space = [machine, alias !== name && alias, name].filter(Boolean).join(" · ");
    const detail = [desk?.address, desk?.name, space].filter(Boolean).join(" · ");
    const job = [desk?.labels["bercail.issue"], desk?.labels["bercail.issue_title"]].filter(Boolean).join(": ");
    if (`${job} ${detail}`.toLowerCase().includes(needle)) rows.push({ id, terminal: desk?.address, job, detail });
  }
  return rows;
}

// Herdr's frame measures the whole window, not its block. Leave it at least 700px.
const SETTINGS_WIDTH = 0.94;
const fitsSettings = () => (window.viewport_size().width * SETTINGS_WIDTH) / zoom() >= 1000;
const SETTINGS_CONTEXT = "BercailSettings";

function openSettings() {
  const host = { mod: NAME, props: { role: "settings" } };
  if (fitsSettings()) {
    try {
      return openOverlay({
        kind: "dialog",
        width: SETTINGS_WIDTH,
        height: 0.86,
        layout: {
          type: "row",
          children: [
            {
              type: "block",
              size: { weight: 3 },
              max: 340,
              content: { mod: NAME, props: { role: "settings", embedded: true } },
            },
            { type: "block", size: { weight: 7 }, content: { mod: "frame-settings" } },
          ],
        },
      });
    } catch {
      // An update may remove the frame. The host still offers the native command.
    }
  }
  try {
    return openOverlay({ kind: "dialog", width: 340, height: 420, ...host });
  } catch {
    return run("app.settings");
  }
}

export default class BercailShep extends View {
  init(_props, cx) {
    this.role = props()?.role ?? "nav";
    if (this.role === "settings") {
      this.h = cx.focus_handle();
      this.sel = 0;
      this.notes = {};
      this.heights = {};
      this.scroll = ScrollHandle.new();
      cx.spawn(async (cx) => {
        try {
          await readBackend();
          const r = await bercail(["config", "settings"], { on: S.backend, timeout: 30000 });
          this.saved = r.code === 0 ? JSON.parse(r.stdout) : null;
        } catch {
          this.saved = null;
        }
        cx.notify();
      });
      // GPUI handles Tab before on_key_down. Bind it once, only inside this panel.
      const app = (globalThis.bercailShep ??= {});
      if (!app.settingsKeys) {
        cx.bind_keys([
          { context: SETTINGS_CONTEXT, keystroke: "tab", action: "settings-next" },
          { context: SETTINGS_CONTEXT, keystroke: "shift-tab", action: "settings-prev" },
        ]);
        app.settingsKeys = true;
      }
      // Herdr's frame takes focus in init. Wait until both blocks have mounted.
      cx.timer.after(0, () => {
        if (shared("layout") === "bercail") this.h.focus();
      });
      return;
    }
    if (this.role === "search") {
      this.h = cx.focus_handle();
      this.scroll = ScrollHandle.new();
      this.input = InputState.new({ placeholder: "Search desks, jobs and spaces…" });
      this.input.on("change", (_e, cx) => {
        this.sel = null;
        this.reveal = true;
        cx.notify();
      });
      this.input.on("submit", () => this.pick(this.sel));
      this.input.focus();
      return;
    }
    if (this.role === "desk-card") {
      this.h = cx.focus_handle();
      return watchDecisions(cx, true);
    }
    if (this.role === "home") {
      this.scroll = ScrollHandle.new();
      this.heights = {};
      watchDecisions(cx, true);
      let readAt = 0;
      // Each read asks every repo, so none run while Home is hidden.
      const refresh = (cx) => {
        if (this.readingJobs || viewOf(layout()) !== "home" || Date.now() - readAt < 30000) return;
        this.readingJobs = true;
        readAt = Date.now();
        cx.spawn(async (cx) => {
          this.jobs = await readJobs().catch(() => null);
          this.readingJobs = false;
          cx.notify();
        });
      };
      refresh(cx);
      cx.timer.every(1000, refresh);
      return;
    }
    if (["modal", "discuss", "button"].includes(this.role)) return;
    cx.spawn(async (cx) => {
      await checkBercail();
      cx.notify();
    });
    if (this.role === "header" || this.role === "decisions") watchDecisions(cx);
    if (this.role === "routines") {
      // { name, input, away }: the routine whose Ask Shep field is open; away: the person
      // pressed outside it since its last Send
      this.asking = null;
      this.sending = false;
      // name -> { text, error }: how its last ask went. No prototype, as for heights.
      this.notes = Object.create(null);
      this.scroll = ScrollHandle.new();
      this.reveal = null; // the list item (a routine's name, or FIELD) to scroll into view on the next render
      this.shown = null; // the routine Show revealed last: the next Show goes on from it
      this.items = []; // the list's items as last drawn: each routine's name, FIELD after the asking one
      // item -> its height in the scroll's px, as Herdr last laid it out. No prototype: an
      // invalid routine may be named __proto__.
      this.heights = Object.create(null);
      cx.spawn(async (cx) => {
        for (;;) {
          await nextRoutines();
          // The new routines are not laid out yet. A field that showed whole stays in view,
          // should a card above it grow; a reload does not scroll back to one the person
          // scrolled away from. A Show clicked before this render still goes first.
          if (this.asking && this.fieldShown()) this.reveal ??= FIELD;
          cx.notify();
        }
      });
      cx.timer.every(30000, () => {
        if (routinesShown()) loadRoutines();
      });
      loadRoutines();
    }
    if (this.role === "decisions") {
      this.h = cx.focus_handle();
      // A reload never moves the keys to another card. Only the person or an accepted
      // pick can choose one.
      this.sel = null;
      this.advanceTo = null; // next card after acceptance, until the panel draws it or a click wins
      this.reveal = false; // the chosen card is to be scrolled into view on the next render
      this.scroll = ScrollHandle.new();
      // token -> its card's height, and the height of its title and prompt, in the scroll's
      // px, as Herdr last laid them out
      this.heights = {};
      this.heads = {};
      this.at = { x: 0, y: 0 }; // where the panel starts in the window, from the pointer's last move or press
      this.size = null; // the panel's size, as Herdr last laid it out
      // key -> { down, up, pressed }: whether it is down, when it was last released, and for a
      // key that records, what its press was for (key, release)
      this.presses = {};
      // Whether the panel has seen a key pressed and released since it last got the keyboard.
      this.settled = false;
      this.picked = {}; // token -> the choice's index, once the person moved it
      this.more = new Set(); // tokens whose long brief shows whole
      this.keys = false; // whether the last render had the keyboard
      this.pointer = false; // whether the left button went down in the panel and is still down
      this.pressed = null; // the card that press went down on
      this.frame = null; // what the panel last drew from (drawn), kept while the button is down
      // Herdr redraws a mod on its data, not when the keyboard leaves it (a click in
      // Shep, a key that switches views), and reports no window activation: look, so the
      // cue never says keys work here, and the keys start over (unsettle).
      cx.timer.every(50, (cx) => {
        const focused = this.h.is_focused();
        if (this.pointer && !window.is_window_active()) this.endPress(cx);
        if (this.settled && (!focused || !window.is_window_active())) this.unsettle();
        if (focused !== this.keys && !this.pointer) cx.notify();
      });
    }
    if (this.role !== "nav") return;
    this.h = cx.focus_handle();
    board.focused = () => {
      if (this.h.is_focused() && this.homeKeys()) return true;
      this.unsettle();
      return false;
    };
    this.unsettle();
    cx.timer.every(50, () => {
      if (!window.is_window_active()) board.pointer = null;
      board.focused();
    });
    // A click, a popup closing or a hidden pane taking focus needn't redraw Home.
    // Only Herdr's local status lists overlays such as its command palette.
    cx.timer.every(150, (cx) => {
      if (this.checkingFocus || this.view !== "home" || this.h.is_focused() || !this.homeKeys()) return;
      this.checkingFocus = true;
      cx.spawn(async () => {
        try {
          const r = await exec("herdr-app", ["status"], { timeout: 1000 });
          const overlays = r.code === 0 && JSON.parse(r.stdout).overlays;
          if (Array.isArray(overlays) && !overlays.length && !this.h.is_focused() && this.homeKeys()) this.h.focus();
        } catch {
          // Leave the keyboard alone while the app can't confirm who's using it.
        } finally {
          this.checkingFocus = false;
        }
      });
    });
    this.added = new Set(); // Shep block ids this copy added
    this.back = {}; // space id -> { pane } or { terminal }: where the keyboard was
    this.pending = null; // view is in flight; target is the latest request
    // Once per app session (a mod reload keeps globalThis): Home, and Shep.
    // Done in sync(): layout() and terminals() are empty this early.
    const app = (globalThis.bercailShep ??= {});
    this.launch = !app.launched;
    this.autostart = !app.launched;
    app.launched = true;
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        await this.command(c);
        cx.notify();
      }
    });
  }

  homeKeys() {
    if (this.pending || this.searchOverlay || this.settingsOverlay || !window.is_window_active()) return false;
    const tree = layout();
    return viewOf(tree) === "home" && find(tree, "work").hidden && find(tree, "shep").hidden;
  }

  // Moving and opening work immediately. Only an explicit pick arms Enter, and
  // only once a complete key press has settled focus here, as in Decisions.
  homeDown(e, cx) {
    if (!this.h.is_focused() || !this.homeKeys()) return this.unsettle();
    const key = e.keystroke;
    const was = this.presses[e.key];
    const repeat = e.is_held || was?.down || Date.now() - was?.up < REPEAT_MS;
    const press = { down: true, at: Date.now() };
    this.presses[e.key] = press;
    const { order, cards, selected, frame } = board;
    const token = selected?.card.token;
    const forward = ["n", "down", "j"].includes(key);
    const back = ["up", "k"].includes(key);
    const choice = selected && pickIndex(key, selected.card.options.length, selected.choice);
    const action = frame?.actions.find((a) => a.key === key);
    if (!action && !forward && !back && choice === null && !["/", "c", "d", "enter", "escape"].includes(key)) return;
    cx.stop_propagation();
    if (e.is_held || board.pointer) return;
    if (forward || back) {
      if (!order.length) return;
      const at = order.indexOf(token);
      if (key === "n") {
        // Undoing stays reachable by arrow for Discuss but needs no decision.
        const waiting = new Map(cards.filter((c) => !c.reversed).map((c) => [c.token, c]));
        const wrap = [...board.resume, ...order.slice(at + 1), ...order.slice(0, at + 1)];
        const next = wrap.find((id) => waiting.has(id));
        if (next) highlight(waiting.get(next));
      } else {
        const next = back ? Math.max(0, at) - 1 : at + 1;
        highlight(cards[(next + order.length) % order.length]);
      }
    } else if (action) {
      if (!repeat && this.settled && !records.get(frame.selected.card.token)?.busy && frame.visible()) {
        press.frame = frame;
        press.action = action;
      }
    } else if (key === "enter") {
      if (selected?.choice === null && !records.get(token)?.busy) this.command(`decision:${token}`);
    } else if (key === "d") {
      if (token) this.discuss(token, cx);
    } else if (key === "escape") {
      if (selected) highlight(selected.card);
    } else if (choice !== null) {
      if (selected.card.guard && (repeat || !this.settled || frame?.selected !== selected)) return;
      if (homePick(selected.card, choice)) highlight(selected.card, choice);
      else if (selected.card.guard && ["left", "right"].includes(key) && homePick(selected.card, 1))
        highlight(selected.card, 1);
    } else this.command(key === "/" ? "search" : "show");
  }

  homeUp(e, cx) {
    if (!this.h.is_focused() || !this.homeKeys()) return this.unsettle();
    const press = this.presses[e.key];
    this.presses[e.key] = { up: Date.now() };
    if (press?.down) this.settled = true;
    if (!press?.frame || e.keystroke !== press.action.key || Date.now() - press.at >= HOLD_MS || board.pointer) return;
    cx.stop_propagation();
    this.homeAnswer(press, cx);
  }

  // Never substitute a newer card or choice, even if the press outlived a reload.
  homeAnswer({ frame, action }, cx) {
    const { card } = frame.selected;
    const current = D.view.cards.find((c) => c.token === card.token);
    if (!current || homeMode(current) !== frame.mode || JSON.stringify(current) !== JSON.stringify(card))
      return late(card, current, true);
    if (frame.unchecked || frame.changed !== undefined)
      return late(card, frame.changed === undefined ? current : frame.changed, true, frame.unchecked);
    if (card.guard && !board.focused()) return;
    if (frame.moved || frame !== board.frame || frame.selected !== board.selected || !window.is_window_active()) return;
    if (card.guard && !homePick(current, frame.selected.choice)) return late(card, current, true);
    if ((this.role === "nav" || card.guard) && !frame.visible()) return;
    this.record(card, action.fields, cx);
  }

  async command(raw) {
    const view = this.pending?.target ?? viewOf(layout());
    const [c, arg] = raw.split(/:(.*)/s);
    if (c === "settings" || c === "search") this.unsettle();
    if (beside && ["search", "pick", "goto", "space", "review-next", "desk"].includes(c)) leaveCard();
    switch (c) {
      case "toggle":
        if (view === "shep" && !find(layout(), "home")) this.show("space");
        else if (view) this.show(view === "home" ? "shep" : "home");
        break;
      case "home":
        if (view) this.show("home");
        break;
      case "show":
        if (view) this.show("shep");
        break;
      case "decision": {
        const card = board.cards.find((c) => c.token === arg);
        if (view === "home" && card) this.visitCard(card);
        break;
      }
      case "card-decisions":
      case "card-next":
      case "card-toggle":
        if (view !== "space" || !beside || beside.card.token !== arg || focused()?.space !== beside.space) break;
        if (c !== "card-toggle" && (!cardShown(layout()) || !beside.checked)) break;
        if (c === "card-next") {
          const list = homeNeeds().map((n) => n.card);
          const i = list.findIndex((c) => c.token === arg);
          const next = [...list.slice(i + 1), ...list.slice(0, i)].find((c) => !c.reversed);
          if (i >= 0 && next) this.visitCard(next);
        } else if (c !== "card-toggle") this.openDecision(arg, routeProblem(beside, layout()));
        else if (cardShown(layout())) run("layout.hide", { id: "panel" });
        else this.showCard(beside);
        break;
      case "routines":
        if (view) this.show("shep", showRoutines);
        break;
      case "space":
        if (view) this.show("space");
        break;
      case "start":
        await startShep();
        break;
      case "settings":
        if (shared("layout") === "bercail" && view === "home" && !this.pending) this.settingsOverlay ??= openSettings();
        break;
      case "settings-closed":
        this.settingsOverlay = null;
        if (arg === "compact") return this.command("settings");
        if (!arg && this.homeKeys()) this.h.focus();
        break;
      case "search":
        this.searchOverlay ??= openOverlay({
          mod: NAME,
          kind: "dialog",
          width: 580,
          height: 400,
          props: { role: "search" },
        });
        break;
      case "search-closed":
        this.searchOverlay = null;
        if (this.homeKeys()) this.h.focus();
        break;
      case "pick":
        if (!arg) break;
        this.searchOverlay = null;
        this.inSpace(view, [`bercail-desk.visit:${arg}`]);
        break;
      // Ctrl+Space: Herdr's own Go to… search, over the space view so a pick shows.
      case "goto":
        this.inSpace(view, ["mod.open", { name: "picker" }]);
        break;
      case "review-next":
        // The Spaces mod only receives commands while the sidebar is visible.
        if (this.pending || view === "home" || find(layout(), "sidebar")?.hidden)
          this.show("space", () => run("bercail-spaces.review-next"));
        else run("bercail-spaces.review-next");
        break;
      // The desk's `keys` copy on Home or in Shep sends its commands here.
      case "desk":
        if (arg) this.inSpace(view, [`bercail-desk.${arg}`]);
        break;
    }
  }

  openDecision(token, reason = null) {
    this.show("shep", () => {
      board.open = token;
      board.reason = reason;
      if (!decisionsShown()) togglePanel(PANEL_ID, false);
      decisionsChanged();
    });
  }

  visitCard(card) {
    if (card.guard || decisionsOnly(card)) return this.openDecision(card.token);
    const space = qualify(card.target.space, S.backend);
    const terminal = qualify(card.target.desk, S.backend);
    const visit = { card, space, terminal };
    const problem = routeProblem(visit, layout());
    if (problem) return this.openDecision(card.token, problem);
    run("layout.show", { id: "card-bar" });
    this.showCard(visit);
    if (focused()?.space !== space) run("space.select", { id: space });
    this.show("space");
  }

  showCard({ card, space, terminal }) {
    beside = { card, space, terminal, from: focused()?.space };
    run("layout.select", { stack: "panel-body", child: "desk-card" });
    run("layout.show", { id: "panel" });
  }

  async checkVisit(b) {
    // A read already in flight may predate the move. Only update the panel.
    await D.loading;
    if (beside !== b) return;
    await loadDecisions();
    if (beside !== b) return;
    b.checked = true;
    decisionsChanged();
  }

  // Put the keyboard back first so a command that moves it (an agent, a pick) wins.
  inSpace(view, cmd) {
    if (this.pending || (view && view !== "space")) this.show("space", () => run(...cmd));
    else run(...cmd);
  }

  // Defer the action until the requested view shows.
  show(view, after = null) {
    board.showingJobs = false;
    if (view !== "space") leaveCard();
    board.open = board.reason = null;
    if (view !== "home") this.leaveHome();
    if (view === "home" && !find(layout(), "home")) view = "shep";
    if (this.pending) {
      this.pending.target = view;
      this.pending.after = after;
      return;
    }
    if (this.searchOverlay && view !== "home") closeOverlay(this.searchOverlay);
    this.pending = { view, target: view, at: Date.now(), after };
    setView(view);
  }

  leaveHome() {
    this.unsettle();
    board.pointer = board.frame = board.selected = null;
  }

  // Runs on every render: Herdr re-renders on any live change.
  sync() {
    const tree = layout();
    const view = viewOf(tree);
    if (!view) return view;
    if (view !== "home" && this.view === "home") this.leaveHome();
    if (this.launch) {
      this.launch = false;
      this.show("home");
    }
    // Hiding Home can arrive before either destination column shows.
    const shown = this.pending?.view === view && columns(tree, view).every(([id, on]) => !find(tree, id).hidden === on);
    const after = shown ? this.pending.after : null;
    if (shown && this.pending.target !== view) {
      // Finish one switch before starting the next, even a return to the original view.
      const { target } = this.pending;
      this.pending = null;
      // An intermediate Shep column never took the keyboard from Home.
      if (this.view !== "home") this.view = view;
      this.show(target, after);
      return view;
    }
    if (shown || Date.now() - (this.pending?.at ?? 0) > 2000) this.pending = null;
    // Start Shep once the core has listed its terminals (it lists them after the
    // layout): before that, terminals() can't tell whether Shep runs already.
    if (this.autostart && terminals().length > 0) {
      this.autostart = false;
      startShep();
    }
    const shep = shepTerminal();
    const plan = stackPlan(tree, shep, this.added);
    if (plan.set) {
      if (plan.added) this.added.add(plan.added);
      // layout.set writes the whole tree: a view switch still on its way would be undone.
      run("layout.set", { layout: this.pending ? withView(plan.set, this.pending.view) : plan.set });
    } else if (plan.select) {
      run("layout.select", { stack: "shep-stack", child: plan.select });
    }
    if (this.pending) return view;
    const f = focused();
    const ps = panes();
    const was = this.view;
    if (view === "home") {
      // Herdr's sidebar shortcut can reveal the desk controls independently.
      if (!find(tree, "sidebar").hidden) run("layout.hide", { id: "sidebar" });
    }
    // Where the keyboard is in the space, kept while the space view stays: hiding the
    // Shep view moves it on its own first.
    if (view === "space" && was === "space" && f?.space) {
      if (f.pane) this.back[f.space] = { pane: f.pane };
      else if (f.terminal && deskShown(tree, f.terminal, f.space)) this.back[f.space] = { terminal: f.terminal };
    }
    const ready =
      Boolean(shep) &&
      !plan.set &&
      Boolean(find(tree, "shep-stack")?.children?.some((c) => c.id === `shep-${shep.address}`));
    // Keep the handoff from Home pending until Shep has a block to focus.
    if (was !== "home" || view !== "shep" || ready) this.view = view;
    const space = spaces().find((s) => s.id === f?.space);
    const back = this.back[f?.space];
    const returning = was !== "space" || f?.terminal === shep?.address;
    const gone = view === "space" && returning && back?.terminal && !deskShown(tree, back.terminal, f.space);
    const to = focusPlan(view, was, f, shep, ready, gone ? null : back, ps, space);
    if (to) run("pane.focus", to);
    after?.();
    if (beside && view === "space") {
      if (f?.space === beside.space) beside.check ??= this.checkVisit(beside);
      else if (beside.check || f?.space !== beside.from) leaveCard();
    }
    return view;
  }

  render(cx) {
    const t = theme();
    switch (this.role) {
      case "desk-card":
      case "card-bar":
        return this.deskCard(t);
      case "header":
        return this.header(t).on_window_mouse_move((e) => this.followShep(e));
      case "empty":
        return this.empty(t);
      case "decisions":
        return this.decisions(t, cx).on_window_mouse_move((e, cx) => {
          F.edges.decisions = e.bounds.x + e.bounds.width;
          this.at = e.bounds;
          if (this.pointer && !e.pressed_button) this.endPress(cx);
        });
      case "routines":
        return this.routines(t).on_window_mouse_move((e) => (F.edges.routines = e.bounds.x + e.bounds.width));
      case "modal":
        return this.modal(t);
      case "discuss":
        return this.discussBar(t);
      case "nav": {
        const was = this.view;
        this.sync();
        if (!this.pending && this.view === "home" && was !== "home") {
          cx.timer.after(0, () => {
            if (this.homeKeys()) this.h.focus();
          });
        }
        return div()
          .track_focus(this.h)
          .on_key_down((e, cx) => this.homeDown(e, cx))
          .on_key_up((e, cx) => this.homeUp(e, cx));
      }
      case "settings":
        return this.settings(t);
      case "search":
        return this.search(t);
      case "home":
        return this.home(t);
    }
    // The sidebar's rail (narrower than 160px): the mark alone.
    const rail = (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;
    return h_flex()
      .size_full()
      .px(rail ? 0 : 8)
      .items_center()
      .justify_center()
      .bg(t.chrome)
      .text_size(13)
      .child(
        h_flex()
          .id("home-row")
          .h(34)
          .px(8)
          .gap(9)
          .items_center()
          .rounded(8)
          .when(!rail, (el) => el.flex_1())
          .hover((s) => s.bg(t.hover))
          .cursor_pointer()
          .tooltip(`Home (${KEY})`)
          .on_click(() => run("bercail-shep.home"))
          .child(
            div()
              .flex_1()
              .text_color(t.foreground)
              .font_medium()
              .child(rail ? "H" : "Home"),
          )
          .when(!rail, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(KEY))),
      );
  }

  deskCard(t) {
    const b = beside;
    if (!b || focused()?.space !== b.space || viewOf(layout()) !== "space") return div();
    const { token } = b.card;
    const link = (id, label) =>
      div()
        .id(id)
        .px(10)
        .py(5)
        .rounded(5)
        .bg(t.raised)
        .text_color(t.foreground)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(() => run(`bercail-shep.${id}:${token}`))
        .child(label);
    if (this.role === "card-bar")
      return h_flex()
        .size_full()
        .items_center()
        .gap(10)
        .px(10)
        .text_size(13)
        .text_color(t.muted)
        .child(link("card-toggle", cardShown(layout()) ? "Hide card" : "Show card"))
        .child("Typing here is outside Shep’s record. Answer in Decisions.");
    const panel = v_flex()
      .id("desk-decision")
      .size_full()
      .p(14)
      .gap(12)
      .text_size(14)
      .text_color(t.foreground)
      .track_focus(this.h)
      .on_mouse_down("left", () => this.h.focus())
      .on_key_down((e, cx) => {
        if (!this.h.is_focused() || e.is_held || !["n", "c"].includes(e.keystroke)) return;
        cx.stop_propagation();
        run(e.keystroke === "n" ? `bercail-shep.card-next:${token}` : "bercail-shep.show");
      })
      .overflow_y_scrollbar();
    if (!b.checked) return panel.child("Checking the desk…");
    const problem = routeProblem(b, layout());
    if (problem) return panel.child(problem).child(link("card-decisions", "Open Decisions"));
    const c = D.view.cards.find((x) => x.token === token);
    const w = cardWords(c);
    const line = (s, color = t.muted) => {
      if (s) panel.child(div().flex_none().text_color(color).child(s));
    };
    line(`${w.title} · ${w.word || (c.deadline ? w.timer : "Waiting")}`, t.ansi6);
    line(c.title, t.foreground);
    line(c.prompt, t.foreground);
    line(w.why, t.ansi3);
    for (const warning of w.warnings) line(warning, t.ansi3);
    line(w.push);
    line(c.brief);
    if (c.recommendation) line(`★ ${c.recommendation.choice}: ${c.recommendation.why}`, t.ansi6);
    if (c.advice) line(`Shep suggests ${c.advice.choice}: ${c.advice.why}`);
    for (const [i, option] of c.options.entries()) {
      line(choiceLabel(c, option), t.foreground);
      line(c.effects?.[i]);
    }
    return panel.child(link("card-decisions", "Answer in Decisions").flex_none());
  }

  // Needs you starts below a full-width heading. Wrapped rows are as tall as
  // their tallest card. A tall card is revealed at its top, as in Decisions.
  homeVisible(index, narrow) {
    const { width, height } = this.scroll.viewport_size();
    const columns = narrow ? 1 : Math.max(1, Math.floor((width - 128 + 16) / (316 + 16)));
    let top = (narrow ? 16 : 32) + this.heights.heading + 16;
    for (let i = 0; i + columns <= index; i += columns) {
      const row = board.order.slice(i, i + columns);
      top += Math.max(...row.map((id) => this.heights[id])) + 16;
    }
    const h = this.heights[board.order[index]];
    const y = this.scroll.offset().y;
    if (board.cards[index].guard) {
      // Answer is last, inside 16px padding and a 1px border. Herdr can only
      // reveal direct children, so put a scroll target beside that button.
      const bottom = top + h - 17;
      const button = this.heights[`answer-${board.order[index]}`];
      if (!(button > 0 && bottom >= button && height > 0)) return false;
      if (bottom - button >= y - 1 && bottom <= y + height + 1) return true;
      board.frame.reveal = { top: bottom - button, height: button };
      this.scroll.scroll_to_item(board.order.length + 1);
    } else {
      if (height > 0 && top >= y - 1 && top + Math.min(h, height) <= y + height + 1) return true;
      this.scroll.scroll_to_item(index + 1);
    }
    decisionsChanged();
    return false;
  }

  home(t) {
    const oneColumn = (width) => width / zoom() < 720;
    const narrow = oneColumn(this.homeWidth ?? window.viewport_size().width);
    const { shep, word, color } = shepStatus(t);
    // The whole Home block drags the window, except its controls.
    const control = (el, id, action) =>
      el
        .id(id)
        .cursor_pointer()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(typeof action === "function" ? action : () => run(action));
    const link = (id, title, action) =>
      control(div(), id, action)
        .py(6)
        .px(8)
        .rounded(5)
        .text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground).underline())
        .child(title);
    const card = (id, title, key, action, tag = "", selected = false) =>
      control(v_flex(), id, action)
        .flex_none()
        .when(narrow, (el) => el.w_full())
        .when(!narrow, (el) => el.w(316))
        .p(16)
        .gap(12)
        .rounded(6)
        .border(1)
        .border_color(selected ? t.ansi6 : t.border)
        .bg(t.raised)
        .hover((s) => s.border_color(t.ansi6).underline())
        .when(Boolean(tag), (el) => el.child(div().text_size(12).text_color(t.ansi6).child(tag)))
        .child(div().font_semibold().child(title))
        .when(Boolean(key), (el) => el.child(div().text_size(12).text_color(t.muted).child(key)));
    const line = (text, color = t.muted) => div().text_size(13).text_color(color).child(text);
    const heading = (title, color = t.foreground, size = 18) =>
      div().w_full().flex_none().text_size(size).font_semibold().text_color(color).child(title);
    const { needs, work, count, checking, without } = homeCards(this.jobs);
    const toggleJobs = (_e, cx) => {
      board.showingJobs = !board.showingJobs;
      cx.notify();
    };
    if (board.showingJobs) {
      board.order = board.cards = [];
      board.selected = board.frame = board.pointer = null;
      const rows = [];
      if (!without) rows.push(heading("Jobs unavailable · Checking again soon", t.ansi3, 14));
      else if (!without.size) rows.push(heading("No jobs without a desk", t.muted, 14));
      let last;
      for (const { project, issue, title } of without?.values() ?? []) {
        if (project !== last) rows.push(heading(project, t.muted, 14));
        last = project;
        rows.push(
          div()
            .flex_none()
            .child(title ? `${issue}: ${title}` : issue),
        );
      }
      return v_flex()
        .size_full()
        .bg(t.background)
        .text_color(t.foreground)
        .child(
          h_flex()
            .bg(t.chrome)
            .p(10)
            .child(link("board-back", "Back to Home", toggleJobs)),
        )
        .child(
          v_flex()
            .id("board-jobs")
            .flex_1()
            .min_h(0)
            .overflow_y_scrollbar()
            .p(24)
            .gap(12)
            .child(heading("Shep’s board · Without a desk"))
            .children(rows),
        );
    }
    checkHome(needs);
    board.cards = needs.map(({ card }) => card);
    board.order = board.cards.map((c) => c.token);
    if (!board.selected) board.frame = null;
    const measure =
      (id) =>
      ({ height }) => {
        const h = height / zoom();
        if (this.heights[id] !== h && board.frame) board.frame.since = Date.now();
        this.heights[id] = h;
      };
    const body = [
      heading(D.view ? `Needs you · ${board.cards.filter((c) => !c.reversed).length}` : "Needs you")
        .id("home-needs")
        .on_size_change(measure("heading")),
    ];
    if (D.error)
      body.push(heading("Decisions unavailable · Check Shep" + (D.view ? " · Showing last read" : ""), t.ansi3, 13));
    else if (!D.view) body.push(heading("Checking decisions…", t.muted, 13));
    for (const [index, { card: c, due, team }] of needs.entries()) {
      const selected = c.token === board.selected?.card.token;
      const mode = homeMode(c);
      const can = mode === "answer";
      const choice = selected ? board.selected.choice : null;
      const keys = c.guard && !homePick(c, 0) ? "2" : `1-${Math.min(9, c.options.length)}`;
      if (selected && this.selectedAt !== body.length) this.scroll.scroll_to_item(body.length);
      if (selected) {
        this.selectedAt = body.length;
        if (
          board.frame?.selected !== board.selected ||
          board.frame.moved ||
          board.frame.mode !== mode ||
          board.frame.narrow !== narrow
        )
          board.frame = {
            selected: board.selected,
            mode,
            actions: homeActions(c, mode, choice),
            narrow,
            since: Date.now(),
            visible: () => this.homeVisible(index, narrow),
          };
      }
      const left = due - Date.now();
      const timer = due === Infinity ? "Waiting" : left > 0 ? timeLeft(left) : "Due";
      const state = c.guard ? homeGuardClock(c) : c.reversed ? "Undoing" : c.defaulted ? "Shep picked" : timer;
      const tag = [KINDS[c.kind], c.target.issue, state].filter(Boolean).join(" · ");
      const detail = [c.title ? c.prompt : "", team?.join(" · ")].filter(Boolean).join("\n");
      const item = card(
        `home-${c.token}`,
        c.title || c.prompt,
        detail,
        `bercail-shep.decision:${c.token}`,
        tag,
        selected,
      ).on_size_change(measure(c.token));
      const only = !c.reversed && decisionsOnly(c);
      if (selected) {
        item.child(line("n ↓ j next · ↑ k previous", t.ansi6));
        if (choice !== null) item.child(line(`Enter answer “${c.options[choice]}” · Esc cancel`, t.foreground));
        item.child(
          h_flex()
            .items_center()
            .flex_wrap()
            .gap(4)
            .text_size(13)
            .when(only, (row) => row.child(div().child("Answer in Decisions:")))
            .when(choice === null, (row) => row.child(div().font_semibold().child("Enter")))
            .when(!only && choice === null, (row) => row.child(div().child("open")))
            .when(can, (row) => row.child(div().child(`${choice === null ? "· " : ""}${keys} ←→ select`)))
            .child(
              link(`home-discuss-${c.token}`, "d Discuss", (_e, cx) => {
                cx.stop_propagation();
                this.discuss(c.token, cx);
              }),
            ),
        );
      } else if (only) item.child(line("Answer in Decisions: Enter", t.ansi6));
      if (selected || c.guard) {
        const w = cardWords(c);
        if (w.timer && !c.guard) item.child(line(w.timer, t.foreground));
        if (c.reversed && !c.reversed.choice) item.child(line(`Waiting for Shep to undo “${c.defaulted.choice}”`));
        else if (w.state) item.child(line(w.state, t.ansi3).tooltip(w.why));
        for (const warning of w.warnings) item.child(line(warning, t.ansi3));
        if (w.push) item.child(line(w.push, t.foreground));
        if (c.recommendation) item.child(line(`★ ${c.recommendation.choice}: ${c.recommendation.why}`));
        if (c.advice) item.child(line(`Shep suggests ${c.advice.choice}: ${c.advice.why}`));
      }
      if (c.brief && (selected || !c.deadline || weighty(c))) item.child(line(c.brief));
      if (c.guard || selected || c.kind === "planning" || c.kind === "action") {
        for (const [i, option] of c.options.entries()) {
          const enabled = homePick(c, i);
          const effect =
            c.effects?.[i] ?? (i ? "The worker does not run it." : "The worker runs it once if the checks pass.");
          const label = c.guard ? `${option}: ${effect}` : choiceLabel(c, option);
          const chip = v_flex()
            .gap(2)
            .text_size(13)
            .child(
              div()
                .font_semibold()
                .child(enabled ? `${i + 1} ${label}` : label),
            );
          if (c.guard && can && !enabled)
            chip.child(
              line(
                `Allow unavailable: ${c.brief?.trim() ? cardWords(c).state || "deadline reached" : "no brief"}`,
                t.ansi3,
              ),
            );
          if (!c.guard && selected && c.effects) chip.child(div().text_size(12).child(c.effects[i]));
          if (enabled) {
            control(chip, `home-choice-${c.token}-${i}`, (_e, cx) => {
              cx.stop_propagation();
              if (c.guard && !board.focused?.()) return;
              if (homePick(c, i) && board.order.includes(c.token)) highlight(c, i);
            })
              .px(8)
              .py(4)
              .border(1)
              .border_color(t.border)
              .rounded(5)
              .hover((s) => s.border_color(t.ansi6));
            if (choice === i) chip.bg(t.solid).text_color(t.solid_foreground);
          }
          item.child(chip);
        }
      }
      if (selected && mode) {
        const frame = board.frame;
        if (!frame.actions.length) item.child(line("Pick a choice to answer"));
        if (mode === "confirm" && c.canUndo !== true) item.child(line(`Undo unavailable: ${undoUnavailable(c)}.`));
        for (const action of frame.actions)
          item.child(
            div()
              .id(`home-${action.id}-${c.token}`)
              .when(Boolean(c.guard), (el) => el.on_size_change(measure(`answer-${c.token}`)))
              .cursor_pointer()
              .rounded(5)
              .px(8)
              .py(6)
              .bg(t.solid)
              .text_color(t.solid_foreground)
              .text_size(13)
              .font_semibold()
              .on_mouse_down("left", (e, cx) => {
                cx.stop_propagation();
                board.pointer =
                  e.click_count > 1 || Date.now() - frame.since < 500 || (c.guard && !board.focused())
                    ? null
                    : { frame, action, since: frame.since };
              })
              .on_click((e, cx) => {
                cx.stop_propagation();
                const press = board.pointer;
                board.pointer = null;
                if (press?.action !== action || press.since !== frame.since || e?.click_count > 1) return;
                this.homeAnswer(press, cx);
              })
              .child(action.label),
          );
      } else if (selected && records.get(c.token)?.busy) item.child(line("Checking…"));
      body.push(item);
    }
    if (!board.selected) this.selectedAt = null;
    const reveal = board.frame?.reveal;
    if (reveal) body.push(div().absolute().left(0).top(reveal.top).w(1).h(reveal.height));
    const total = checking ? "Project unknown · Find desks with /" : (count ?? "Live desks unavailable");
    body.push(heading(`Work in progress · ${total}`));
    for (const { name, live } of work) {
      body.push(heading(name, t.muted, 14));
      for (const { id, terminal, issue, title, roles } of live) {
        body.push(
          card(
            `home-desk-${id}`,
            title || issue,
            roles.join(" · "),
            `bercail-shep.pick:${id}:${terminal}`,
            title && issue,
          ),
        );
      }
    }
    body.push(heading("Shortcuts", t.muted, 14));
    const status = h_flex()
      .items_center()
      .gap(8)
      .child(div().size(7).rounded(4).bg(color))
      .child(div().font_semibold().child("Shep"))
      .child(
        div()
          .text_color(shep ? t.muted : t.ansi3)
          .child(word),
      );
    const compose = control(h_flex(), "home-compose", "bercail-shep.show")
      .items_center()
      .gap(10)
      .px(12)
      .py(5)
      .rounded(3)
      .border(1)
      .border_color(t.border)
      .hover((s) => s.border_color(t.ansi6).bg(t.hover).underline())
      .child(div().text_color(t.ansi6).child(">"))
      .child(
        div()
          .flex_1()
          .text_color(t.muted)
          .child(shep ? "Hand Shep a job…" : "Open Shep"),
      )
      .child(div().px(4).rounded(2).bg(t.raised).text_color(t.ansi6).child("c"));
    const hints = div()
      .text_size(11)
      .text_color(t.muted)
      .child(
        `${needs.length ? `n next  ·  Enter ${board.selected?.choice != null ? "answer" : "open"}  ·  ` : ""}/ search  ·  ${KEY} Shep`,
      );
    return (
      v_flex()
        .id("home-root")
        .size_full()
        .on_window_mouse_up("left", (_e, cx) => {
          const press = board.pointer;
          if (press)
            cx.timer.after(0, () => {
              if (board.pointer === press) board.pointer = null;
            });
        })
        // Resizing lays out the existing elements without calling render again.
        .on_size_change(({ width }, cx) => {
          this.homeWidth = width;
          if (oneColumn(width) !== narrow) cx.notify();
        })
        .bg(t.background)
        .text_color(t.foreground)
        .text_size(16)
        .child(
          h_flex()
            .flex_none()
            .flex_wrap()
            .items_center()
            .px(narrow ? 8 : 12)
            .py(10)
            .bg(t.chrome)
            .border_b(1)
            .border_color(t.border)
            .text_size(12)
            .child(div().pl(8).flex_grow(1).text_size(14).font_semibold().child("bercail"))
            .child(
              link("home-board", `Without a desk · ${without?.size ?? "unknown"}`, toggleJobs).tooltip(
                "Open Shep’s board",
              ),
            )
            .child(link("home-routines", "Routines", "bercail-shep.routines"))
            .child(
              link(
                "home-settings",
                "Settings",
                shared("layout") === "bercail" ? "bercail-shep.settings" : "app.settings",
              ),
            ),
        )
        .when(Boolean(D.note), (el) => el.child(line(diagnostic(D.note), t.ansi3).px(12).py(6)))
        .when(board.failures.size > 0, (el) =>
          el.child(
            v_flex()
              .px(12)
              .py(6)
              .flex_none()
              .child(
                v_flex()
                  .id("home-refusals")
                  .max_h(160)
                  .overflow_y_scrollbar()
                  .children(
                    [...board.failures.values()].map((message) => line(diagnostic(message), t.ansi3).flex_none()),
                  ),
              )
              .child(
                h_flex().child(
                  link("home-dismiss", "Dismiss", () => {
                    board.failures.clear();
                    decisionsChanged();
                  }),
                ),
              ),
          ),
        )
        .child(
          (narrow ? v_flex() : h_flex().flex_wrap().items_start().content_start())
            .id("home-body")
            .flex_1()
            .min_h(0)
            .overflow_y_scrollbar()
            .px(narrow ? 16 : 64)
            .py(narrow ? 16 : 32)
            .gap(16)
            .track_scroll(this.scroll)
            .children(body)
            .child(card("home-shep", "Open Shep", KEY, "bercail-shep.show"))
            .child(card("home-spaces", "Go to a space", "Ctrl+Space", "bercail-shep.goto"))
            .child(card("home-search", "Find a desk or job", "/ Search desks, jobs and spaces", "bercail-shep.search")),
        )
        .child(
          (narrow ? v_flex() : h_flex().items_center().justify_between())
            .flex_none()
            .gap(narrow ? 6 : 16)
            .px(narrow ? 16 : 20)
            .py(7)
            .bg(t.chrome)
            .border_t(1)
            .border_color(t.border)
            .text_size(12)
            .when(narrow, (el) =>
              el
                .child(h_flex().items_center().justify_between().flex_wrap().gap(6).child(status).child(hints))
                .child(compose),
            )
            .when(!narrow, (el) => el.child(status).child(compose.flex_1().max_w(680)).child(hints)),
        )
    );
  }

  settings(t) {
    const close = () => closeOverlay(props().overlay);
    // A dialog, unlike a floating window, survives a layout switch.
    if (shared("layout") !== "bercail") {
      close();
      return div();
    }
    const actions = [
      ["close", "Close", close],
      [
        "herdr",
        "Open Herdr Settings",
        () => {
          this.afterSettings = ":herdr";
          close();
          run("app.settings");
        },
      ],
    ];
    const labels = { "layout.auto_review": "Review overview", "layout.focus_follows_mouse": "Focus follows mouse" };
    const machine = S.backend ? `Backend: ${S.backend}` : "This computer";
    const groups = { layout: "Configuration", models: "Model routing", rules: "Standing rules" };
    for (const [key, heading] of Object.entries(groups)) {
      const rows = this.saved?.[key];
      const empty = this.saved === undefined ? "Loading…" : "Unavailable";
      if (!rows?.length) actions.push([key, rows ? "None" : empty, null, heading]);
      rows?.forEach(({ id, value }, i) => {
        let label = value ?? empty;
        if (key === "models") label = `${id.slice(7)}: ${value ? value.join(" → ") || "Default" : empty}`;
        if (key === "layout") label = `${labels[id]}: ${value === null ? empty : value ? "On" : "Off"}`;
        actions.push([id, label, value === null ? null : (cx) => this.ask(id, cx), i ? null : heading]);
      });
    }
    const move = (step, cx) => {
      if (this.asking) return;
      do this.sel = (this.sel + step + actions.length) % actions.length;
      while (!actions[this.sel][2]);
      this.scroll.scroll_to_item(this.sel + 1);
      cx.stop_propagation();
      cx.notify();
    };
    return v_flex()
      .id("settings-host")
      .track_scroll(this.scroll)
      .when(props().embedded, (el) =>
        el.on_size_change(() => {
          if (!fitsSettings()) {
            this.afterSettings = ":compact";
            close();
          }
        }),
      )
      .size_full()
      .overflow_y_scrollbar()
      .p(16)
      .gap(12)
      .bg(t.chrome)
      .text_color(t.foreground)
      .text_size(13)
      .track_focus(this.h)
      .on_mouse_down("left", () => !this.asking && this.h.focus())
      .key_context(SETTINGS_CONTEXT)
      .on_action("settings-next", (_e, cx) => move(1, cx))
      .on_action("settings-prev", (_e, cx) => move(-1, cx))
      .on_key_down(({ keystroke: key }, cx) => {
        if (this.asking) return;
        if (key === "down" || key === "up") return move(key === "down" ? 1 : -1, cx);
        if (key === "escape") close();
        else if (key === "enter" || key === "space") actions[this.sel][2](cx);
        else return;
        cx.stop_propagation();
      })
      .child(div().font_semibold().child(`bercail · ${machine}`))
      .children(
        actions.map(([id, label, act, heading], i) =>
          v_flex()
            .id(`settings-${id}`)
            .flex_none()
            .p(8)
            .rounded(6)
            .border(1)
            .border_color(i === this.sel ? t.accent : t.border)
            .bg(t.raised)
            .when(act && !this.asking, (el) => el.hover((s) => s.bg(t.hover)).cursor_pointer())
            .on_click((_e, cx) => {
              if (!act || this.asking) return;
              this.sel = i;
              act(cx);
            })
            .when(heading, (el) => el.child(div().font_semibold().child(heading)))
            .child(label)
            .when(act && i > 1 && !this.asking, (el) => el.child(div().text_color(t.accent).child("Ask Shep")))
            .when(this.notes[id], (el) => el.child(this.notes[id].text))
            .when(this.asking?.name === id, (el) => el.gap(12).child(this.askField(t, this.asking))),
        ),
      );
  }

  pick(row) {
    row ??= searchRows(this.input.value())[0];
    if (!row) return;
    this.left = true;
    closeOverlay(props().overlay);
    run(`bercail-shep.pick:${row.id}:${row.terminal ?? ""}`);
  }

  search(t) {
    const rows = searchRows(this.input.value());
    const at = Math.max(
      0,
      rows.findIndex((r) => r.id === this.sel?.id),
    );
    this.sel = rows[at];
    if (this.reveal && rows.length) this.scroll.scroll_to_item(at);
    this.reveal = false;
    const list = v_flex().id("search-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll);
    if (!rows.length) list.child(div().p(10).text_color(t.muted).child("No matches"));
    for (const row of rows) {
      const { id, job, detail } = row;
      const selected = this.sel === row;
      list.child(
        h_flex()
          .id(`search-${id}`)
          .flex_none()
          .items_center()
          .p(8)
          .gap(8)
          .rounded(6)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .when(selected, (el) => el.bg(t.hover))
          .on_click(() => this.pick(row))
          .child(
            div()
              .w(12)
              .text_color(t.accent)
              .child(selected ? "›" : ""),
          )
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .when(Boolean(job), (el) => el.child(div().truncate().font_semibold().child(job)))
              .child(
                div()
                  .truncate()
                  .text_color(job ? t.muted : t.foreground)
                  .child(detail),
              ),
          ),
      );
    }
    return v_flex()
      .id("search")
      .size_full()
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(13)
      .track_focus(this.h)
      .on_key_down((e, cx) => {
        const key = e.keystroke;
        if (key === "escape") {
          cx.stop_propagation();
          closeOverlay(props().overlay);
        } else if (rows.length && (key === "up" || key === "down")) {
          cx.stop_propagation();
          this.sel = rows[(at + (key === "down" ? 1 : -1) + rows.length) % rows.length];
          this.reveal = true;
          cx.notify();
        }
      })
      .child(div().p(8).rounded(6).border(1).border_color(t.accent).bg(t.background).child(Input.new(this.input)))
      .child(list)
      .child(div().text_size(12).text_color(t.muted).child("↑ ↓ Select    Enter Open    Esc Close"));
  }

  // A pointer move into Shep's block (below this header, right of a shown panel) gives Shep
  // the keyboard, as a click on it does; so does a move within it while another pane has
  // it. Only while the stack shows Shep's terminal. Entering also takes the keyboard back
  // from the Decisions panel, which keeps Shep focused in Herdr's eyes. A panel shown
  // before it said where it ends is not guessed at: nothing moves.
  followShep(e) {
    if (!F.follow) return;
    const tree = layout();
    const shown = [decisionsShown(tree) && "decisions", routinesShown(tree) && "routines"].filter(Boolean);
    const left = Math.max(-Infinity, ...shown.map((role) => F.edges[role] ?? Infinity));
    const at = overBlock(e, (this.lastMove ??= {}), left);
    if (!at) return;
    const shep = shepTerminal();
    if (!shep || find(tree, "shep-stack")?.active !== `shep-${shep.address}`) return;
    if (at === "enter" || focused()?.terminal !== shep.address) run("pane.focus", { terminal: shep.address });
  }

  header(t) {
    const { shep, word, color } = shepStatus(t);
    return h_flex()
      .id("shep-head")
      .size_full()
      .px(12)
      .gap(8)
      .items_center()
      .bg(t.chrome)
      .text_size(12.5)
      .text_color(t.muted)
      .child(div().size(7).rounded(4).bg(color))
      .child(div().text_color(t.foreground).font_semibold().child("Shep"))
      .child(
        div()
          .flex_1()
          .truncate()
          .text_color(t.dim)
          .child(shep?.title || "the orchestrator for every desk"),
      )
      .child(div().text_color(color).child(word))
      .child(this.routinesToggle(t))
      .child(this.decisionsToggle(t))
      .child(
        div()
          .truncate()
          .text_size(11)
          .text_color(t.dim)
          .child(`${KEY} ${find(layout(), "home") ? "Home" : "spaces"}`),
      );
  }

  // In the header: the person's click shows or hides the Routines panel, read afresh.
  routinesToggle(t) {
    const open = routinesShown();
    return (
      div()
        .id("shep-routines-toggle")
        .flex_none()
        .px(8)
        .py(2)
        .rounded(5)
        .cursor_pointer()
        .text_color(t.dim)
        .when(open, (el) => el.bg(t.selected))
        .when(!open, (el) => el.hover((s) => s.bg(t.hover)))
        .tooltip(open ? "Hide routines" : "Show your routines")
        // The header drags the window; a press on the toggle doesn't.
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(() => {
          if (open) togglePanel(ROUTINES_ID, true);
          else showRoutines();
        })
        .child("Routines")
    );
  }

  // The Routines panel: a card per routine, each with Ask Shep.
  routines(t) {
    const list = R.view?.routines ?? [];
    const loop = R.view?.loop;
    const look = routinesLook(list);
    // Show, Ask Shep and a reload under an open field scroll their item into view once. The
    // cards stay in config order, so a reload never reorders them under an open field.
    this.items = list.flatMap((r) => (this.asking?.name === r.name ? [r.name, FIELD] : [r.name]));
    const at = this.items.indexOf(this.reveal);
    if (at >= 0) this.scroll.scroll_to_item(at);
    this.reveal = null;
    const say = (text, color = t.dim) => div().px(12).py(6).text_color(color).child(text);
    return v_flex()
      .id("routines-root")
      .size_full()
      .bg(t.background)
      .text_size(12.5)
      .text_color(t.muted)
      .child(
        h_flex()
          .h(32)
          .flex_none()
          .px(12)
          .gap(8)
          .items_center()
          .child(div().text_color(t.foreground).font_semibold().child("Routines"))
          .child(
            div()
              .flex_1()
              .truncate()
              .text_color(t.dim)
              .child(R.view ? routinesCount(list) : ""),
          )
          .when(Boolean(loop), (el) =>
            el.child(
              div()
                .flex_none()
                .text_size(11)
                .text_color(loop.running ? t.dim : t.blocked)
                .child(
                  !loop.running
                    ? "the scheduler is not running: bercail routine start"
                    : loop.last_tick
                      ? `scheduler ticked ${clock(loop.last_tick)}`
                      : "scheduler running",
                ),
            ),
          ),
      )
      .when(Boolean(look.text), (el) =>
        el.child(
          h_flex()
            .px(12)
            .pb(4)
            .gap(8)
            .items_center()
            .child(
              div()
                .id("routines-look")
                .flex_1()
                .truncate()
                .text_color(t.blocked)
                .tooltip(look.all)
                .child(`Needs a look: ${look.text}`),
            )
            .child(
              div()
                .id("routines-show")
                .flex_none()
                .px(8)
                .rounded(5)
                .bg(t.raised)
                .text_color(t.foreground)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => this.showNext(look.names, cx))
                .child("Show"),
            ),
        ),
      )
      .when(Boolean(R.error), (el) => el.child(say(`Can't read the routines: ${R.error}`, t.blocked)))
      .when(!list.length && !R.error, (el) =>
        el.child(
          say(R.view ? "No routines. Declare one as [routine.<name>] in ~/.config/bercail/config.toml." : "Loading…"),
        ),
      )
      .child(
        v_flex()
          .id("routine-list")
          .flex_1()
          .min_h(0)
          .px(10)
          .pb(10)
          .gap(ROUTINE_GAP)
          .overflow_y_scrollbar()
          .track_scroll(this.scroll)
          .children(list.flatMap((r) => this.routineCard(t, r))),
      );
  }

  // Show: the next routine that needs a look after the one shown last, from the first again
  // after the last.
  showNext(names, cx) {
    this.reveal = names[(names.indexOf(this.shown) + 1) % names.length];
    this.shown = this.reveal;
    cx.notify();
  }

  askButton(t) {
    return (id, label, enabled, onClick) =>
      div()
        .id(id)
        .flex_none()
        .px(10)
        .py(3)
        .rounded(5)
        .bg(t.raised)
        .text_color(enabled ? t.foreground : t.dim)
        .when(enabled, (el) =>
          el
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click(onClick),
        )
        .child(label);
  }

  routineCard(t, r) {
    const w = routineWords(r);
    const color =
      {
        running: t.working,
        "running, paused": t.working,
        paused: t.unknown,
        invalid: t.blocked,
        unreadable: t.blocked,
      }[w.word] ?? t.dim;
    const asking = this.asking?.name === r.name ? this.asking : null;
    // Shep's inbox takes only a name the runner can run.
    const askable = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(r.name);
    const note = this.notes[r.name];
    const button = this.askButton(t);
    const line = (text, c = t.dim) => div().text_color(c).child(text);
    const card = v_flex()
      .id(`routine-${r.name}`)
      .flex_none()
      .p(10)
      .gap(4)
      .rounded(8)
      .border(1)
      .border_color(t.border)
      .bg(t.chrome)
      .on_size_change((size) => (this.heights[r.name] = size.height / zoom()))
      // The open field is the card's bottom, drawn as the next item (FIELD).
      .when(Boolean(asking), (el) => el.pb(4).rounded_b(0).border_b(0))
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().flex_none().font_semibold().text_color(t.foreground).child(r.name))
          .child(
            div()
              .flex_1()
              .truncate()
              .text_color(t.dim)
              .child(r.schedule ?? ""),
          )
          .child(div().flex_none().text_size(11).text_color(color).child(w.word))
          .when(!asking && askable, (el) =>
            el.child(button(`routine-ask-${r.name}`, "Ask Shep", true, (_e, cx) => this.ask(r.name, cx))),
          ),
      )
      .when(Boolean(w.problem), (el) => el.child(line(w.problem, t.blocked)))
      .when(Boolean(w.next), (el) => el.child(line(w.next)))
      .when(Boolean(w.last), (el) => el.child(line(w.last, t.muted)))
      .when(Boolean(w.found), (el) => el.child(line(w.found)))
      .children(w.findings.map((f) => line(f, t.foreground)))
      .when(Boolean(w.more), (el) => el.child(line(w.more)))
      .when(Boolean(note), (el) => el.child(line(note.text, note.error ? t.blocked : t.dim)));
    return asking ? [card, this.askField(t, r)] : [card];
  }

  askField(t, r) {
    const asking = this.asking;
    const button = this.askButton(t);
    const field = h_flex()
      // Not routine-…: a routine may be named field-<another's name>.
      .id(`ask-field-${r.name}`)
      .flex_none()
      .mt(-ROUTINE_GAP) // flush against its card, over the list's gap
      .px(10)
      .pb(10)
      .gap(6)
      .items_center()
      .rounded_b(8)
      .border_l(1)
      .border_r(1)
      .border_b(1)
      .border_color(t.border)
      .bg(t.chrome)
      .on_size_change((size) => (this.heights[FIELD] = size.height / zoom()))
      // A press elsewhere while the ask is on its way (the Decisions panel, Shep) puts the
      // keyboard there: the send does not take it back.
      .on_mouse_down_out(() => (asking.away = true))
      .on_key_down((e, cx) => {
        if (e.keystroke !== "escape") return;
        cx.stop_propagation();
        this.cancelAsk(cx);
      })
      .child(div().flex_1().child(Input.new(asking.input)))
      .child(
        button(`routine-send-${r.name}`, this.sending ? "Sending…" : "Send", !this.sending, (_e, cx) => this.send(cx)),
      )
      .child(button(`routine-cancel-${r.name}`, "Cancel", !this.sending, (_e, cx) => this.cancelAsk(cx)));
    return field;
  }

  // Whether the open Ask Shep field showed whole in the last frame, by the items' heights and
  // where the list was scrolled. Its top: each item before it and its gap, less the last gap,
  // which the field's mt takes back.
  fieldShown() {
    const at = this.items.indexOf(FIELD);
    const h = this.heights[FIELD];
    if (at < 0 || h === undefined) return false;
    const top = this.items
      .slice(0, at)
      .reduce((sum, k) => sum + (this.heights[k] ?? Infinity) + ROUTINE_GAP, -ROUTINE_GAP);
    const y = this.scroll.offset().y;
    return top >= y - 1 && top + h <= y + this.scroll.viewport_size().height + 1;
  }

  // Ask Shep: a field for the person's words about this routine, with the keyboard in it,
  // scrolled into view on a card at the list's edge or taller than the list.
  ask(name, cx) {
    if (this.sending) return;
    this.asking?.input.release();
    const input = InputState.new({ placeholder: "What should change?" });
    input.on("submit", (_e, cx) => this.send(cx));
    this.asking = { name, input };
    if (this.role === "settings") this.scroll.scroll_to_item(this.sel + 1);
    else this.reveal = FIELD;
    input.focus();
    cx.notify();
  }

  // Closing the field (Esc, Cancel, a Send that lands) gives the keyboard to Shep, as Esc in
  // the Decisions panel does: the field took it, and with no pane focused before, it would
  // go nowhere.
  cancelAsk(cx) {
    if (this.sending) return;
    this.asking?.input.release();
    this.asking = null;
    if (this.role === "settings") this.h.focus();
    else focusShep();
    cx.notify();
  }

  // The person's words go to Shep's inbox through bercail, where Shep runs. A failure
  // keeps them in the field.
  send(cx) {
    const a = this.asking;
    const text = a?.input.value().trim();
    if (!text || this.sending) return;
    this.sending = true;
    a.away = false;
    cx.spawn(async (cx) => {
      let r;
      try {
        await readBackend();
        const setting = this.role === "settings";
        if (setting && !shepTerminal(terminals().filter((t) => machineOf(t.address) === S.backend)))
          throw new Error("Shep is not running");
        const args = setting ? ["--setting", a.name, "--", text] : [a.name, text];
        r = await bercail(["routine", "ask", ...args], { timeout: 30000, on: S.backend });
      } catch (e) {
        r = { code: 1, stdout: "", stderr: String(e?.message ?? e) };
      }
      this.sending = false;
      if (r.code === 0) {
        this.notes[a.name] = { text: `Sent to Shep at ${clock(new Date().toISOString())}`, error: false };
        a.input.release();
        if (this.asking === a) this.asking = null;
        if (this.role === "settings") this.h.focus();
        else if (!a.away) focusShep();
      } else {
        this.notes[a.name] = { text: `Not sent: ${r.stderr.trim() || `exit ${r.code}`}`, error: true };
      }
      if (this.role === "settings") this.scroll.scroll_to_item(this.sel + 1);
      cx.notify();
    });
  }

  // In the header: the count of open decisions, and the person's click shows or hides
  // the panel. A new decision changes the count only.
  decisionsToggle(t) {
    const n = waiting().length;
    const m = defaults().length;
    const open = decisionsShown();
    // A clock that runs out within the hour takes the defaulted count's place.
    const next = soonest();
    const near = Boolean(next) && next.ms <= NEAR_MS;
    const tail = near ? next.words : m ? `${m} defaulted` : "";
    return (
      div()
        .id("shep-decisions-toggle")
        .flex_none()
        .px(8)
        .py(2)
        .rounded(5)
        .cursor_pointer()
        .text_color(near && next.ms < SOON_MS ? t.ansi3 : n || m ? t.foreground : t.dim)
        .when(open, (el) => el.bg(t.selected))
        .when(!open, (el) => el.hover((s) => s.bg(t.hover)))
        .tooltip(open ? "Hide decisions" : "Show what Shep asks you")
        // The header drags the window; a press on the toggle doesn't.
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(() => {
          if (!find(layout(), PANEL_ID)) return;
          togglePanel(PANEL_ID, open);
          if (!open) loadDecisions();
        })
        .child(n || m ? `Decisions ${[n || "", tail].filter(Boolean).join(" · ")}` : "Decisions")
    );
  }

  // A release outside the window can be missed. Never keep drawing the pressed
  // frame after the window loses focus or a move shows the button is up.
  endPress(cx) {
    this.pointer = false;
    this.pressed = null;
    cx.notify();
  }

  // The Decisions panel: the keyboard is here once the person clicks in it; showing it
  // from the header leaves the keyboard where it was. Keys never come from a command
  // (nextCommand): only this panel.
  decisions(t, cx) {
    if (board.open) {
      this.advanceTo = null;
      if (!D.view?.cards.some((c) => c.token === board.open)) board.reason = "This revision is no longer open.";
      this.choose(board.open);
      board.open = null;
      // After the view switch gives Shep focus, show which decision was opened.
      cx.timer.after(0, () => {
        if (this.sel && decisionsShown()) this.h.focus();
      });
    }
    if (this.advanceTo) {
      const next = D.view.cards.find((c) => c.token === this.advanceTo);
      if (next && available(next) && this.canAdvance()) this.choose(next.token);
      this.advanceTo = null;
    }
    // While the left button is down nothing here moves: a reload's cards and lines, and the
    // cue and its hints, wait for the release, so the chip or button pressed stays under the
    // pointer.
    if (!this.pointer || !this.frame) this.frame = this.drawn();
    const { view, error, note, done, open, keys, hints, next } = this.frame;
    const cards = view?.cards ?? [];
    const at = cards.findIndex((c) => c.token === this.sel);
    if (at < 0) this.sel = null;
    // Herdr scrolls the least that shows the card, and a card taller than the list to its top.
    if (this.reveal && at >= 0) this.scroll.scroll_to_item(at);
    this.reveal = false;
    const checked = view?.at ? `checked ${clock(view.at)}` : D.loading ? "checking…" : "";
    this.keys = keys;
    const list = v_flex()
      .id("decision-list")
      .flex_1()
      .min_h(0)
      .px(10)
      .pb(10)
      .gap(CARD_GAP)
      .overflow_y_scrollbar()
      .track_scroll(this.scroll);
    const say = (text, color = t.dim) => div().px(12).py(6).text_color(color).child(text);
    return v_flex()
      .id("decisions-root")
      .size_full()
      .bg(t.background)
      .text_size(12.5)
      .text_color(t.muted)
      .border_t(2)
      .border_color(keys ? t.accent : t.background)
      .track_focus(this.h)
      .on_key_down((e, cx) => this.key(e, cx))
      .on_key_up((e, cx) => this.release(e, cx))
      .on_size_change((size) => (this.size = size))
      .on_mouse_down("left", (e) => {
        // Nothing moves while the button is down: the cue and a reveal wait for the release,
        // so the chip or button pressed is still under the pointer when its click lands.
        this.at = e.bounds ?? this.at;
        this.advanceTo = null;
        if (!this.h.is_focused()) this.unsettle();
        this.h.focus();
        this.pointer = true;
      })
      .on_window_mouse_up("left", (_e, cx) => {
        if (!this.pointer) return;
        if (this.pressed !== null) this.choose(this.pressed);
        this.endPress(cx);
      })
      .child(
        h_flex()
          .h(32)
          .flex_none()
          .px(12)
          .gap(8)
          .items_center()
          .child(div().text_color(t.foreground).font_semibold().child("Decisions"))
          .child(
            div()
              .flex_1()
              .truncate()
              .text_color(keys ? t.accent : t.dim)
              .child(keys ? "keys" : open),
          )
          .child(div().text_size(11).text_color(t.dim).child(checked)),
      )
      .when(Boolean(next), (el) =>
        el.child(
          h_flex()
            .px(12)
            .pb(4)
            .gap(8)
            .items_center()
            .child(
              div()
                .id("decisions-next")
                .flex_1()
                .truncate()
                .text_color(next.soon ? t.ansi3 : t.foreground)
                .tooltip(next.tip)
                .child(next.text),
            )
            .child(
              div()
                .id("decisions-show")
                .flex_none()
                .px(8)
                .rounded(5)
                .bg(t.raised)
                .text_color(t.foreground)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => {
                  this.choose(next.token);
                  this.h.focus();
                  cx.notify();
                })
                .child("Show"),
            ),
        ),
      )
      .children(
        hints
          .map((line) => line.filter(Boolean).join(" · "))
          .filter(Boolean)
          .map((x) => div().px(12).pb(4).text_color(t.dim).child(x)),
      )
      .when(Boolean(error), (el) => el.child(say(`Can't read Shep's questions: ${diagnostic(error)}`, t.blocked)))
      .when(Boolean(board.reason), (el) => el.child(say(board.reason, t.ansi3)))
      .when(Boolean(note), (el) => el.child(say(diagnostic(note), t.blocked)))
      .when(Boolean(done), (el) => el.child(say(done.text)))
      .children(
        this.frame.failures.map(([token, message]) =>
          h_flex()
            .items_center()
            .pr(12)
            .child(say(diagnostic(message), t.blocked).flex_1())
            .child(
              div()
                .id(`decision-dismiss-${token}`)
                .cursor_pointer()
                .on_click(() => {
                  failures.delete(token);
                  decisionsChanged();
                })
                .child("Dismiss"),
            ),
        ),
      )
      .when(!cards.length && !error, (el) => el.child(say(view ? "Nothing waits on you." : "Loading…")))
      .child(list.children(cards.map((c) => this.card(t, c, keys && c.token === this.sel))));
  }

  // What the Decisions panel draws from: the ledger as loaded, the Next line, and the cue
  // with the keys the chosen card takes when the panel has the keyboard.
  drawn() {
    const view = D.view;
    const cards = view?.cards ?? [];
    const keys = this.h.is_focused();
    const c = cards.find((x) => x.token === this.sel);
    const [mine, any] = c ? cardKeys(c, this.choiceOf(c), records.get(c.token)?.busy) : [[], []];
    // The Next line names the soonest clock; the cards keep the ledger's order.
    const first = soonest(cards);
    const w = first && cardWords(first.card);
    const next = first && {
      token: first.card.token,
      text: `Next: ${first.words} (${w.where})`,
      tip: `${w.title} · ${w.timer}`,
      soon: first.ms < SOON_MS,
    };
    const hints = keys
      ? [
          mine,
          [
            ...any,
            cards.length > (c ? 1 : 0) && "↑↓ card",
            Boolean(next) && "n next",
            Boolean(shepTerminal()) && "Esc Shep",
          ],
        ]
      : [[cards.length > 0 && "Click a card to use keys"]];
    const open = counts(waiting().length, defaults().length);
    return {
      view,
      error: D.error,
      note: D.note,
      done: D.done,
      records: new Map(records),
      failures: [...failures],
      open,
      keys,
      hints,
      next,
    };
  }

  // The keys act on the chosen card once it shows.
  choose(token) {
    this.sel = token;
    this.reveal = true;
  }

  // Focus can leave between the reply and the next frame.
  canAdvance() {
    return !this.pointer && this.h.is_focused() && window.is_window_active() && decisionsShown();
  }

  // Choose from the cards already here, never one arriving in the refresh.
  advance(aim) {
    if (this.aim() !== aim || !this.canAdvance()) return;
    const cards = D.view.cards;
    const at = cards.findIndex((c) => c.token === this.sel);
    for (let i = 1; i < cards.length; i++) {
      const next = cards[(at + i) % cards.length];
      if (available(next)) {
        this.advanceTo = next.token;
        return;
      }
    }
  }

  // Whether a key may record on the card at `at`: only while it shows, by the cards'
  // heights and where the list is scrolled. A card taller than the list shows once its top,
  // title and prompt do. Else it is revealed, and the next press records. In a window too
  // small for the panel, which Herdr then cuts off on either side, nothing shows.
  inView(cards, at) {
    let top = 0;
    for (const c of cards.slice(0, at)) top += (this.heights[c.token] ?? Infinity) + CARD_GAP;
    const { token } = cards[at];
    const h = this.heights[token];
    const y = this.scroll.offset().y;
    const view = this.scroll.viewport_size().height;
    const end = y + view + 1;
    const win = window.viewport_size();
    const cut =
      !this.size || this.at.x + this.size.width > win.width + 1 || this.at.y + this.size.height > win.height + 1;
    const shows = !cut && top >= y - 1 && (top + h <= end || (h > view && top + CARD_PAD + this.heads[token] <= end));
    if (!shows) this.choose(token);
    return shows;
  }

  choiceOf(c) {
    return this.picked[c.token] ?? startChoice(c);
  }

  // On a default, the picked choice when it is not the default's: what Reverse goes to.
  otherChoice(c) {
    const at = this.choiceOf(c);
    return c.defaulted && at !== null && c.options[at] !== c.defaulted.choice ? c.options[at] : null;
  }

  // A key either runs now or records on release for the card it was pressed on.
  // With no card chosen, ↓ chooses the first and ↑ the last; n
  // chooses the card on the Next line.
  action(k, cx) {
    const cards = D.view?.cards ?? [];
    const at = cards.findIndex((x) => x.token === this.sel);
    const c = cards[at];
    const n = c?.options?.length ?? 0;
    const does = (run) => ({ run });
    const pick = (i) => does(() => pickable(c) && (this.picked[c.token] = i));
    const move = (to) => does(() => this.choose(cards[to].token));
    if ((k === "down" || k === "j") && cards.length) return move(at < 0 ? 0 : Math.min(cards.length - 1, at + 1));
    if ((k === "up" || k === "k") && cards.length) return move(at < 0 ? cards.length - 1 : Math.max(0, at - 1));
    if (k === "escape") {
      const shep = shepTerminal();
      return shep ? does(() => run("pane.focus", { terminal: shep.address })) : null;
    }
    // n goes to the card the Next line names as drawn, never one it does not show yet.
    if (k === "n") {
      const token = this.frame?.next?.token;
      return cards.some((x) => x.token === token) ? does(() => this.choose(token)) : null;
    }
    if (!c) return null;
    const i = pickIndex(k, n, this.choiceOf(c));
    if (i !== null) return pick(i);
    if (k === "d") return does(() => this.discuss(c.token, cx));
    const f = { enter: this.accept, o: this.confirm, r: this.reverse, x: this.closeCard, a: this.reask }[k];
    return f ? { record: f, card: c } : null;
  }

  // The card and choice a key that records would act on now.
  aim() {
    const c = (D.view?.cards ?? []).find((x) => x.token === this.sel);
    return c ? `${c.token} ${this.choiceOf(c)}` : null;
  }

  // A key held down repeats onto whatever it reaches next, so a repeat does nothing: one
  // Herdr marks held, a press with no release since the last, or one right after a release
  // (X11's autorepeat can send a release and a press together; a person takes longer).
  // Until the panel is settled no key but Esc acts: a press may be the repeat of a key held
  // down elsewhere, which Herdr does not mark under X11.
  key(e, cx) {
    const was = this.presses[e.key] ?? { down: false, up: 0 };
    const repeat = e.is_held || was.down || Date.now() - was.up < REPEAT_MS;
    const a = this.action(e.keystroke, cx);
    // Keep the choice fixed under a held button and until the next card is drawn.
    const acts = a && !repeat && !this.pointer && ((this.settled && !this.advanceTo) || e.keystroke === "escape");
    // A key that records waits for its release: what it was pressed for, to check then.
    const pressed = acts && a.record ? { ...a, choice: this.choiceOf(a.card), at: Date.now() } : null;
    this.presses[e.key] = { down: true, up: was.up, pressed };
    if (!a) return;
    cx.stop_propagation();
    if (!acts || a.record) return;
    a.run();
    cx.notify();
  }

  // A key that records acts on its release: after one short press of it, with no modifier
  // (Shift+Enter is not Enter), for the card and choice it was pressed for. A key held long
  // enough to repeat does nothing.
  release(e, cx) {
    const was = this.presses[e.key];
    this.presses[e.key] = { down: false, up: Date.now() };
    if (was?.down) this.settled = true;
    const p = was?.pressed;
    if (!p || this.pointer || Date.now() - p.at >= HOLD_MS) return;
    const cards = D.view.cards;
    const at = cards.findIndex((c) => c.token === p.card.token);
    if (at >= 0 && (this.sel !== p.card.token || p.choice !== this.choiceOf(p.card) || !this.inView(cards, at))) return;
    // As with a click, record checks the pressed revision even if it left the panel.
    cx.stop_propagation();
    p.record.call(this, p.card, cx);
    cx.notify();
  }

  // The keys start over when the panel or the window loses the keyboard (init's timer looks):
  // a key pressed elsewhere may still be down when it comes back.
  unsettle() {
    if (this.role === "nav" && board.selected?.card.guard && board.selected.choice !== null) {
      board.pointer = board.frame = null;
      board.selected = { card: board.selected.card, choice: null };
      decisionsChanged();
    }
    this.presses = {};
    this.settled = false;
  }

  card(t, c, on) {
    const w = cardWords(c);
    const color = c.status === "fresh" ? t.dim : c.status === "stale" ? t.blocked : t.unknown;
    const record = this.frame.records.get(c.token);
    const busy = record?.busy;
    const can = pickable(c) && !busy;
    const note = busy === "checking" && !this.frame.error ? null : record?.note;
    const at = this.choiceOf(c);
    const other = this.otherChoice(c);
    const rec = c.recommendation;
    const brief = briefShown(c, this.more.has(c.token));
    const button = (id, label, enabled, onClick, tip = null) =>
      div()
        .id(id)
        .min_w_0()
        .when(Boolean(tip), (el) => el.tooltip(tip))
        .px(10)
        .py(3)
        .rounded(5)
        .bg(t.raised)
        .text_color(enabled ? t.foreground : t.dim)
        .when(enabled, (el) =>
          el
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click(onClick),
        )
        .child(label);
    // An effect can run to several lines. Give each such choice the full width.
    const chip = (o, j) =>
      (c.effects ? v_flex().gap(2) : div())
        .id(`decision-choice-${c.token}-${j}`)
        .min_w_0()
        .tooltip(o)
        .px(9)
        .py(2)
        .rounded(5)
        .border(1)
        .border_color(t.border)
        .when(j === at && pickable(c), (el) => el.bg(t.solid).text_color(t.solid_foreground))
        .when(j !== at || !pickable(c), (el) => el.text_color(pickable(c) ? t.foreground : t.dim))
        .when(can, (el) =>
          el.cursor_pointer().on_click((_e, cx) => {
            this.choose(c.token);
            this.picked[c.token] = j;
            this.h.focus();
            cx.notify();
          }),
        )
        .child(`${j + 1} ${choiceLabel(c, o)}`)
        .when(Boolean(c.effects), (el) => el.child(div().text_size(12).child(c.effects[j])));
    // A guard card's left edge. The card's one border color shows the selection, so the edge
    // is a stripe over it.
    const stripe = () =>
      div().id(`decision-guard-${c.token}`).absolute().top(0).bottom(0).left(0).w(3).rounded_l(7).bg(t.blocked);
    // A press anywhere on the card chooses it, as a click on a choice or a button does: on the
    // press, so the card under the pointer then is the one chosen; it is revealed on release.
    return v_flex()
      .id(`decision-${c.token}`)
      .on_size_change((size) => (this.heights[c.token] = size.height / zoom()))
      .relative()
      .flex_none()
      .p(CARD_PAD)
      .gap(6)
      .rounded(8)
      .border(1)
      .border_color(on ? t.solid : t.border)
      .bg(t.chrome)
      .on_mouse_down("left", () => {
        this.sel = this.pressed = c.token;
      })
      .when(c.kind === "guard", (el) => el.child(stripe()))
      .child(
        v_flex()
          .id(`decision-head-${c.token}`)
          .on_size_change((size) => (this.heads[c.token] = size.height / zoom()))
          .gap(6)
          .child(
            h_flex()
              .flex_wrap()
              .gap(8)
              .items_center()
              .text_size(12)
              // The title grows from its own width, so in a narrow panel the clock wraps under it.
              .child(div().flex_grow(1).truncate().text_color(t.muted).child(w.title))
              .when(Boolean(w.timer), (el) =>
                el.child(
                  // On a row of its own, it is as wide as the row at most, its words wrapping.
                  div()
                    .min_w_0()
                    .ml_auto()
                    .text_right()
                    .text_color(w.timer === "no deadline" ? t.dim : t.foreground)
                    .child(w.timer),
                ),
              ),
          )
          .when(Boolean(w.state), (el) =>
            el.child(div().id(`decision-state-${c.token}`).truncate().text_color(color).tooltip(w.why).child(w.state)),
          )
          .child(div().font_semibold().text_color(t.foreground).child(c.prompt)),
      )
      .when(Boolean(rec), (el) => el.child(div().text_color(t.muted).child(`★ ${rec.choice}: ${rec.why}`)))
      .when(Boolean(c.brief), (el) => el.child(div().text_color(t.muted).child(brief.text)))
      .when(Boolean(brief.more), (el) =>
        el.child(
          h_flex().child(
            div()
              .id(`decision-more-${c.token}`)
              .text_size(11)
              .text_color(t.dim)
              .cursor_pointer()
              .on_click((_e, cx) => {
                if (!this.more.delete(c.token)) this.more.add(c.token);
                cx.notify();
              })
              .child(brief.more),
          ),
        ),
      )
      .when(Boolean(w.push), (el) => el.child(div().text_color(t.foreground).child(w.push)))
      .when(c.options?.length > 0 && !c.reversed && !c.landing, (el) =>
        el.child((c.effects ? v_flex() : h_flex().flex_wrap()).gap(6).children(c.options.map(chip))),
      )
      .when(!c.options?.length, (el) => el.child(div().text_color(t.dim).child("No choices: answer Shep in chat.")))
      .children(w.warnings.map((x) => div().text_color(t.unknown).child(x)))
      .when(Boolean(note), (el) => el.child(div().text_color(t.blocked).child(diagnostic(note))))
      .when(busy === "checking", (el) =>
        el.child(
          div()
            .text_color(t.dim)
            .child(this.frame.error ? "Waiting for a fresh check." : "Checking…"),
        ),
      )
      .child(
        h_flex()
          .flex_wrap()
          .justify_end()
          .gap(8)
          .items_center()
          .child(div().flex_none().text_size(11).text_color(t.dim).child(w.asked))
          // The buttons sit right; in a narrow panel they wrap under the time.
          .child(div().flex_1())
          .when(Boolean(c.target?.url), (el) =>
            el.child(button(`decision-trail-${c.token}`, "Open trail", true, (_e, cx) => cx.open_url(c.target.url))),
          )
          .child(
            button(`decision-discuss-${c.token}`, c.discussed ? "Continue discussion" : "Discuss", true, (_e, cx) =>
              this.discuss(c.token, cx),
            ),
          )
          .when(reaskable(c), (el) =>
            el.child(
              button(
                `decision-reask-${c.token}`,
                busy === "reask" ? "Asking…" : c.refreshing ? "Asked again" : "Ask again",
                !busy,
                (_e, cx) => this.reask(c, cx),
              ),
            ),
          )
          .when(closable(c), (el) =>
            el.child(
              button(`decision-close-${c.token}`, busy === "closed" ? "Closing…" : "Close", !busy, (_e, cx) =>
                this.closeCard(c, cx),
              ),
            ),
          )
          .when(Boolean(c.defaulted) && !c.reversed, (el) =>
            el
              .child(
                button(
                  `decision-reverse-${c.token}`,
                  busy === "reversed" ? "Reversing…" : other ? `Reverse to ${other}` : "Reverse",
                  confirmable(c) && !busy,
                  (_e, cx) => this.reverse(c, cx),
                  w.why,
                ),
              )
              .child(
                button(
                  `decision-ok-${c.token}`,
                  busy === "ok" ? "Recording…" : `OK ${c.defaulted.choice}`,
                  confirmable(c) && !busy,
                  (_e, cx) => this.confirm(c, cx),
                  w.why,
                ),
              ),
          )
          .when(c.options?.length > 0 && !c.defaulted && !c.landing, (el) =>
            el.child(
              button(
                `decision-accept-${c.token}`,
                busy === "answer" ? "Answering…" : at === null ? "Pick a choice" : `Answer ${c.options[at]}`,
                can && at !== null && takes(c, c.options[at]),
                (_e, cx) => this.accept(c, cx),
                at === null ? null : c.options[at],
              ),
            ),
          ),
      );
  }

  // The person's pick.
  accept(c, cx) {
    const at = this.choiceOf(c);
    if (at === null || c.defaulted || c.landing) return;
    this.record(c, { choice: c.options[at] }, cx);
  }

  // The person's OK on a default: it becomes their pick.
  confirm(c, cx) {
    if (confirmable(c)) this.record(c, { outcome: "ok" }, cx);
  }

  // The person's Reverse on a default: to the picked choice when it is another, else none.
  reverse(c, cx) {
    const choice = this.otherChoice(c);
    if (confirmable(c)) this.record(c, { outcome: "reversed", ...(choice ? { choice } : {}) }, cx);
  }

  // The person's Close: the card leaves the panel with no answer; a default stays Shep's.
  closeCard(c, cx) {
    if (closable(c)) this.record(c, { outcome: "closed" }, cx);
  }

  // The person's Ask again on a stale card: Shep hears what changed, and nothing is answered.
  reask(c, cx) {
    if (reaskable(c))
      this.record(
        c,
        { outcome: "reask" },
        cx,
        "Shep was asked to refresh the card and ask again; this answered nothing.",
      );
  }

  // A pick, an OK, a Reverse, a Close or an Ask again: once per card at a time, recorded
  // on the machine with the ledger. `done`: what the panel says once it is accepted.
  record(c, fields, cx, done = null) {
    // A reload replaces even unchanged cards while a press holds the old frame.
    // Keep the choice the person saw, but check it against the current revision.
    const current = D.view.cards.find((card) => card.token === c.token);
    const onHome = this.role !== "decisions";
    if (records.get(c.token)?.busy) return;
    if (fields.outcome === "closed" || fields.outcome === "reask") {
      if (!current || !closable(current) || (fields.outcome === "reask" && !reaskable(current))) return;
    } else if (
      !current ||
      !closable(current) ||
      (fields.outcome
        ? !confirmable(current)
        : current.defaulted ||
          (weighty(current) && !weighty(c)) ||
          !takes(current, fields.choice) ||
          !takes(c, fields.choice))
    ) {
      return late(c, current, onHome);
    }
    // The watcher can retire the card before the reply. Remember its neighbours now.
    const i = board.order.indexOf(c.token);
    const resume = onHome && [...board.order.slice(i + 1), ...board.order.slice(0, i)];
    const aim = !fields.outcome && this.sel === c.token ? this.aim() : null;
    records.set(c.token, { busy: fields.outcome ?? "answer" });
    D.note = null;
    decisionsChanged();
    const input = JSON.stringify({
      requestId: `panel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      token: c.token,
      ...fields,
      source: "panel picker",
    });
    cx.spawn(async (cx) => {
      let note = null;
      let failure = null;
      let refused = false;
      try {
        await readBackend();
        const r = await bercail(["shep", "question", "answer", input], { timeout: 60000, on: S.backend });
        if (r.code !== 0) throw new Error(r.stderr.trim() || `exit ${r.code}`);
        const out = JSON.parse(r.stdout);
        if (typeof out?.accepted !== "boolean") throw new Error("no answer from bercail");
        if (!out.accepted) {
          note = `Not recorded: ${out.reason ?? "no answer from bercail"}.`;
          refused = fields.outcome !== "closed";
          if (refused) failure = refusal(c, note);
        }
      } catch (e) {
        const reason = String(e?.message ?? e);
        note = `Couldn't confirm: ${reason}`;
        // Close reports a settled revision on stderr, not as an accepted:false reply.
        if (fields.outcome !== "closed" || !/question is (answered|withdrawn|superseded)\b/.test(reason))
          failure = `${cardWords(c).title}: couldn't confirm “${c.prompt}”: ${reason}`;
      }
      D.done = !note && done ? { token: c.token, text: done } : null;
      if (onHome) {
        if (failure) board.failures.set(c.token, failure);
        else if (!board.selected || board.selected.card.token === c.token) {
          board.selected = board.frame = null;
          board.resume = resume;
        }
      }
      if (records.has(c.token)) {
        records.set(c.token, { busy: "checking", note, failure, refused });
        if (!note && aim) this.advance(aim);
      } else if (failure) failures.set(c.token, failure); // the watcher saw the card leave before the reply
      decisionsChanged();
      await loadDecisions();
      cx.notify();
    });
  }

  // The person's click or d: the question's branch, in a dialog over the window.
  discuss(token, cx) {
    if (openingDiscussions.has(token)) return;
    openingDiscussions.add(token);
    cx.spawn(async () => {
      try {
        await openDiscuss(token);
        D.note = null;
      } catch (e) {
        D.note = `Discuss did not open: ${String(e?.message ?? e)}`;
      } finally {
        openingDiscussions.delete(token);
      }
      decisionsChanged(); // Home holds the card, nav holds the keyboard.
    });
  }

  // The Discuss dialog's bar: which question, how to answer, and ✕. A card gone from the
  // panel (answered, defaulted or withdrawn meanwhile), or a land card already shipped, has
  // nothing left to answer.
  discussBar(t) {
    const { token, overlay } = props() ?? {};
    const c = (D.view?.cards ?? []).find((x) => x.token === token);
    return h_flex()
      .size_full()
      .px(12)
      .gap(8)
      .items_center()
      .bg(t.chrome)
      .border_b(1)
      .border_color(t.border)
      .text_size(12.5)
      .text_color(t.muted)
      .child(div().flex_none().font_semibold().text_color(t.foreground).child("Discuss"))
      .child(
        div()
          .flex_1()
          .truncate()
          .text_color(t.dim)
          .child(c?.prompt ?? ""),
      )
      .child(
        div()
          .flex_none()
          .text_size(11)
          .text_color(t.dim)
          .child(
            c?.landing
              ? "read-only branch · you shipped it; Shep tells you how it ends"
              : c?.guard || c?.kind === "land"
                ? "Discuss here · answer on the panel card"
                : c?.reversed
                  ? "read-only branch · you reversed its default"
                  : c?.defaulted
                    ? "read-only branch · it defaulted; /pick OKs or reverses it, closing tells Shep"
                    : c
                      ? "read-only branch · /pick answers"
                      : "read-only branch",
          ),
      )
      .child(
        div()
          .id("discuss-close")
          .px(8)
          .py(2)
          .rounded(5)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Back, without answering")
          .on_click(() => closeOverlay(overlay))
          .child("✕"),
      );
  }

  empty(t) {
    const missing = S.found === false;
    const busy = S.starting || S.found === null;
    const act = (cx, f) =>
      cx.spawn(async (cx) => {
        await f();
        cx.notify();
      });
    const button = (id, label, f) =>
      div()
        .id(id)
        .px(14)
        .py(6)
        .rounded(6)
        .bg(t.solid)
        .text_color(t.solid_foreground)
        .hover((s) => s.opacity(0.85))
        .on_click((_e, cx) => act(cx, f))
        .child(label);
    const body = v_flex()
      .size_full()
      .items_center()
      .justify_center()
      .gap(10)
      .px(24)
      .bg(t.background)
      .text_color(t.muted)
      .text_size(13);
    if (missing) {
      return body
        .child(
          div()
            .text_color(t.foreground)
            .font_semibold()
            .child(S.backend ? `bercail is not installed on ${S.backend}` : "bercail is not installed"),
        )
        .child(
          div()
            .max_w(460)
            .text_center()
            .child("Shep starts with bercail shep run. Install bercail (bercail.dev), then check again."),
        )
        .child(button("shep-check", "Check again", checkBercail))
        .child(div().text_color(t.dim).text_size(12).child("Your spaces work without it: pick one on the right."))
        .when(Boolean(S.checkError), (el) =>
          el.child(div().max_w(460).text_center().text_color(t.blocked).text_size(12).child(S.checkError)),
        );
    }
    if (busy) return body.child("Starting Shep…");
    return body
      .child(div().text_color(t.foreground).font_semibold().child("Shep is not running"))
      .child(button("shep-start", "Start Shep", startShep))
      .child(div().text_color(t.dim).text_size(12).child("Runs Shep on Pi, in its own session."))
      .when(Boolean(S.error), (el) =>
        el.child(div().max_w(460).text_center().text_color(t.blocked).text_size(12).child(S.error)),
      );
  }

  // The bar of an agent opened in a dialog. Its terminal is the one in its pane or
  // desk: typing here types there. Closing puts the keyboard back where it was.
  modal(t) {
    const { terminal, overlay } = props() ?? {};
    const k = terminals().find((x) => x.address === terminal);
    const a = agents().find((x) => x.address === terminal);
    const status = a?.status ?? (k?.status === "error" ? "blocked" : k?.status) ?? null;
    const color = t[status] ?? t.dim;
    const spaceId = a?.space ?? qualify(k?.labels?.["bercail.space"], machineOf(k?.address)) ?? null;
    const space = spaces().find((s) => s.id === spaceId);
    const desk = { agent: "Desk", explore: "Explore session" }[k?.labels?.["bercail.role"]];
    const pic = icon(k?.program ?? a?.program, 14, t.foreground);
    const button = (id, label, onClick) =>
      div()
        .id(id)
        .px(8)
        .py(2)
        .rounded(5)
        .text_color(t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(onClick)
        .child(label);
    return h_flex()
      .size_full()
      .px(12)
      .gap(8)
      .items_center()
      .bg(t.chrome)
      .border_b(1)
      .border_color(t.border)
      .text_size(12.5)
      .text_color(t.muted)
      .child(div().size(7).flex_none().rounded(4).bg(color))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(
        div()
          .flex_none()
          .font_semibold()
          .text_color(t.foreground)
          .child(desk || k?.name || a?.program?.name || k?.program?.name || terminal || ""),
      )
      .when(Boolean(space), (el) =>
        el.child(div().flex_none().max_w(220).truncate().text_color(t.dim).child(space.name)),
      )
      .child(
        div()
          .flex_1()
          .truncate()
          .text_color(t.dim)
          .child(a?.title ?? k?.title ?? ""),
      )
      .when(Boolean(status), (el) => el.child(div().flex_none().text_color(color).child(status)))
      .when(Boolean(space), (el) =>
        el.child(
          button("modal-space", "Show in space", () => {
            this.left = true;
            closeOverlay(overlay);
            run("space.select", { id: space.id });
            if (viewOf(layout())) setView("space");
            if (!desk) run("agent.focus", { terminal });
          }),
        ),
      )
      .child(button("modal-close", "✕", () => closeOverlay(overlay)));
  }

  // The dialog closed (✕, a click beside it, its terminal ended): the keyboard goes
  // back where it was, unless "Show in space" took it elsewhere.
  async close() {
    if (this.role === "settings") {
      if (shared("layout") === "bercail") run(`bercail-shep.settings-closed${this.afterSettings ?? ""}`);
      return;
    }
    if (this.role === "search") {
      this.input.release();
      if (!this.left) run("bercail-shep.search-closed");
      return;
    }
    if (this.role === "discuss") return this.discussClosed();
    if (this.role !== "modal" || this.left) return;
    this.restoreFocus();
  }

  // The keyboard back where it was before the dialog opened.
  restoreFocus() {
    const back = props()?.back;
    if (back?.pane && panes().some((p) => p.pane === back.pane)) run("pane.focus", { pane: back.pane });
    else if (back?.terminal && terminals().some((x) => x.address === back.terminal && x.state === "live")) {
      run("pane.focus", { terminal: back.terminal });
    }
  }

  // The Discuss dialog closed (✕, or its Pi ended after /pick): end the branch's Pi
  // (it continues on the next open) and tell Shep, which the closed op skips when a
  // pick already did. Both run where the branch and the ledger are. Herdr drops this
  // copy as it closes, and a call it started then never settles: both start at once,
  // and the panel's own copies reload it, or a load would stay in flight for good.
  async discussClosed() {
    const { terminal, token, opening } = props() ?? {};
    await readBackend();
    exec("hc", ["kill", terminal], { timeout: 10000 }).catch(() => {});
    bercail(["shep", "question", "closed", token, opening], { timeout: 30000, on: S.backend }).catch(() => {});
    this.restoreFocus();
  }
}
