// Shep's sweep of the guard cards whose worker is gone (bercail-wwgh). A Herdr core restart
// ends every guard-ask worker, and its card would wait on the panel past its deadline with
// nobody to act on it and no event. The sweep withdraws it and tells Shep, once. It starts
// no worker: a new one could still default a card nobody had watched for most of its hour.
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { terminalState } from "./land-chain.ts";
import { guardOrphanRequest, QuestionStore, tokenOf, type Question } from "./questions.ts";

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

// The card's guard event, as its worker would write it, unless the inbox or delivered/ has
// one (its worker wrote it, or a sweep that died before it recorded told).
function publish(state: string, q: Question, why: string) {
  const g = q.guard!;
  const name = `guard-${g.ticket}.json`;
  if (["inbox", "delivered"].some((dir) => existsSync(join(state, dir, name)))) return;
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
    outcome: "failed",
    why,
  };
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

// Shep's timer, beside the land sweep: each guard card still pending whose worker hc says is
// gone is withdrawn, then each such withdrawal not yet told is told. A worker hc cannot
// answer for is left until next time; a tell that failed, until the next sweep.
export function sweepGuard(state: string): string[] {
  const store = new QuestionStore(state);
  const done: string[] = [];
  let failed: unknown = null;
  for (const q of store.snapshot().questions.filter((x) => x.kind === "guard")) {
    const token = tokenOf(q);
    try {
      let card = q;
      if (q.status === "pending" && terminalState(q.guard!.worker) === "gone") {
        const why = `its worker ${q.guard!.worker} ended while card ${token} waited (a Herdr restart ends every worker), so the card is withdrawn and nothing ran`;
        const took = store.orphanGuard(token, why);
        if (took.accepted) done.push(`${token} orphaned`);
        card = took.question;
      }
      const w = card.withdrawal;
      if (w?.requestId === guardOrphanRequest(card.guard!.ticket) && !w.told)
        if (store.guardOrphanTold(token, (c) => publish(state, c, w.reason)).accepted) done.push(`${token} told`);
    } catch (error) {
      failed ??= error;
    }
  }
  if (failed) throw failed;
  return done;
}
