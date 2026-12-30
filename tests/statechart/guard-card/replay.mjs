// Replay the ledger after each edge. Fake hc queues the replacement. Run it on
// terminal edges, delivering the intervening pick or Close after its first get.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sweepGuard } from "../../../shep/pi/guard-sweep.ts";
import { claim, KEEP_MS, prune } from "../../../shep/pi/inbox.ts";
import { GUARD_DEFAULT_SOURCE, QuestionStore } from "../../../shep/pi/questions.ts";

const { HCDIR, CLOCK, XDG_STATE_HOME, REPO, BATS_TEST_TMPDIR } = process.env;
const dir = join(XDG_STATE_HOME, "bercail/shep");
const store = new QuestionStore(dir);
const path = join(dir, "questions.json");
const seed = readFileSync(path);
const [{ guard, target }] = JSON.parse(seed).questions;
const { ticket } = guard;
const base = join(dir, `../guard-asks/${ticket}`);
const bytes = readFileSync(`${base}.json`);
const receipt = `${base}.outcome`;
const inbox = join(dir, "inbox");
const delivered = join(dir, "delivered");
const pushed = join(BATS_TEST_TMPDIR, "pushed");
const live = { status: "fresh", reasons: [], current: target };
const token = "Q1@1";
const { states, steps } = JSON.parse(readFileSync(new URL("graph.json", import.meta.url)));
const rows = new Map(states.flatMap(({ start }, i) => (start ? [[i, {}]] : [])));
const pending = new Map();
mkdirSync(delivered, { recursive: true });

function worker(world, next) {
  writeFileSync(join(HCDIR, "next"), next);
  writeFileSync(path, pending.get(world));
  execFileSync("bash", [join(HCDIR, "resume")], { timeout: 15000 });
}

function deliver(outcome) {
  const [{ name, ev }] = claim(inbox, delivered);
  assert.equal(ev.outcome, outcome);
  const at = Date.now();
  const ack = {
    persisted_entry_id: "e",
    persisted_session: "s",
    persisted_session_file: "f",
    persisted_at: new Date(at),
  };
  writeFileSync(join(delivered, name), JSON.stringify({ ...ev, ...ack }));
  prune(delivered, at + KEEP_MS + 1);
  assert(!existsSync(join(delivered, name)));
  if (!existsSync(receipt)) return;
  const published = readFileSync(receipt);
  unlinkSync(receipt);
  return published;
}

for (const [from, act, to] of steps) {
  const [s, t] = [states[from].vars, states[to].vars];
  let { data, published, beforeTell } = rows.get(from);
  if (act === "CardUp") data = seed;
  if (data) {
    writeFileSync(path, data);
    writeFileSync(CLOCK, s.past ? "3660000" : "0");
    if (act === "Pick") store.answer("pick", token, t.answer === "allow" ? "Allow" : "Deny", "panel picker", live);
    if (act === "YouClose") store.withdraw(act, token, act);
    if (act === "Fallback" || (act === "CardUp" && s.said === "waits")) store.waitGuard(token, ticket, "Manual");
    if (act === "Default") store.defaultGuard(token, ticket, guard.defaults.why);
    if (act === "Claim") store.claimGuard(token, ticket);
    if (act === "Disarm") {
      const fail = join(HCDIR, "fail");
      writeFileSync(fail, "");
      assert.throws(() => sweepGuard(dir), /could not resume/);
      unlinkSync(fail);
      assert(!store.defaultGuard(token, ticket, guard.defaults.why).accepted);
    }
    if (act === "Resume") {
      assert.deepEqual(sweepGuard(dir), [`${token} resumed`]);
      pending.set(t.world, readFileSync(path));
    }
    if (act === "Lose" || act === "Sweep") {
      if (act === "Sweep") unlinkSync(`${base}.json`);
      if (existsSync(inbox)) rmdirSync(inbox);
      writeFileSync(inbox, "stop before telling");
      assert.throws(() => sweepGuard(dir), /EEXIST/);
      unlinkSync(inbox);
      writeFileSync(`${base}.json`, bytes);
    }
    if (act === "Tell" || act === "TellLost") {
      beforeTell = data;
      sweepGuard(dir);
      published = deliver(act === "Tell" ? "failed" : "lost");
    } else if (t.recovered && s.event === "none" && t.event !== "none") {
      const input = JSON.parse(data);
      delete input.questions[0].guardClaim; // Let the worker take the modeled claim itself.
      writeFileSync(pushed, "");
      if (t.event === "changed") execFileSync("git", ["-C", REPO, "branch", "-m", "feature", "moved"]);
      worker(t.world, JSON.stringify(input));
      if (t.event === "changed") execFileSync("git", ["-C", REPO, "branch", "-m", "moved", "feature"]);
      assert.equal(readFileSync(pushed, "utf8"), "push\n".repeat(t.runs));
      published = deliver(t.event);
    }
    if (act === "Contend") {
      if (published) writeFileSync(receipt, published);
      if (beforeTell) {
        writeFileSync(path, beforeTell); // Interrupted after publication but before recording told.
        sweepGuard(dir);
      } else worker(t.world, data);
      assert(!existsSync(join(inbox, `guard-${ticket}.json`)), `second ${t.event} after pruning`);
      unlinkSync(receipt);
    }
    data = readFileSync(path);
    const [q] = JSON.parse(data).questions;
    const answer = q.answer?.source === GUARD_DEFAULT_SOURCE ? "default" : (q.answer?.choice.toLowerCase() ?? "none");
    const status = t.status === "swept" ? "withdrawn" : t.status;
    assert.deepEqual(
      [q.status, q.guard.expires === null, !!q.guard.defaults, answer, !!q.guardClaim, !!q.guardLost],
      [status, t.said === "waits", t.said === "defaults", t.answer, t.claimed, t.lost],
      `${from} ${act} ${to}`,
    );
  } else assert.equal(t.status, "none");
  if (!rows.has(to)) rows.set(to, { data, published, beforeTell });
}
assert.equal(rows.size, states.length);
