// Desks, based on Herdr's spaces mod 0.1.18. Only a desk shows the list:
// one row per live team under its repo, then Herdr's rows for Other spaces.
// The sidebar uses Shep's search and the desk's visit command, not a separate picker.
// - review-next (Ctrl+Shift+J) and Reviews use `bercail shep queue --json`.
// - adoptedNames: a space bercail made with no window on its machine gets the name
//   on its Shell's bercail.space_name label, and its first tab is called Shell.
// - ordered: a repo's worktrees nest under the space made in its checkout, not the first
//   space whose shell is there now.
// - git (AT_ONCE, RETRY, tries; check, due, ordered): four places at a time globally
//   (Herdr uses six), leaving room in a remote core's 16 execs for other mods. A refused
//   look keeps what it showed and is asked again within seconds; a machine's spaces
//   are not reordered while one of its places has no answer yet.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { spaces, machines, panes, run, openOverlay, closeOverlay, exec, hc, theme, shared, setShared, watchFolder, window, layout, focused, home, nextCommand, notify, props, readTextFile, terminals } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// New space and review-next also work from Shep.
function spaceView() {
  if (!find(layout(), "shep")) return;
  run("layout.hide", { id: "shep" });
  run("layout.show", { id: "work" });
}
const select = (id) => { run("space.select", { id }); spaceView(); };
const newSpace = (args) => { run("space.new", args); spaceView(); };

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const rowHeight = ({ tree }) => (tree ? 28 : 30);
const RAIL_CELL = 32;
// A space's name and its git tail never shrink below this, so a short one ("api")
// stays readable instead of turning into an ellipsis next to a long branch.
const SIDE_MIN = 48;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
// A desk belongs to the worktree it was made in, even when its Shell moves.
const where = (s, ps, desks) => JSON.stringify([s.machine ?? null, (desks.has(s.id) && s.folder) || place(s, ps)]);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// A repo's name from its git folder: the folder holding .git, a bare repo's own
// name, or the folder holding a hidden bare repo (<project>/.bare).
const repoName = (common) => {
  if (common.endsWith("/.git")) return base(common.slice(0, -5));
  const own = base(common);
  return own === ".bare" ? base(common.slice(0, -own.length - 1)) : own.replace(/\.git$/, "");
};
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// Places looked at together (two git runs each). All at once, a few hundred spaces
// run out of the app's open files (256 when started from the Dock on macOS) or
// past a machine core's 16 running execs, and those spaces wait for FALLBACK.
const AT_ONCE = 4;
// A place git couldn't answer for is asked again after this, doubling up to FALLBACK.
const RETRY = 2000;

// Both runs, finished: a place isn't done while one of its runs still holds a slot.
async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

// What a stored color name looks like on an avatar (the same in every mod
// that draws space avatars): one strong color per hue, light and dark alike.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

// Keep the whole leading emoji in the avatar (same rule in spaces and picker).
// Newer pictographs such as 🖥 may be drawn as emoji without VS16. A trailing
// selector, modifier or joiner can signal that we matched only part of a glyph.
const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;
function spaceAvatar(name) {
  return EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?");
}

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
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
// name ids as box does (sp1 there is box/sp1 here).
export const qualify = (raw, machine) => (machine && raw ? `${machine}/${raw}` : raw);
export const machineOf = (address) => (address?.includes("/") ? address.slice(0, address.indexOf("/")) : null);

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

// --- review queue ---------------------------------------------------------------
// bercail's queue is the source: this reads `bercail shep queue --json` (about eight
// seconds of bd and gh), on the backend when there is one, every five minutes, and
// after a desk's status changes at most every 30 seconds, and shares it as REVIEW for
// every copy. It never decides what
// waits, and nothing it reads moves the view or the keyboard: only review-next and a
// click do.
const REVIEW = "bercail.review"; // { q: the last queue read, or null; backend: where q was read; error: the last read's; missing: no bercail }
const REVIEW_EVERY = 300000;
const REVIEW_SOON = 30000;
// A queue older than this reads as stale: three reads missed.
export const STALE = 3 * REVIEW_EVERY;

const lines = (item) => item.lines ?? item.change?.lines ?? 0;
// Waits on your LGTM: its policy says so, whatever bd could tell of its state.
const lgtm = (item) => Boolean(item.counts && item.change?.review === "required");
const size = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));

// How long since an ISO time, shortly: 5m, 3h, 2d.
export function ago(iso, now) {
  const ms = now - Date.parse(iso ?? "");
  if (!(ms >= 0)) return "";
  const m = Math.floor(ms / 60000);
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
}

// The queue's items in its order, each with its space: the desk's or the handoff's
// space id, else the space whose folder is the item's worktree. `ps`: panes().
// `backend`: the machine the queue was read on (null: this computer). Its ids and
// folders are that machine's, so a space elsewhere is never matched by folder.
export function reviewRows(q, sp, ps, backend = null) {
  const there = (s) => (s.machine ?? null) === backend;
  return (q?.items ?? []).map((item) => ({
    item,
    space:
      (item.space && sp.find((s) => s.id === qualify(item.space, backend))) ||
      (item.path && sp.find((s) => there(s) && (place(s, ps) === item.path || s.folder === item.path))) ||
      null,
  }));
}

// The space after `current` among the spaces with work that waits, in queue order;
// the first when `current` has none. null when nothing waits in a space.
export function nextReview(rows, current) {
  const ids = [...new Set(rows.filter((r) => r.item.counts && r.space).map((r) => r.space.id))];
  return ids.length ? ids[(ids.indexOf(current) + 1) % ids.length] : null;
}

// A trail change's open findings, shortly: "3 findings", "1 finding".
const findings = (item) => `${item.findings.open} finding${item.findings.open === 1 ? "" : "s"}`;

// Where the queue stands: "as of 14:02", stale, or the error.
export function reviewStatus(r, now) {
  if (!r?.q) return { text: r?.error ? `queue unread: ${r.error}` : "queue not read yet", bad: Boolean(r?.error) };
  const at = Date.parse(r.q.at);
  const d = new Date(at);
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const old = !(now - at <= STALE);
  const text = `as of ${time}` + (old ? `, stale (${ago(r.q.at, now)} old)` : "") + (r.error ? `; last read failed: ${r.error}` : "");
  return { text, bad: old || Boolean(r.error) };
}

// Spaces bercail made with no window on their machine (config/worktrunk/herdr-layout.sh):
// a kept Shell labelled herdr.space=<id there> and bercail.space_name=<name>, which Herdr
// adopts and calls after its folder. The ones nobody has named yet, with that name.
export function adoptedNames(sp, ts) {
  const out = [];
  for (const s of sp) {
    if (s.named) continue;
    const shell = ts.find((t) => t.state === "live" && t.labels?.["bercail.space_name"]
      && qualify(t.labels["herdr.space"], machineOf(t.address)) === s.id);
    if (shell) out.push({ space: s, name: shell.labels["bercail.space_name"] });
  }
  return out;
}

// Match bercail-desk's strip: the first live lead and its direct children,
// even when none of them has a pane in the space's tabs.
function deskTeams(ts) {
  const desks = new Map();
  const space = t => qualify(t.labels?.["bercail.space"], machineOf(t.address));
  for (const lead of ts) {
    if (lead.state !== "live" || lead.labels?.["bercail.role"] !== "agent") continue;
    const id = space(lead);
    if (!id || desks.has(id)) continue;
    // Ctrl+Shift+A can start a lead without assigning a job.
    const issue = lead.labels["bercail.issue"];
    const title = lead.labels["bercail.issue_title"] ?? "";
    const job = issue && [issue, title].filter(Boolean).join(": ");
    desks.set(id, { lead, issue, title, job, roles: ["lead"], states: [lead.status] });
  }
  for (const t of ts) {
    if (t.state !== "live" || !t.parent) continue;
    const desk = desks.get(space(t));
    const role = /^bstack-(builder|judge|autopilot)(?:-|$)/.exec(t.labels?.["bercail.role"])?.[1];
    if (role && desk?.lead.address === t.parent) {
      desk.roles.push(role);
      desk.states.push(t.status);
    }
  }
  return desks;
}

export default class Spaces extends View {
  init(_props, cx) {
    this.role = props()?.role ?? "list";
    if (this.role === "reviews") return;
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away or busy)
    this.tries = {}; // where() -> unanswered looks in a row
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Map(); // local repos' pending folder watches
    if (this.role === "home") {
      this.folded = new Set();
      cx.timer.every(250, cx => {
        const desks = deskTeams(terminals());
        const due = this.due(Date.now(), spaces().filter(s => desks.get(s.id)?.job), panes(), desks);
        if (due.size) this.refreshGit(due, cx);
      });
      return;
    }
    this.h = cx.focus_handle();
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.scroll = ScrollHandle.new(); // the list's position: the active space is brought into view through it
    this.activeAt = -1; // the active space's place among the list's children (headers and rows), -1 when not drawn
    this.machines = [];
    try {
      this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
      if (!this.reconnecting || typeof this.reconnecting !== "object" || Array.isArray(this.reconnecting)) this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch { this.reconnecting = {}; }
    try { this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]")); } catch { this.folded = new Set(); }
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
    this.desks = null; // the desks' statuses at the last look: a change reads the queue again
    this.naming = {}; // space -> when it was last renamed from its label, so a slow echo is not renamed again
    this.reviewAt = 0; // when the queue was last read
    this.config = readTextFile(home() + "/.config/bercail/config.toml")
      .catch(() => null)
      .then((text) => backendOf(text));
    cx.timer.every(REVIEW_EVERY, (cx) => this.readQueue(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "review-next") this.reviewNext();
        cx.notify();
      }
    });
  }

  // One read at a time; a change meanwhile reads again after it.
  readQueue(cx) {
    this.reviewAt = Date.now();
    if (this.reading) {
      this.readAgain = true;
      return;
    }
    this.reading = true;
    cx.spawn(async (cx) => {
      do {
        this.readAgain = false;
        const backend = await this.config;
        let next;
        try {
          const bercail = await bercailArgv(backend);
          if (!bercail) next = { q: null, error: null, missing: true, backend };
          else {
            const r = await coreExec([...bercail, "shep", "queue", "--json"], backend, 90000);
            const e = hcError(r);
            if (e) throw new Error(e.message);
            if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").at(-1) || `bercail shep queue exited ${r.code}`);
            const q = JSON.parse(r.stdout);
            if (q?.schema !== "bercail.queue/v1") throw new Error("this bercail has no review queue JSON: run bercail update");
            next = { q, error: null, backend };
          }
        } catch (e) {
          next = { q: null, backend, error: String(e?.message ?? e) };
        }
        setShared(REVIEW, next);
      } while (this.readAgain);
      this.reading = false;
      cx.notify();
    });
  }

  // Ctrl+Shift+J: the next space whose work waits on review, as a click on it would.
  reviewNext() {
    const r = shared(REVIEW);
    const id = nextReview(reviewRows(r?.q, spaces(), panes(), r?.backend), focused()?.space);
    if (id) select(id);
    else if (!r?.q) notify({ title: "bercail", body: `The review queue is not read: ${reviewStatus(r, Date.now()).text}`, level: "warning" });
    else notify({ title: "bercail", body: "Nothing in a space waits on your review.", level: "info" });
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    const ts = terminals();
    for (const { space, name } of adoptedNames(sp, ts)) {
      if (now - (this.naming[space.id] ?? 0) < 5000) continue;
      this.naming[space.id] = now;
      run("space.rename", { id: space.id, name });
      const first = space.tabs[0];
      if (first && !first.named) run("tab.rename", { id: first.id, name: "Shell" });
    }
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes(), deskTeams(ts));
    if (due.size) this.refreshGit(due, cx);
    const desks = ts.filter((t) => t.labels?.["bercail.role"] === "agent").map((t) => `${t.address}:${t.status}`).join(" ");
    if (desks !== this.desks) {
      this.desks = desks;
      this.reviewDue = true;
    }
    if (this.reviewDue && now - this.reviewAt >= REVIEW_SOON) {
      this.reviewDue = false;
      this.readQueue(cx);
    }
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now)) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps, desks) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps, desks);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    for (const k of Object.keys(this.git)) if (!keys.has(k)) {
      delete this.git[k];
      delete this.checked[k];
      delete this.tries[k];
      this.unsure.delete(k);
    }
    const repos = new Set(Object.values(this.git).filter(Boolean).map((g) => g.repo));
    for (const [repo, pending] of this.watching) if (!repos.has(JSON.stringify([null, repo]))) {
      this.watching.delete(repo);
      pending.cancel();
    }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        const wait = this.unsure.has(k) ? Math.min(FALLBACK, RETRY * 2 ** (this.tries[k] - 1)) : FALLBACK;
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > wait) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try { const r = await hc(["machine", "ls", "--json"]); if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary); } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
          while (next < keys.length) await this.check(keys[next++], cx);
        }));
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else (a busy core) keeps
        // what it showed and is asked again.
        if (/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.git[key] = null;
          this.unsure.delete(key);
        } else {
          this.git[key] ??= null;
          this.unsure.add(key);
        }
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""), repo = common.stdout.replace(/\n$/, "");
      const [branch, counts] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
      );
      const name = repoName(repo);
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
      const info = { name, branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)", ahead, behind, repo: JSON.stringify([on, repo]), top, linked: repo !== `${top}/.git` };
      this.git[key] = info;
      this.unsure.delete(key);
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    } finally {
      if (this.unsure.has(key)) this.tries[key] = (this.tries[key] ?? 0) + 1;
      else delete this.tries[key];
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  menu(w) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } });
  }

  orderingDue(now) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => machines().some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered(desks = deskTeams(terminals())) {
    const sp = spaces(), ps = panes();
    const at = w => where(w, ps, desks);
    const ready = (w) => this.shown.has(w.id) || at(w) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[at(w)] ?? null }));
    // A repo's worktrees go under one of its main checkout's spaces: the first made at its
    // top, else in a folder below it (which may be a worktree nested there), else the
    // first there now (another space's shell may have cd'd in).
    const parent = {};
    for (const r of list) {
      if (!r.g || r.g.linked) continue;
      const rank = r.w.folder === r.g.top ? 2 : r.w.folder?.startsWith(`${r.g.top}/`) ? 1 : 0;
      if (!parent[r.g.repo] || rank > parent[r.g.repo].rank) parent[r.g.repo] = { r, rank };
    }
    const nested = (r) => r.g?.linked && r.g.repo in parent;
    const out = [];
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: null });
      if (!r.g || parent[r.g.repo]?.r !== r) continue;
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    // Another machine with a place this window has no answer for yet (not looked at, or
    // refused and still retried sooner than FALLBACK) keeps its spaces' order in their
    // slots: windows share that order, and a partial view would undo another's.
    const waiting = (k) => {
      const [on, cwd] = JSON.parse(k);
      return on && cwd && (!(k in this.git) || (!this.git[k] && this.unsure.has(k) && RETRY * 2 ** this.tries[k] < FALLBACK));
    };
    const unknown = new Set(list.filter((r) => waiting(at(r.w))).map((r) => r.w.machine));
    const kept = sp.filter((w) => unknown.has(w.machine ?? null)).map((w) => w.id);
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => (unknown.has(r.w.machine ?? null) ? kept.shift() : r.w.id));
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < target.length; i++) {
        const from = order.indexOf(target[i]);
        if (from === i) continue;
        run("space.move", { id: target[i], index: i + 1 });
        moved.add(sp.find((w) => w.id === target[i]).machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter(r => this.shown.has(r.w.id));
  }

  deskRow({ w, i }, { lead, job, roles, states }, t, collapsed) {
    const detail = [w.name, ...roles].join(" · ");
    const status = ["blocked", "error", "working", "done", "idle"].find(s => states.includes(s));
    const state = status === "error" ? "blocked" : status;
    const row = h_flex().id(`desk-${w.id}`).flex_none().items_center().rounded(6).cursor_pointer()
      .when(w.active, el => el.bg(t.selected)).when(!w.active, el => el.hover(s => s.bg(t.hover)))
      .tooltip([job, detail, state].filter(Boolean).join(" · "))
      .on_click(() => run(`bercail-desk.visit:${w.id}:${lead.address}`));
    if (collapsed) return railCell(row.w(RAIL_CELL).h(26).justify_center().relative()
      .child(String(i + 1))
      .when(Boolean(state), el => el.child(div().absolute().right(5).text_color(tone(t, state)).child(glyph(state)))));
    return row.h(44).px(8).child(v_flex().flex_1().min_w(0)
      .child(h_flex().items_center().gap(5)
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(job))
        .when(Boolean(state), el => el.child(div().flex_none().text_size(11).text_color(tone(t, state)).child(state))))
      .child(div().truncate().text_size(11).text_color(t.muted).child(detail)));
  }

  deskGroups(desks, ordered) {
    const repos = new Map(), rest = [];
    for (const r of ordered) {
      if (!desks.get(r.w.id)?.job) { rest.push(r); continue; }
      // Git's repo key includes the machine, even without a main checkout space.
      const key = r.g?.repo ?? r.w.id;
      if (!repos.has(key)) {
        const { w, g } = r;
        const name = [w.machine, g?.name || base(w.folder || "") || w.name].filter(Boolean).join(" · ");
        repos.set(key, { name, repo: g?.repo ?? null, rows: [] });
      }
      repos.get(key).rows.push(r);
    }
    return { groups: [...repos.values()], rest };
  }

  // Home reads the current order, never moves spaces to match Git.
  homeDesks(desks) {
    const ps = panes();
    const list = spaces().map(w => {
      const key = where(w, ps, desks);
      // The sidebar can keep an old branch. Home needs a confirmed repo to count jobs.
      return { w, g: this.unsure.has(key) ? null : this.git[key] };
    });
    const groups = this.deskGroups(desks, list).groups.map(({ name, repo, rows }) => ({
      name, repo,
      desks: rows.map(({ w }) => {
        const { lead, issue, title, roles } = desks.get(w.id);
        return { id: w.id, terminal: lead.address, issue, title, roles };
      }),
    }));
    const key = JSON.stringify(groups);
    if (key !== this.published) {
      this.published = key;
      setShared("bercail.desks", groups);
    }
    return div();
  }

  deskList(t, collapsed, desks, ordered) {
    const { groups, rest } = this.deskGroups(desks, ordered);
    const heading = name => h_flex().h(24).flex_none().items_center().text_size(11).text_color(t.dim)
      .when(collapsed, el => el.justify_center().tooltip(name).child(spaceAvatar(name)))
      .when(!collapsed, el => el.px(8).child(div().truncate().child(name)));
    const out = [];
    this.activeAt = -1;
    for (const { name, rows } of groups) {
      out.push(heading(name));
      for (const r of rows) {
        if (r.w.active) this.activeAt = out.length;
        out.push(this.deskRow(r, desks.get(r.w.id), t, collapsed));
      }
    }
    const other = this.grouped(t, collapsed, rest);
    if (other.length) out.push(heading("Other spaces"));
    return out.concat(other);
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed, rows) {
    const draw = (r) => (collapsed ? this.compact(r, t) : this.row(r, t));
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length) {
      if (loading(null) && !rows.length) return [loadingRow(null)];
      return rows.map(draw);
    }
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      const folded = this.folded.has(m);
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (collapsed && login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().text_color(t.blocked).tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))
        .when(!collapsed, el => el.child(icon))
        .when(collapsed, el => el.child(div().relative().flex_none().child(icon).when(Boolean(m), el => el.child(badge))))
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); newSpace({ machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => newSpace({ machine: m ?? "" }))
        .when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)
          .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center()
            .child(svg("mods/workspace-chrome/plus.svg").size(10))))
        .when(!collapsed, el => el.child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there"));
      if (!collapsed && rebuilt) return [head];
      const cell = collapsed ? railCell : (el) => el;
      const guidance = !collapsed && login ? [v_flex().px(8).pb(6).gap(3).flex_none()
        .child(div().text_size(11).text_color(t.blocked).child("needs a login: run"))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(11).text_color(t.muted).child(login))
          .child(div().id(`machine-login-copy-${m}`).flex_none().px(5).py(2).rounded(4)
            .text_size(11).text_color(t.foreground).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
            .child(this.copiedLogin === login ? "Copied" : "Copy")))] : [];
      return [cell(head), ...guidance, ...(folded ? [] : mine.length ? mine.map(draw) : [loading(m) ? loadingRow(m) : cell(empty)])];
    });
  }

  // Only what's unusual, after the name: "herdr \u00b7 spike \u21912 \u21931". The repo or
  // branch goes when the name already says it (a worktree is named after its branch),
  // and master/main go: nearly every space is on one. When the row is full, it
  // and the name both start from their text's width and give way in proportion.
  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const fullName = name.toLowerCase();
    const emoji = EMOJI.exec(name)?.[0];
    const label = emoji ? name.slice(emoji.length).trim().toLowerCase() : fullName;
    const same = (a) => {
      const text = a.toLowerCase();
      return text === fullName || text === label;
    };
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const where = [repo, branch].filter(Boolean).join(" \u00b7 ");
    return h_flex()
      .flex_auto()
      .min_w(where ? SIDE_MIN : 0)
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).truncate().child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`\u2193${g.behind}`)));
  }

  row({ w, i, g, tree }, t) {
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex(s => s.id === this.pressed);
    const colors = shared("space.colors") ?? {};
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(8)
      .hover((s) => s.bg(t.hover))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        const source = spaces().find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) select(w.id);
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .when(Boolean(tree), el => el.pl(22).child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim)))
          .when(!tree, el => el.child(h_flex().size(18).flex_none().rounded(5).bg(fill).items_center().justify_center().text_size(10.5).font_bold().text_color("#ffffff").child(spaceAvatar(w.name))))
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_color(t.foreground).child(w.name))
          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1()),
      );
  }

  compact({ w, i }, t) {
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .hover((s) => s.bg(t.hover))
      .tooltip(w.name)
      .on_click(() => select(w.id))
      .child(div().text_color(t.muted).child(String(i + 1)))
      .child(div().absolute().right(5).text_color(tone(t, w.status)).child(glyph(w.status))));
  }

  // The Review list (props.role "reviews", a dialog): the queue across repos, read-only.
  // Its targets show the space or open its review; nothing here merges, commits,
  // gives an LGTM or answers a desk.
  reviewList(t) {
    const r = shared(REVIEW) ?? {};
    const rows = reviewRows(r.q, spaces(), panes(), r.backend);
    const now = Date.now();
    const st = reviewStatus(r, now);
    const waits = rows.filter((x) => x.item.counts);
    const quiet = rows.filter((x) => !x.item.counts && x.item.state !== "stale");
    const stale = rows.filter((x) => x.item.state === "stale");
    const total = waits.reduce((n, x) => n + lines(x.item), 0);
    const overlay = props()?.overlay;
    const tilde = (p) => (p && p.startsWith(`${home()}/`) ? `~${p.slice(home().length)}` : (p ?? ""));
    const target = (id, label, f) =>
      div()
        .id(id)
        .flex_none()
        .px(8)
        .py(2)
        .rounded(5)
        .text_color(t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(f)
        .child(label);
    const row = ({ item, space }, n) => {
      const heading =
        item.kind === "pr"
          ? `PR #${item.number}: ${item.title ?? ""}`
          : item.kind === "trail"
            ? `Trail ${item.trail}: ${item.title ?? ""}`
            : item.issue
            ? `${item.issue}${item.title ? `: ${item.title}` : ""}`
            : (item.title ?? "no issue");
      const by = item.by?.startsWith("/") ? ` (${tilde(item.by)})` : "";
      const state = { unknown: `unknown: ${item.why}`, cleanup: `${item.why}: clean up`, stale: `${item.why}: clean up`, superseded: `${item.why}${by}` }[item.state];
      const facts = (item.kind === "trail"
        ? [`gates: ${item.gates.text}`]
        : [item.kind === "pr" ? "PR" : `stakes ${item.change?.stakes ?? "?"}`, lgtm(item) && "needs your LGTM", state])
        .filter(Boolean)
        .join(" · ");
      const targets = [];
      if (space) targets.push(target(`review-space-${n}`, "Open space", () => { closeOverlay(overlay); select(space.id); }));
      if (space && item.kind === "staged") {
        targets.push(target(`review-open-${n}`, "Open review", () => {
          closeOverlay(overlay);
          run("space.select", { id: space.id });
          // bercail-shep shows the space view first when Shep shows, then bercail-desk opens Review.
          run("bercail-shep.desk:review");
        }));
      }
      if (item.kind === "pr" && item.url) targets.push(target(`review-pr-${n}`, "Open PR", (_e, cx) => cx.open_url(item.url)));
      if (item.kind === "trail" && item.url) targets.push(target(`review-trail-${n}`, "Open trail", (_e, cx) => cx.open_url(item.url)));
      if (!targets.length) targets.push(div().flex_none().px(8).text_color(t.dim).child("no space"));
      return h_flex()
        .id(`review-row-${n}`)
        .px(12)
        .py(6)
        .gap(10)
        .items_center()
        .rounded(6)
        .hover((s) => s.bg(t.hover))
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .child(div().truncate().text_color(t.foreground).child(space?.name ?? tilde(item.path ?? item.repo)))
            .child(div().truncate().text_size(11.5).text_color(t.dim).child(heading)),
        )
        .child(div().flex_none().w(72).text_color(t.muted).child(item.kind === "trail" ? findings(item) : `${size(lines(item))} lines`))
        .child(div().flex_none().w(190).truncate().text_color(lgtm(item) ? t.ansi1 : item.counts ? t.muted : t.dim).child(facts))
        .child(div().flex_none().w(40).text_color(t.dim).child(ago(item.since, now) || "–"))
        .child(h_flex().flex_none().gap(2).children(targets));
    };
    const section = (text) => div().px(12).pt(10).pb(2).text_size(11).text_color(t.dim).child(text);
    return v_flex()
      .size_full()
      .bg(t.background)
      .text_size(12.5)
      .child(
        h_flex()
          .h(36)
          .flex_none()
          .px(12)
          .gap(10)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(div().flex_none().font_semibold().text_color(t.foreground).child("Review"))
          .child(div().flex_none().text_color(t.muted).child(`${waits.length} waiting · ${size(total)} lines`))
          .child(div().flex_1().truncate().text_color(st.bad ? t.blocked : t.dim).child(st.text))
          .child(target("review-close", "✕", () => closeOverlay(overlay))),
      )
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .py(4)
          .overflow_y_scrollbar()
          .when(!rows.length, (el) => el.child(div().px(12).py(10).text_color(t.dim).child(r.q ? "Nothing waits on your review." : st.text)))
          .children(waits.map(row))
          .when(quiet.length > 0, (el) => el.child(section("Not counted against the review budget")).children(quiet.map((x, i) => row(x, waits.length + i))))
          .when(stale.length > 0, (el) =>
            el
              .child(section(`${stale.length} stale worktree${stale.length === 1 ? "" : "s"} with no Herdr space: cleanup candidates`))
              .children(stale.map((x, i) => row(x, waits.length + quiet.length + i))),
          ),
      );
  }

  render() {
    const t = theme();
    if (this.role === "reviews") return this.reviewList(t);
    const desks = deskTeams(terminals());
    if (this.role === "home") return this.homeDesks(desks);
    const collapsed = narrow();
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    const ids = new Set(sp.map(p => p.id));
    const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = palette.reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    const active = sp.find(p => p.active)?.id;
    const work = find(layout(), "work");
    const inside = work && !work.hidden && Boolean(desks.get(active)?.job);
    const side = v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .track_focus(this.h)
      .on_mouse_down("left", () => this.h.focus())
      .on_key_down(({ keystroke }, cx) => {
        if (keystroke !== "/" || !this.h.is_focused()) return;
        cx.stop_propagation();
        run("bercail-shep.search");
      })
      .child(h_flex().h(31).pl(16).pr(10).items_center().justify_between().text_size(11.5).text_color(t.dim)
        .when(collapsed, el => el.pl(0).pr(0).justify_center())
        .when(!collapsed && inside, el => el.child(div().text_color(t.foreground).font_medium().child("Desks")))
        .when(!collapsed, el => el.child(div().id("desk-search").cursor_pointer().hover(s => s.text_color(t.foreground))
          .when(this.h.is_focused(), s => s.underline().text_color(t.accent))
          .on_click(() => run("bercail-shep.search")).child("/ Search")))
        .when(!collapsed && inside, el => el.child(div().id("review-list").cursor_pointer().hover(s => s.text_color(t.foreground))
          .on_click(() => openOverlay({ mod: "bercail-spaces", kind: "dialog", width: 780, height: 480, props: { role: "reviews" } }))
          .child("Reviews")))
        .child(div().id("space-new").size(26).flex_none().flex().items_center().justify_center().rounded(6).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => newSpace()).child(svg("mods/workspace-chrome/plus.svg").size(14))));
    // New spaces still need to settle into Herdr's order while the list is hidden.
    const rows = this.ordered(desks);
    if (!inside) return side;
    const list = this.deskList(t, collapsed, desks, rows);
    if (active !== this.revealed || this.activeAt !== this.revealedAt) {
      this.revealed = active;
      this.revealedAt = this.activeAt;
      if (this.activeAt >= 0) this.scroll.scroll_to_item(this.activeAt);
    }
    return side.child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 8).pb(14).overflow_y_scrollbar().mode("always").track_scroll(this.scroll)
      .on_size_change((_size, cx) => { if (this.activeAt >= 0) { this.scroll.scroll_to_item(this.activeAt); cx.notify(); } })
      .on_mouse_up("left", (_e, cx) => { this.pressed = null; cx.notify(); })
      .children(list));
  }
}
