// Shep's sweep of the guard cards whose worker is gone (bercail-wwgh). A Herdr core restart
// ends every guard-ask worker, and its card would wait on the panel past its deadline with
// nobody to act on it and no event. A replacement waits only for the person.
// An Allow whose worker was gone before it claimed it (bercail-wkya) is marked lost, which
// it cannot be claimed past, then told: nothing ran.
import { spawnSync } from "node:child_process";
import fs, { closeSync, existsSync, fsyncSync, mkdirSync, openSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KEEP_MS } from "./inbox.ts";
import { terminalState } from "./land-chain.ts";
import { GUARD_DEFAULT_SOURCE, guardOrphanRequest, QuestionStore, tokenOf, type Question } from "./questions.ts";

// What the event names as its target, as opTarget in bstack/pi/extensions/guard.ts says it
// (a command's words are JSON-quoted here where the guard shell-quotes them).
function target(facts: Record<string, any>): string {
  if (facts.kind === "command")
    return facts.argv.map((w: string) => (/^[\w@%+=:,./-]+$/.test(w) ? w : JSON.stringify(w))).join(" ");
  if (facts.kind === "cleanup") return "gone" in facts ? facts.path : facts.worktree;
  if (facts.kind === "trail merge") return facts.change;
  const refs = [...facts.refspecs.map((s: string) => s.split(":")[1]), ...(facts.deletes ?? []).map((d: any) => d.ref)];
  const entire = /^entire:\/\/[^/]+\/(.+)$/.exec(facts.url);
  return `${entire ? `the Entire project ${entire[1]} (${facts.url})` : facts.url} ${refs.join(" ")}`;
}

// Whether the inbox or delivered/ has the card's guard event: its worker wrote it, or a
// sweep that died before it recorded told.
const told = (state: string, q: Question) =>
  ["inbox", "delivered"].some((dir) => existsSync(join(state, dir, `guard-${q.guard!.ticket}.json`)));

// The card's guard event, as its worker would write it, unless it is there already.
function publish(state: string, q: Question, outcome: string, extra: Record<string, unknown>) {
  const g = q.guard!;
  if (told(state, q)) return;
  const event = {
    source: "bercail",
    schema: "bercail.guard_ask/v1",
    kind: "guard",
    sink: "shep",
    at: new Date().toISOString(),
    event_id: `guard:${g.ticket}`,
    terminal: g.worker,
    operation: g.op.kind,
    target: target(g.facts),
    outcome,
    ...extra,
  };
  const name = `guard-${g.ticket}.json`;
  const inbox = join(state, "inbox");
  mkdirSync(inbox, { recursive: true, mode: 0o700 });
  const dir = join(state, "../guard-asks");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const receipt = join(dir, `${g.ticket}.outcome`);
  const tmp = `${receipt}.pending`;
  // Rename consumes only the pending link. A receipt alone survives delivery pruning.
  if (existsSync(receipt)) {
    if (fs.statSync(tmp, { throwIfNoEntry: false })?.ino === fs.statSync(receipt).ino)
      renameSync(tmp, join(inbox, name));
    return;
  }
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeFileSync(fd, `${JSON.stringify(event)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  fs.linkSync(tmp, receipt);
  renameSync(tmp, join(inbox, name));
}

// What Shep is told of a lost card: the ledger refuses its claim, so nothing ran, nor will.
function lostEvent(q: Question): Record<string, unknown> {
  const defaulted = q.answer!.source === GUARD_DEFAULT_SOURCE;
  const pick = defaulted ? "the card's default to Allow" : "the Allow";
  const why = `hc no longer knew its worker ${q.guard!.worker}, which had not claimed ${pick} on card ${tokenOf(q)} (a Herdr restart ends every worker)`;
  return { why, ...(defaulted ? { defaulted: true } : {}) };
}

// A failed start leaves the disarmed card pending for the next sweep. As at handoff,
// hc starts it on the server, so pass the state directory and the same CLI explicitly.
function resume(state: string, q: Question) {
  const g = q.guard!;
  const dir = join(state, "..", "guard-asks");
  const bin = process.env.BERCAIL_SHEP_BIN || "bercail";
  const args = ["run", "--bg", "--name", g.worker, "--cwd", dir, "--outlive-parent", "--no-notify", "--rm"];
  const env = ["BERCAIL_ROLE=shep", `XDG_STATE_HOME=${join(state, "../..")}`];
  for (const key of ["BERCAIL_BIN", "ENTIRE_BIN"]) if (process.env[key]) env.push(`${key}=${process.env[key]}`);
  args.push("--", "env", ...env, bin, "guard", "ask", g.ticket, tokenOf(q));
  const r = spawnSync(process.env.HC_BIN || "hc", args, { encoding: "utf8", timeout: 10000 });
  if (r.status !== 0) throw new Error(`hc could not resume ${g.worker}: ${r.stderr?.trim() || r.error || r.status}`);
}

// Serialize hc's get + start across racing timers without holding the ledger lock
// during either. The worker still checks the card again before it starts watching.
export function sweepGuard(state: string): string[] {
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const lock = openSync(join(state, "guard-sweep.lock"), "a", 0o600);
  try {
    const r = spawnSync("flock", ["-n", "3"], { stdio: ["ignore", "pipe", "pipe", lock] });
    if (r.status === 1) return [];
    if (r.status !== 0) throw new Error("cannot lock guard sweep");
    return sweep(state);
  } finally {
    closeSync(lock);
  }
}

// Shep's timer, beside the land sweep: each guard card still pending whose worker hc says is
// gone resumes on its original ticket, or is withdrawn if it cannot be verified. Each Allow nobody
// claimed, with no guard event, whose worker hc says is gone is marked lost, then each
// such loss not yet told is told. A worker hc cannot answer for is left until next time; a
// tell that failed, until the next sweep. An answer older than delivered/ keeps an event
// (30 days) is never marked: its event may have come and gone.
function sweep(state: string): string[] {
  const store = new QuestionStore(state);
  const done: string[] = [];
  let failed: unknown = null;
  for (const q of store.snapshot().questions.filter((x) => x.kind === "guard")) {
    const token = tokenOf(q);
    try {
      if (q.status === "answered") {
        // A claimed card is its worker's to tell: one hc lost track of may still be running. A
        // Deny runs nothing, and Shep had its pick's own event.
        let card = q;
        if (!q.guardLost && !q.guardClaim && q.answer!.choice === "Allow") {
          const fresh = () => Date.now() - Date.parse(q.answer!.at) < KEEP_MS;
          if (!fresh() || told(state, q)) continue;
          // hc first, then the event again (a worker that wrote it, then ended), then the
          // answer's age, read after that last look: a fresh answer's event is never pruned.
          if (terminalState(q.guard!.worker) !== "gone" || told(state, q) || !fresh()) continue;
          const took = store.loseGuard(token);
          if (!took.accepted) continue;
          done.push(`${token} lost`);
          card = took.question;
        }
        if (card.guardLost && !card.guardLost.told)
          if (store.guardLostTold(token, (c) => publish(state, c, "lost", lostEvent(c))).accepted)
            done.push(`${token} told`);
        continue;
      }
      let card = q;
      if (q.status === "pending" && terminalState(q.guard!.worker) === "gone") {
        if (q.guard!.sha256) {
          const { ticket, defaults } = q.guard!;
          const end = defaults && q.brief!.lastIndexOf("It defaults to Allow at ", q.brief!.lastIndexOf(defaults.why));
          const brief = end ? `${q.brief!.slice(0, end)}It waits for you because its worker was lost.` : q.brief!;
          const { question } = store.waitGuard(token, ticket, brief);
          if (question.status !== "pending") continue;
          if (store.sameGuardTicket(question)) {
            resume(state, question);
            done.push(`${token} resumed`);
            continue;
          }
        }
        const why = `its worker ${q.guard!.worker} ended while card ${token} waited and its original ticket could not be verified, so the card is withdrawn and nothing ran`;
        const took = store.orphanGuard(token, why);
        if (took.accepted) done.push(`${token} orphaned`);
        card = took.question;
      }
      const w = card.withdrawal;
      if (w?.requestId === guardOrphanRequest(card.guard!.ticket) && !w.told)
        if (store.guardOrphanTold(token, (c) => publish(state, c, "failed", { why: w.reason })).accepted)
          done.push(`${token} told`);
    } catch (error) {
      failed ??= error;
    }
  }
  if (failed) throw failed;
  return done;
}
