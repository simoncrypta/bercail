// Shep's sweep of the guard cards whose worker is gone (bercail-wwgh). A Herdr core restart
// ends every guard-ask worker, and its card would wait on the panel past its deadline with
// nobody to act on it and no event. The sweep withdraws it and tells Shep, once. It starts
// no worker: a new one could still default a card nobody had watched for most of its hour.
// An Allow whose worker was gone before it claimed it (bercail-wkya) is marked lost, which
// it cannot be claimed past, then told: nothing ran.
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, renameSync, writeFileSync } from "node:fs";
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
  const tmp = join(inbox, `.${name}.${process.pid}.tmp`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeFileSync(fd, `${JSON.stringify(event)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, join(inbox, name));
}

// What Shep is told of a lost card: the ledger refuses its claim, so nothing ran, nor will.
function lostEvent(q: Question): Record<string, unknown> {
  const defaulted = q.answer!.source === GUARD_DEFAULT_SOURCE;
  const pick = defaulted ? "the card's default to Allow" : "the Allow";
  const why = `hc no longer knew its worker ${q.guard!.worker}, which had not claimed ${pick} on card ${tokenOf(q)} (a Herdr restart ends every worker)`;
  return { why, ...(defaulted ? { defaulted: true } : {}) };
}

// Shep's timer, beside the land sweep: each guard card still pending whose worker hc says is
// gone is withdrawn, then each such withdrawal not yet told is told. Each Allow nobody
// claimed, with no guard event, whose worker hc says is gone is marked lost, then each
// such loss not yet told is told. A worker hc cannot answer for is left until next time; a
// tell that failed, until the next sweep. An answer older than delivered/ keeps an event
// (30 days) is never marked: its event may have come and gone.
export function sweepGuard(state: string): string[] {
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
        const why = `its worker ${q.guard!.worker} ended while card ${token} waited (a Herdr restart ends every worker), so the card is withdrawn and nothing ran`;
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
