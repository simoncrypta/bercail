// bercail shep history (src/shep/history.ts): one job's cards, reports and
// notices, joined across its desks. The ledger is written by the real store, at
// chosen times; the rest are files as bercail writes them, in a temp HOME.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, type TestContext, vi } from "vite-plus/test";
import { QuestionStore, type QuestionSpec } from "../shep/pi/questions.ts";
import { cli } from "./shep.ts";
import { json, shepContext, writeJson } from "./shep_context.ts";

afterEach(() => vi.useRealTimers());

const same = (value: QuestionSpec) => value;
const HOUR = 3600 * 1000;
const PRUNED = "d".repeat(40);
type Step = { at: string; what: string };
type Revision = Record<string, unknown> & { token: string; state: string; trace: Step[] };
type Thread = Record<string, unknown> & { id: string; state: string; revisions: Revision[] };
type Event = { at: string; kind: string; desk: string | null; text: string; late: string | null; replyTo?: string };
type History = { gap: string | null; threads: Thread[]; events: Event[] };

// app-1's two desks: t1, 40 days ago, then t2, one day ago.
function world(ctx: TestContext) {
  const shell = shepContext(ctx);
  const { repo, git, record, state, ok, stub } = shell;
  const app = repo("app");
  const now = Date.now();
  // hours before now, as bercail writes a time.
  const ago = (hours: number) => new Date(now - hours * HOUR).toISOString();
  const [first, second] = [`${app}.one`, `${app}.two`];
  writeJson(join(app, ".beads/fake/app-1.json"), { id: "app-1", title: "Fix the login", status: "in_progress" });
  record({ path: first, repo: app, branch: "one", issue: "app-1", desk: "t1", session: "s1", at: ago(960) });
  record({ path: second, repo: app, branch: "two", issue: "app-1", desk: "t2", session: "s2", at: ago(24) });
  record({ path: `${app}.other`, repo: app, branch: "other", issue: "app-2", desk: "t3", at: ago(24) });

  // Two staged trees Git has.
  const tree = (name: string) => {
    writeFileSync(join(app, name), name);
    git(app, "add", name);
    return git(app, "write-tree");
  };
  const trees = [tree("a"), tree("b")];
  stub("flock", `exec ${execFileSync("which", ["flock"], { encoding: "utf8" }).trim()} "$@"`);
  const store = new QuestionStore(state);
  const spec = (topic: string, extra: Partial<QuestionSpec> = {}, target = {}): QuestionSpec => ({
    kind: "planning",
    prompt: `Choose ${topic}?`,
    options: ["A", "B"],
    origin: { event: "finished:1", session: "shep-1", entry: "e1" },
    target: {
      repo: join(app, ".git"),
      issue: "app-1",
      topic,
      worktree: first,
      desk: "t1",
      space: "sp1",
      session: "s1",
      action: null,
      head: null,
      stagedTree: null,
      base: null,
      baseRef: null,
      ...target,
    },
    ...extra,
  });
  const fresh = { status: "fresh", reasons: [], current: { head: null, stagedTree: null } };
  const at = <T>(hours: number, act: () => T) => {
    vi.useFakeTimers({ toFake: ["Date"], now: now - hours * HOUR });
    try {
      return act();
    } finally {
      vi.useRealTimers();
    }
  };
  const ask = (hours: number, value: QuestionSpec) =>
    at(hours, () => store.create(`ask-${value.target.topic}-${hours}`, value, same));
  const dflt: Partial<QuestionSpec> = { reversible: true, recommendation: { choice: "A", why: "cheap" } };
  const notice = (folder: string, name: string, event: object) => {
    mkdirSync(join(state, folder), { recursive: true });
    writeJson(join(state, folder, `${name}.json`), event);
  };
  const deskNotice = (desk: string, path: string, hours: number, turn: number, extra = {}) => ({
    kind: "finished",
    at: ago(hours),
    event_id: `${desk}:finished:${turn}:1`,
    agent: { address: desk, status: "done", turn },
    space: { checkout_path: path },
    desk: { issue: "app-1" },
    ...extra,
  });
  const history = (main = app): History => JSON.parse(ok("history", "app-1", "--repo", main, "--json"));
  return { ...shell, app, first, second, ago, at, ask, spec, store, fresh, dflt, notice, deskNotice, history, trees };
}

const thread = (h: History, id: string) => h.threads.find((t) => t.id === id)!;

it("replays two desks on one job: a gap, duplicates, a late report, a revised answer and a pruned tree", (ctx) => {
  const w = world(ctx);
  const review = (tree: string) =>
    w.spec(
      "ship",
      { kind: "review", options: ["LGTM", "Changes"] },
      {
        action: "land",
        stagedTree: tree,
        head: "a".repeat(40),
        base: "c".repeat(40),
        baseRef: "main",
      },
    );
  // Q1: revised twice, the first on a tree Git has since pruned, then picked.
  w.ask(950, review(PRUNED));
  w.at(949, () => w.store.revise("r2", "Q1@1", review(w.trees[0]), same));
  w.at(948, () => w.store.revise("r3", "Q1@2", review(w.trees[1]), same));
  w.at(947, () => w.store.answer("pick", "Q1@3", "LGTM", "panel picker", w.fresh));
  // A later question on Q3's topic rules out Undo but doesn't prove why it was asked.
  w.ask(20, w.spec("name", w.dflt));
  w.ask(20, w.spec("scope", w.dflt));
  w.at(19, () => ["Q2@1", "Q3@1"].map((token) => w.store.expire(token, w.fresh)));
  w.ask(
    0.1,
    w.spec(
      "scope",
      { ...w.dflt, prompt: "Include the new checkout?" },
      { desk: "t2", session: "s2", worktree: w.second },
    ),
  );
  w.notice("delivered", "a", w.deskNotice("t1", w.first, 23, 4));
  w.notice("inbox", "a2", w.deskNotice("t1", w.first, 22.9, 4, { event_id: "t1:finished:4:2" }));
  w.notice("delivered", "a3", {
    ...w.deskNotice("t1", w.first, 0, 4, { kind: "reconciliation", at: undefined }),
    observed_at: w.ago(22),
  });
  w.notice("delivered", "b", w.deskNotice("t2", w.second, 5, 1));
  w.notice("delivered", "c", w.deskNotice("t3", `${w.app}.other`, 5, 1, { desk: { issue: "app-2" } }));
  writeJson(join(w.app, ".beads/fake/app-1.comments.json"), [
    { author: "shep", created_at: w.ago(960), text: "bercail handoff: stage bstack" },
    { author: "desk t2", created_at: w.ago(4), text: "Staged." },
  ]);

  const before = w.history();
  expect(before.gap).toMatch(
    /^Desk, guard and CI notices before \d{4}-\d\d-\d\d may be missing: Shep deletes them 30 days after reading them\.$/,
  );
  expect(before.events.map((e) => [e.kind, e.desk, e.late])).toEqual([
    ["desk", "t1", null],
    ["desk", "t2", null],
    ["finished", "t1", "t2"],
    ["finished", "t2", null],
    ["report", "t2", null],
  ]);
  expect(before.threads.map((t) => [t.id, t.state, t.current, t.undo, t.noUndo])).toEqual([
    ["Q1", "picked", "Q1@3", null, "you picked it; Undo is only for a default"],
    ["Q2", "defaulted", "Q2@1", { token: "Q2@1", choice: "A" }, null],
    ["Q3", "defaulted", "Q3@1", null, "Q4 was asked later on its topic"],
    ["Q4", "pending", "Q4@1", null, "it waits for an answer"],
  ]);
  // The old versions as asked, against the newest one where both are kept.
  expect(thread(before, "Q1").revisions.map((r) => [r.token, r.state, r.compare])).toEqual([
    ["Q1@1", "past", { old: "Q1@1", now: "Q1@3", trees: null }],
    ["Q1@2", "past", { old: "Q1@2", now: "Q1@3", trees: { old: w.trees[0], now: w.trees[1] } }],
    ["Q1@3", "picked", null],
  ]);
  expect(thread(before, "Q1").revisions[1].changed).toBe(
    `Q1@1 -> Q1@2: staged tree ${PRUNED.slice(0, 12)} -> ${w.trees[0].slice(0, 12)}`,
  );
  // What waits is scheduled; every event has happened.
  expect(before.threads.map((t) => t.scheduled)).toEqual([
    null,
    null,
    null,
    { at: json(join(w.state, "questions.json")).questions.at(-1).deadline, what: 'default "A"' },
  ]);
  const times = [...before.events, ...before.threads.flatMap((t) => t.revisions.flatMap((r) => r.trace))];
  expect(times.every((e) => Date.parse(e.at) <= Date.now())).toBe(true);

  // A late report, and a chat resumed on an old version: neither can answer it.
  const ledger = readFileSync(join(w.state, "questions.json"), "utf8");
  for (const [i, token] of ["Q1@1", "Q1@2", "Q1@3"].entries()) {
    expect(w.store.answer(`old-${i}`, token, "LGTM", "discuss picker", w.fresh).accepted).toBe(false);
    expect(w.store.settle(`undo-${i}`, token, "reversed", null, "panel picker", w.fresh).accepted).toBe(false);
  }
  expect(json(join(w.state, "questions.json")).questions).toEqual(JSON.parse(ledger).questions);
  const chat = { kind: "decision", at: w.ago(1), by: "discuss closed", choice: null, summary: "Pick A instead." };
  w.notice("delivered", "chat2", { ...chat, event_id: "decision:Q1-1-closed-y", question: { token: "Q1@1" } });
  w.notice("inbox", "chat", { ...chat, event_id: "decision:Q1-1-closed-x", question: { token: "Q1@1" } });
  const comments = join(w.app, ".beads/fake/app-1.comments.json");
  writeJson(comments, [...json(comments), { author: "desk t1", created_at: w.ago(2), text: "Late: pick B." }]);
  const after = w.history();
  expect(after.events.at(-1)).toMatchObject({ kind: "report", desk: "t1", text: "Late: pick B.", late: "t2" });
  expect(thread(after, "Q1").revisions[0].trace.at(-1)?.what).toBe("Discuss ended with: Pick A instead.");
  thread(after, "Q1").revisions[0].trace.pop();
  expect(after.threads).toEqual(before.threads);
  w.store.withdraw("close", "Q4@1", "Close from the panel", "panel picker");
  expect(thread(w.history(), "Q3")).toMatchObject({ undo: null, later: "Q4" });
});

it("keeps the old desk's finish but not a different repo's at the same checkout path", (ctx) => {
  const w = world(ctx);
  const other = w.repo("other/app");
  w.git(other, "worktree", "add", "-qb", "reused", w.first);
  writeJson(join(w.state, "../retired.jsonl"), { path: w.first, at: w.ago(40) });
  writeJson(join(other, ".beads/fake/app-1.json"), { id: "app-1", title: "Other job" });
  w.record({ repo: other, path: w.first, desk: "t4", issue: "app-1", space: "sp4", at: w.ago(10) });
  const space = { checkout_path: w.first, repo: "app" };
  w.notice("delivered", "old", w.deskNotice("t1", w.first, 45, 2, { space: { ...space, id: "sp1" } }));
  w.notice("delivered", "new", w.deskNotice("t4", w.first, 9, 1, { space: { ...space, id: "sp4" } }));
  const bg = (address: string, path: string, hours: number, result = "finished") =>
    w.notice("delivered", address, {
      ...w.deskNotice(address, path, hours, 1),
      event_id: `shep-bg-${address}`,
      agent: { address, role: "shep-bg" },
      space: { ...space, checkout_path: path },
      text: `app-1: Wait for CI. Background Shep ${address} ${result}.`,
    });
  bg("t5", w.first, 44);
  bg("t6", w.first, 8);
  bg("t7", other, 7);
  const interrupted = "was interrupted because the guard could not load";
  bg("t8", other, 5, interrupted);
  bg("t9", w.worktree(other, "manual"), 4);
  const nested = join(w.first, "packages/example");
  mkdirSync(nested, { recursive: true });
  bg("t10", nested, 3);
  w.notice("delivered", "land", {
    kind: "land",
    event_id: "land:new",
    at: w.ago(6),
    space,
    desk: { issue: "app-1" },
    land: { head: PRUNED, status: "ready", delete: { dir: other } },
  });
  const old = w.history();
  const current = w.history(other);
  const finishes = (h: History) => h.events.filter((e) => e.kind === "finished").map((e) => e.desk);
  expect.soft(old.events.filter((e) => e.kind === "land")).toHaveLength(0);
  expect.soft(current.events.filter((e) => e.kind === "land")).toHaveLength(1);
  expect.soft(finishes(old)).toEqual(["t1", "t5"]);
  expect.soft(current.events.find((e) => e.desk === "t8")?.text).toContain(interrupted);
  expect.soft(w.ok("history", "app-1", "--repo", other, "--all")).toContain(interrupted);
  expect(finishes(current)).toEqual(["t4", "t6", "t7", "t8", "t9", "t10"]);
});

it("attributes late autopilot reports but not sibling comments to the replaced desk", (ctx) => {
  const w = world(ctx);
  writeJson(join(w.app, ".beads/fake/app-1.comments.json"), [
    { author: "autopilot t1", created_at: w.ago(3), text: "CI passed." },
    { author: "builder t1", created_at: w.ago(2), text: "Notes" },
  ]);
  expect(w.history().events.slice(-2)).toMatchObject([
    { kind: "report", desk: "t1", late: "t2" },
    { kind: "comment", desk: null, late: null },
  ]);
});

const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const footer = (token: string) => `Decision-Reply: ${token} ${digest(token)}`;

// The dispatch filename binds the checkout, job and request ID independently of the payload.
function dispatch(w: ReturnType<typeof world>, token: string, changes = {}, desk = "t1", issue = "app-1") {
  const dir = join(w.state, "../desk-follow-ups", desk);
  mkdirSync(dir, { recursive: true });
  const suffix = digest(`${w.app}\0${issue}\0${token}`);
  const file = join(dir, `${String(Date.parse(w.ago(28))).padStart(15, "0")}-${suffix}.json`);
  writeJson(file, {
    v: 2,
    authority: false,
    repo: w.app,
    issue,
    owner: { desk, session: "s1", cwd: w.first, space: "sp1" },
    request: { id: token, payload: digest(token), kind: "decision", stage: "bstack", message: "Answer the card." },
    delivery: "submitted",
    ...changes,
  });
  return file;
}

it("links a late desk reply once to the answered revision without changing its thread", (ctx) => {
  const w = world(ctx);
  w.ask(32, w.spec("scope"));
  w.at(31, () => w.store.revise("revision", "Q1@1", w.spec("scope"), same));
  w.at(30, () => w.store.answer("pick", "Q1@2", "A", "panel picker", w.fresh));
  const before = w.history();
  dispatch(w, "Q1@2");
  const comments = join(w.app, ".beads/fake/app-1.comments.json");
  const report = { id: "one", author: "desk t1", created_at: w.ago(2), text: `Late fix.\n${footer("Q1@2")}` };
  writeJson(comments, [report, report]);
  const after = w.history();
  expect(after.threads).toEqual(before.threads);
  const reports = (h: History) => h.events.filter((e) => e.kind === "report");
  expect(reports(after)).toMatchObject([{ desk: "t1", late: "t2", replyTo: "Q1@2" }]);
  for (const out of [w.ok("history", "app-1", "--repo", w.app), w.ok("history", "app-1", "--repo", w.app, "--all")]) {
    expect(out.split("\n").find((line) => line.includes("Late fix."))).toContain("[ref Q1@2]");
    expect(out).not.toContain("Decision-Reply");
    expect(out).not.toContain(digest("Q1@2"));
  }
  // A later replay needs the original evidence, not a cached association.
  dispatch(w, "Q1@2", { delivery: "unknown" });
  expect(reports(w.history()).map((e) => e.replyTo)).toEqual([undefined]);
  dispatch(w, "Q1@2");
  // Two distinct comments claiming the same dispatch: keep both, link neither.
  writeJson(comments, [report, { ...report, id: "two" }]);
  expect(reports(w.history()).map((e) => e.replyTo)).toEqual([undefined, undefined]);
  writeJson(comments, [report]);
  const retired = join(w.state, "../retired.jsonl");
  writeJson(retired, { path: w.first, at: w.ago(960) });
  const tied = reports(w.history());
  writeFileSync(retired, "");
  const other = w.repo("other");
  w.record({ repo: other, issue: "other-1", path: other, desk: "t1", session: "s3", at: w.ago(4) });
  const reused = reports(w.history());
  expect([tied, reused].map((rows) => rows.map((e) => e.replyTo))).toEqual([[undefined], [undefined]]);
});

it("keeps the report link when Close retains a default, but not when it closes an unanswered card", (ctx) => {
  const w = world(ctx);
  w.ask(32, w.spec("timed", w.dflt));
  w.ask(32, w.spec("unanswered"));
  w.at(30, () => w.store.expire("Q1@1", w.fresh));
  const tokens = ["Q1@1", "Q2@1"];
  for (const token of tokens) dispatch(w, token);
  writeJson(
    join(w.app, ".beads/fake/app-1.comments.json"),
    tokens.map((id) => ({ id, author: "desk t1", created_at: w.ago(2), text: `Report\n${footer(id)}` })),
  );
  const links = (h: History) => h.events.filter((e) => e.kind === "report").map((e) => e.replyTo);
  const before = w.history();
  expect(links(before)).toEqual(["Q1@1", undefined]);
  for (const token of tokens) {
    w.at(1, () => w.store.withdraw(`close-${token}`, token, "closed by the person", "panel picker"));
  }
  const after = w.history();
  expect(thread(after, "Q1")).toMatchObject({ state: "withdrawn", undo: null });
  expect(thread(after, "Q1").revisions[0].answer).toEqual(thread(before, "Q1").revisions[0].answer);
  expect(links(after)).toEqual(["Q1@1", undefined]);
});

it("links a report only to a unique submitted dispatch for its answered revision, desk and session", (ctx) => {
  const w = world(ctx);
  const posts: object[] = [];
  const reply = (name: string, changes = {}, author = "desk t1", hours = 2) => {
    const { id } = w.ask(32, w.spec(name));
    const token = `${id}@1`;
    if (name !== "pending") w.at(30, () => w.store.answer(name, token, "A", "panel picker", w.fresh));
    if (name !== "missing") dispatch(w, token, changes);
    posts.push({ id, author, created_at: w.ago(hours), text: `${name}\n${footer(token)}` });
    return token;
  };
  // An unreadable decision costs only its own reference, not the next report's.
  writeFileSync(dispatch(w, reply("overflow")), '{"v":2,"overflow":1e999}');
  const linked = reply("linked", {}, "autopilot t1");
  reply("pending");
  reply("missing");
  reply("queued", { delivery: "queued" });
  reply("wrong job", { issue: "app-2" });
  reply("wrong repo", { repo: w.second });
  reply("wrong author", {}, "desk t2");
  reply("before answer", {}, "desk t1", 31);
  reply("wrong session", { owner: { desk: "t1", cwd: w.first, session: "s2", space: "sp1" } });
  for (const [name, mismatch] of Object.entries({
    digest: { payload: digest("another payload") },
    token: { id: "Q1@2" },
    scope: { kind: "scope" },
  })) {
    const token = reply(name);
    dispatch(w, token, { request: { id: token, kind: "decision", payload: digest(token), ...mismatch } });
  }
  dispatch(w, reply("duplicate"), {}, "t2");
  const mark = footer(linked);
  for (const text of [`Mention ${mark}`, `Middle\n${mark}\nMore`, `Two\n${mark}\n${mark}`]) {
    posts.push({ id: text.slice(0, 3), author: "desk t1", created_at: w.ago(2), text });
  }
  writeJson(join(w.app, ".beads/fake/app-1.comments.json"), posts);
  const reports = w.history().events.filter((e) => e.kind === "report");
  expect(reports).toHaveLength(posts.length);
  expect(reports.filter((e) => e.replyTo)).toMatchObject([
    { replyTo: linked, text: expect.stringContaining("linked") },
  ]);

  // The same evidence on a trail cannot identify the original trail at comment time.
  const issue = "trail:7";
  const desk = "t4";
  w.git(w.app, "remote", "add", "origin", "entire://aws-us-east-2.entire.io/et/lab/kvm");
  writeJson(join(w.entire(), "show-7.json"), { number: 7, title: "Fix", repoIds: ["R-kvm"], status: "open" });
  w.record({ repo: w.app, issue, path: w.first, desk, session: "s1", at: w.ago(40) });
  const token = `${w.ask(32, w.spec("trail", {}, { desk, issue })).id}@1`;
  w.at(30, () => w.store.answer("trail-answer", token, "A", "panel picker", w.fresh));
  dispatch(w, token, {}, desk, issue);
  const dir = join(w.state, "../jobs", `app-${digest(w.app).slice(0, 12)}`);
  mkdirSync(dir, { recursive: true });
  writeJson(join(dir, "7.comments.jsonl"), { author: "desk t4", created_at: w.ago(2), text: `Fix\n${footer(token)}` });
  const trail: History = JSON.parse(w.ok("history", issue, "--repo", w.app, "--json"));
  expect(trail.events.filter((e) => e.kind === "report").map((e) => e.replyTo)).toEqual([undefined]);
});

it("shows a stack landing once and never turns a reconstructed status into a finish", (ctx) => {
  const w = world(ctx);
  const land = {
    kind: "land",
    event_id: `land:${PRUNED}:${w.ago(1)}`,
    at: w.ago(1),
    space: { checkout_path: w.app },
    desk: { issue: null },
    land: { head: PRUNED, status: "ready", jobs: [{ issue: "app-1" }, { issue: "app-2" }] },
  };
  const block = w.deskNotice("t2", w.second, 6, 4, {
    kind: "blocked",
    event_id: "t2:blocked:user-1:1",
    agent: { address: "t2", status: "blocked", block: "user-1" },
  });
  w.notice("delivered", "block", block);
  const failure = {
    ...block,
    at: w.ago(5),
    event_id: "provider-error:s2:user-1:blocked",
    desk: { issue: "app-1", result: { provider_error: { completion: "incomplete" } } },
  };
  w.notice("delivered", "provider", failure);
  w.notice("inbox", "retry", failure);
  w.notice("delivered", "finish", w.deskNotice("t2", w.second, 4, 4));
  w.notice("delivered", "cut", w.deskNotice("t2", w.second, 3, 4, { kind: "cut", event_id: "t2:cut:s2.call:2" }));
  w.notice("inbox", "land", land);
  w.notice("delivered", "land", land);
  w.notice("delivered", "status", {
    kind: "reconciliation",
    observed_at: w.ago(2),
    history_gap: true,
    possibly_stale: true,
    agent: { address: "t2", status: "idle", turn: 12 },
    space: { checkout_path: w.second },
    desk: { issue: "app-1" },
  });
  writeFileSync(
    w.records,
    `${JSON.stringify({ path: w.second, repo: w.app, issue: "app-1", desk: "t2", at: w.ago(24) })}\n`,
  );
  const history = w.history();
  expect(history.events.map((e) => e.kind)).toEqual(["desk", "blocked", "blocked", "finished", "cut", "land"]);
  expect(history.events[2]).toMatchObject({ key: failure.event_id, text: "desk t2 was blocked by a provider error" });
  expect(history.events.at(-1)?.text).toBe(`CI for landing: ready at ${PRUNED.slice(0, 12)}`);
  expect(history.gap).toContain("missing");
});

it("a later question already open at timeout also rules out Undo", (ctx) => {
  const w = world(ctx);
  w.ask(20, w.spec("scope", w.dflt));
  w.ask(19.9, w.spec("scope", { prompt: "Include the new checkout?" }));
  w.at(19, () => w.store.expire("Q1@1", w.fresh));
  expect(thread(w.history(), "Q1")).toMatchObject({ state: "defaulted", undo: null, later: "Q2" });
});

it("keeps the actual default when reversed and never offers a second Undo", (ctx) => {
  const w = world(ctx);
  w.ask(20, w.spec("name", w.dflt));
  w.at(19, () => w.store.expire("Q1@1", w.fresh));
  w.at(18, () => w.store.settle("reverse", "Q1@1", "reversed", "B", "panel picker", w.fresh));
  expect(thread(w.history(), "Q1")).toMatchObject({
    state: "reversed",
    undo: null,
    revisions: [
      { answer: { choice: "A", source: "default after timeout" }, settled: { choice: "B", outcome: "reversed" } },
    ],
  });
});

it("ties a guard card to the job by its pinned job, worktree or branch, and leaves out one it cannot place", (ctx) => {
  const w = world(ctx);
  const guard = (hours: number, ticket: string, facts: object, worktree: string) =>
    w.ask(
      hours,
      w.spec(
        `guard-${ticket}`,
        {
          kind: "guard",
          options: ["Allow", "Deny"],
          guard: {
            ticket,
            worker: `guard-ask-${ticket}`,
            op: { kind: "push" },
            facts: { ...facts },
            expires: new Date(Date.now() - hours * HOUR + HOUR).toISOString(),
          },
        },
        { issue: null, worktree, desk: null, space: null, session: null },
      ),
    );
  // A desk once worked in the main checkout: that ties no card from there to its job.
  w.record({ path: w.app, repo: w.app, branch: "main", issue: "app-1", desk: "t0", at: w.ago(961) });
  w.record({
    path: w.second,
    repo: w.app,
    branch: "two",
    issue: "app-2",
    desk: null,
    ok: false,
    agent_started: false,
    at: w.ago(11),
  });
  guard(10, "00000000000a", { job: "app-1" }, w.app);
  guard(10, "00000000000b", {}, w.second);
  guard(10, "00000000000c", { refspecs: [`${PRUNED}:refs/heads/bercail-land/two/${PRUNED}`] }, w.app);
  guard(10, "00000000000d", { refspecs: [`${PRUNED}:refs/heads/main`] }, w.app);
  guard(10, "00000000000e", { job: "app-2" }, w.second);
  // Before t2 had it, nothing says whose worktree it was.
  guard(30, "00000000000f", {}, w.second);
  guard(0.5, "0000000000aa", {}, w.second);
  w.at(9.5, () => w.store.answer("allow", "Q2@1", "Allow", "panel picker", w.fresh));
  const outcome = { kind: "guard", at: w.ago(9), event_id: "guard:00000000000b", outcome: "ran" };
  w.notice("delivered", "guard-00000000000b", outcome);
  w.notice("inbox", "guard-00000000000b", outcome);

  const found = w.history();
  expect(found.threads.map((t) => t.id)).toEqual(["Q1", "Q2", "Q3", "Q7"]);
  expect(thread(found, "Q2").revisions[0].trace.map((s) => s.what)).toEqual([
    "asked",
    'answered by panel picker: "Allow"',
    "guard outcome: ran",
  ]);
  expect(thread(found, "Q7").scheduled).toMatchObject({ what: "expires with no Allow" });
});

it("names a version the ledger lacks, and offers no compare or Undo without the current one", (ctx) => {
  const w = world(ctx);
  w.ask(20, w.spec("name"));
  w.at(19, () => w.store.revise("r2", "Q1@1", w.spec("name"), same));
  w.at(18, () => w.store.revise("r3", "Q1@2", w.spec("name"), same));
  const file = join(w.state, "questions.json");
  const ledger = json(file);
  const [one, two, three] = ledger.questions;
  writeJson(file, { ...ledger, questions: [one, three] });
  expect(thread(w.history(), "Q1")).toMatchObject({ current: "Q1@3", missing: ["Q1@2"] });
  writeJson(file, { ...ledger, questions: [one, two] });
  const cut = thread(w.history(), "Q1");
  expect(cut).toMatchObject({ state: "past", current: null, undo: null, missing: ["Q1@3"] });
  expect(cut.revisions.map((r) => r.compare)).toEqual([null, null]);
});

it("folds events and old versions into one line, and --all shows them", (ctx) => {
  const w = world(ctx);
  w.ask(20, w.spec("name", w.dflt));
  w.at(19.8, () => w.store.revise("r2", "Q1@1", w.spec("name", { ...w.dflt, options: ["A", "C"] }), same));
  w.at(19, () => w.store.expire("Q1@2", w.fresh));
  w.notice("delivered", "b", w.deskNotice("t2", w.second, 5, 1));
  const day = (hours: number) => w.ago(hours).slice(0, 16).replace("T", " ");
  const folded = w.ok("history", "app-1", "--repo", w.app).split("\n");
  expect(folded.slice(2)).toEqual([
    `${day(960)}  desk t1 started`,
    `${day(24)}  desk t2 started`,
    `${day(19.8)}  Q1@2 defaulted "A": Choose name?`,
    "  changed: Q1@1 -> Q1@2: options",
    "4 events folded; --all shows them",
  ]);
  const all = w.ok("history", "app-1", "--repo", w.app, "--all");
  expect(all).toContain("  Q1@1 past\n");
  expect(all).toContain('answered by default after timeout: "A"');
  expect(all).toContain(`${day(5)}  desk t2 finished`);
  expect(all).not.toContain("folded");
});

it("history refuses a FIFO ledger without waiting for a writer", (ctx) => {
  const w = world(ctx);
  w.checked(["mkfifo", join(w.state, "questions.json")]);
  const error = w.checked(["timeout", "-s", "KILL", "10", ...cli, "history", "app-1", "--repo", w.app], 1);
  expect(error).toContain("questions.json is not a regular file");
});

it("changes nothing, and refuses a ledger or notice it cannot read", (ctx) => {
  const w = world(ctx);
  w.ask(20, w.spec("name"));
  const files = () =>
    execFileSync("find", [w.state, "-type", "f", "-exec", "sha256sum", "{}", "+"], { encoding: "utf8" });
  const before = files();
  w.stub("hc", "exit 1"); // Explicit checkout: history needs no running Herdr.
  w.history();
  expect(files()).toBe(before);
  w.notice("delivered", "torn", {});
  const torn = join(w.state, "delivered/torn.json");
  writeFileSync(torn, "{torn");
  expect(w.fail("history", "app-1", "--repo", w.app)).toContain(`${torn} is not JSON; inspect it`);
  rmSync(torn);
  writeFileSync(join(w.state, "questions.json"), "{torn");
  expect(w.fail("history", "app-1", "--repo", w.app)).toContain("questions.json is not JSON; inspect it");
  writeJson(join(w.state, "questions.json"), { questions: {} });
  expect(w.fail("history", "app-1", "--repo", w.app)).toContain("questions.json");
  expect(w.usage("history", "app-1", "--json", "--all")).toContain("usage: bercail shep history ISSUE");
  expect(w.usage("history", "app-1", "--repo")).toContain("usage: bercail shep history ISSUE");
});
