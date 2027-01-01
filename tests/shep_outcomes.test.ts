// bercail shep outcomes (src/outcomes.ts): per closed job, the records bercail
// already keeps, joined. A stand-in bd prints the export; the state folder holds
// one fixture of each record kind, in a private HOME, around a real git repo.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "@effect/vitest";

let dir = "";
let repo = "";
let state = "";
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "shep-outcomes-")));
  repo = join(dir, "app");
  state = join(dir, "home/.local/state/bercail");
  execFileSync("git", ["init", "-q", repo]);
  // bd: logs its argv, prints $dir/export.jsonl.
  writeFileSync(join(dir, "bd"), `#!/bin/sh\necho "$*" >>"${dir}/bd.calls"\ncat "${dir}/export.jsonl"\n`);
  chmodSync(join(dir, "bd"), 0o755);
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const lines = (values: unknown[]) => values.map((v) => JSON.stringify(v)).join("\n") + "\n";
const issue = (id: string, closed: string | null, fields: Record<string, unknown> = {}) => ({
  id,
  title: `Job ${id}`,
  status: closed ? "closed" : "open",
  closed_at: closed,
  comments: [],
  ...fields,
});
// A queue file's name starts with the time it was queued, in ms, 15 digits.
const queued = (desk: string, at: string, request: string, fields: Record<string, unknown> = {}) =>
  put(
    join(state, "desk-follow-ups", desk, `${String(Date.parse(at)).padStart(15, "0")}-${"a".repeat(64)}.json`),
    JSON.stringify({
      v: 2,
      repo,
      issue: "app-1",
      owner: { desk },
      request: { id: request },
      delivery: "submitted",
      ...fields,
    }),
  );
const card = (id: string, fields: Record<string, unknown>) => ({
  id,
  revision: 1,
  kind: "review",
  status: "answered",
  options: ["LGTM, land it", "Changes needed"],
  target: { repo: join(repo, ".git"), issue: "app-1", action: "land" },
  ...fields,
});
const answer = (choice: string, source = "panel picker") => ({ choice, source });

// The command as shipped, in this test's private HOME.
const outcomes = (...args: string[]) =>
  execFileSync(
    process.execPath,
    [join(import.meta.dirname, "../src/main.ts"), "shep", "outcomes", "--repo", repo, ...args],
    {
      env: { HOME: join(dir, "home"), PATH: process.env.PATH ?? "/usr/bin:/bin", BD_BIN: join(dir, "bd") },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15000,
      killSignal: "SIGKILL",
    },
  );

// One of each record kind for app-1, closed; app-2 closed with none; app-3 open.
const world = () => {
  put(
    join(dir, "export.jsonl"),
    lines([
      issue("app-1", "2026-12-01T10:00:00Z", {
        // An adoption replaced the creation "first" with "second" and retired "stuck",
        // queued before its pending mark was cleared; v0.17 retired "v1-rebase".
        metadata: { bercail_task: { creation: { id: "second" }, retired: ["first", "v1-rebase", "stuck"] } },
        comments: [
          { text: "Done.\nTrial: builder fable, stakes low, judge rounds 2, mistakes 1" },
          { text: "Trial review: changes asked: a missing test" },
        ],
      }),
      issue("app-2", "2026-12-02T10:00:00Z"),
      issue("app-3", null),
    ]),
  );
  // A handoff with no repo is placed by its checkout: here, another repo, or gone.
  const foreign = join(dir, "other");
  execFileSync("git", ["init", "-q", foreign]);
  put(
    join(state, "handoffs.jsonl"),
    lines([
      { repo, issue: "app-1", desk: "t1", path: repo, at: "2026-12-01T07:50:00Z" },
      { issue: "app-1", desk: "t8", path: foreign },
      { issue: "app-1", desk: "t3", path: join(dir, "gone") },
      { repo: "/elsewhere", issue: "app-2", desk: "t9", path: join(dir, "gone") },
    ]),
  );
  // Each desk's first prompt goes through the queue too, under its creation's id.
  queued("t1", "2026-12-01T08:00:00.000Z", "first");
  queued("t1", "2026-12-01T08:30:00.000Z", "v1-rebase", { v: 1 });
  // Dispatch records why it sent a follow-up; v0.17 did not.
  queued("t1", "2026-12-01T08:45:00.000Z", "stuck", { request: { id: "stuck", kind: "rebase" } });
  queued("t1", "2026-12-01T09:00:00.000Z", "fix-tests", {
    delivery: "queued",
    request: { id: "fix-tests", kind: "ci" },
  });
  queued("t2", "2026-12-01T09:05:00.000Z", "second");
  queued("t2", "2026-12-01T09:10:00.000Z", "after-adopt", { request: { id: "after-adopt", kind: "ci" } });
  put(
    join(state, "shep/questions.json"),
    JSON.stringify({
      version: 1,
      selected: null,
      questions: [
        card("Q1", { status: "superseded" }),
        card("Q1", { revision: 2, recommendation: { choice: "LGTM, land it" }, answer: answer("Changes needed") }),
        card("Q2", {
          kind: "planning",
          options: ["A", "B"],
          recommendation: { choice: "A" },
          answer: answer("A", "default after timeout"),
        }),
        card("Q3", {
          kind: "planning",
          options: ["A", "B"],
          recommendation: { choice: "A" },
          answer: answer("A", "default after timeout"),
          settled: { outcome: "reversed", choice: "B" },
        }),
        card("Q4", {
          kind: "land",
          options: ["Ship it", "Not yet"],
          answer: answer("Ship it"),
          landing: { result: { outcome: "behind", step: "trunk", commit: "c".repeat(40), why: "master moved" } },
        }),
        card("Q5", {
          kind: "land",
          options: ["Ship it", "Not yet"],
          answer: answer("Ship it"),
          landing: { result: { outcome: "ci-failed", step: "ci", commit: null, why: "a test failed" } },
        }),
        card("Q6", { kind: "land", options: ["Ship it", "Not yet"], answer: answer("Not yet") }),
        card("Q8", { kind: "planning", options: ["A", "B"], recommendation: { choice: "A" }, answer: answer("B") }),
        card("Q9", { kind: "guard", options: ["Allow", "Deny"], answer: answer("Deny") }),
        card("Q10", {
          kind: "planning",
          status: "withdrawn",
          options: ["A", "B"],
          recommendation: { choice: "A" },
          answer: answer("A", "default after timeout"),
          settled: { outcome: "reversed", choice: null },
        }),
        card("Q11", {
          kind: "planning",
          status: "withdrawn",
          options: ["A", "B"],
          recommendation: { choice: "A" },
          answer: answer("A", "default after timeout"),
        }),
        card("Q7", {
          target: { repo: "/other/.git", issue: "app-1", action: "land" },
          answer: answer("LGTM, land it"),
        }),
      ],
    }),
  );
  put(
    join(state, "shep/mistakes.jsonl"),
    // The first two were recorded before or at app-1's first handoff, 07:50; app-2 never started.
    lines([
      { at: "2026-12-01T07:45:00Z", key: "shep-process", what: "the job fixes it", issue: "app-1" },
      { at: "2026-12-01T07:50:00Z", key: "same-second", what: "as the handoff", issue: "app-1" },
      { at: "2026-12-02T09:00:00Z", key: "no-desk", what: "no request to count it after", issue: "app-2" },
      { at: "2026-12-01T09:00:00Z", key: "skipped-test", what: "no failing test first", issue: "app-1" },
      { at: "2026-12-01T09:30:00Z", key: "other-repo", what: "not ours", repo: "/elsewhere", issue: "app-1" },
    ]),
  );
};

it("joins each record kind to its closed job, and leaves a job with none empty", () => {
  world();
  const { repo: main, jobs } = JSON.parse(outcomes("--json"));
  expect(main).toBe(repo);
  expect(jobs.map((j: { issue: string }) => j.issue)).toEqual(["app-2", "app-1"]);
  expect(jobs[0]).toEqual({
    issue: "app-2",
    title: "Job app-2",
    closed: "2026-12-02T10:00:00Z",
    started: null,
    desks: [],
    requests: [],
    followUps: { total: 0, rebase: 0, ci: 0, review: 0, decision: 0, scope: 0, none: 0 },
    lands: [],
    cards: [],
    mistakes: [],
    trial: null,
    trialReview: null,
  });
  const job = jobs[1];
  expect(job.started).toBe("2026-12-01T07:50:00.000Z");
  expect(job.desks).toEqual(["t1", "t3", "t2"]);
  expect(job.requests).toEqual([
    { request: "first", desk: "t1", at: "2026-12-01T08:00:00.000Z", delivery: "submitted", first: true, kind: null },
    {
      request: "v1-rebase",
      desk: "t1",
      at: "2026-12-01T08:30:00.000Z",
      delivery: "submitted",
      first: false,
      kind: null,
    },
    {
      request: "stuck",
      desk: "t1",
      at: "2026-12-01T08:45:00.000Z",
      delivery: "submitted",
      first: false,
      kind: "rebase",
    },
    { request: "fix-tests", desk: "t1", at: "2026-12-01T09:00:00.000Z", delivery: "queued", first: false, kind: "ci" },
    { request: "second", desk: "t2", at: "2026-12-01T09:05:00.000Z", delivery: "submitted", first: true, kind: null },
    {
      request: "after-adopt",
      desk: "t2",
      at: "2026-12-01T09:10:00.000Z",
      delivery: "submitted",
      first: false,
      kind: "ci",
    },
  ]);
  expect(job.followUps).toEqual({ total: 4, rebase: 1, ci: 2, review: 0, decision: 0, scope: 0, none: 1 });
  expect(job.lands).toEqual([
    {
      token: "Q4@1",
      outcome: "behind",
      cause: "trunk-moved",
      step: "trunk",
      commit: "c".repeat(40),
      why: "master moved",
    },
    { token: "Q5@1", outcome: "ci-failed", cause: "bad-patch", step: "ci", commit: null, why: "a test failed" },
  ]);
  expect(job.cards.map((c: Record<string, unknown>) => [c.token, c.status, c.how, c.choice, c.overruled])).toEqual([
    ["Q1@2", "answered", "picked", "Changes needed", true],
    ["Q2@1", "answered", "defaulted", "A", false],
    ["Q3@1", "answered", "reversed", "B", false],
    ["Q4@1", "answered", "picked", "Ship it", false],
    ["Q5@1", "answered", "picked", "Ship it", false],
    ["Q6@1", "answered", "picked", "Not yet", true],
    ["Q8@1", "answered", "picked", "B", true],
    ["Q9@1", "answered", "picked", "Deny", false],
    ["Q10@1", "withdrawn", "reversed", null, false],
    ["Q11@1", "withdrawn", "defaulted", "A", false],
  ]);
  expect(job.mistakes).toEqual([{ at: "2026-12-01T09:00:00Z", key: "skipped-test", what: "no failing test first" }]);
  expect(job.trial).toBe("builder fable, stakes low, judge rounds 2, mistakes 1");
  expect(job.trialReview).toBe("changes asked: a missing test");
});

it("prints one row per job and the totals, most recently closed first, up to --limit", () => {
  world();
  expect(outcomes("--limit", "1").split("\n")).toEqual([
    "ISSUE  DESKS  FOLLOW-UPS  REBASE  CI  REVIEW  DECISION  SCOPE  LANDS  PICKED  DEFAULTED  REVERSED  OVERRULED  MISTAKES  TRIAL",
    "app-2  0      0           0       0   0       0         0      -      0       0          0         0          0         -",
    "",
    "1 closed jobs: 1 with no desk, 0 with follow-ups; follow-ups 0 rebase, 0 ci, 0 review, 0 decision, 0 scope, 0 no kind; lands 0 landed, 0 trunk moved, 0 CI failed, 0 other; 0 overruled; 0 mistakes",
    "",
  ]);
  const table = outcomes().split("\n");
  expect(table[2]).toBe(
    "app-1  3      4           1       2   0       0         0      behind,ci-failed  6       2          2         3          1         yes",
  );
  expect(table[4]).toBe(
    "2 closed jobs: 1 with no desk, 1 with follow-ups; follow-ups 1 rebase, 2 ci, 0 review, 0 decision, 0 scope, 1 no kind; lands 0 landed, 1 trunk moved, 1 CI failed, 0 other; 3 overruled; 1 mistakes",
  );
});

it("writes nothing: bd is only exported read-only, and the state folder is unchanged", () => {
  world();
  const snapshot = (root: string): string[] =>
    readdirSync(root, { recursive: true, encoding: "utf8" })
      .sort()
      .map((f) => join(root, f))
      .map((f) => (statSync(f).isFile() ? `${f} ${statSync(f).mtimeMs} ${readFileSync(f, "utf8")}` : f));
  const before = snapshot(join(dir, "home"));
  outcomes("--json");
  expect(snapshot(join(dir, "home"))).toEqual(before);
  expect(readFileSync(join(dir, "bd.calls"), "utf8")).toBe("export --readonly\n");
});

it("refuses a --limit below 1", () => {
  world();
  expect(() => outcomes("--limit=-1")).toThrow("bercail shep outcomes: --limit is a number of jobs, 1 or more, not -1");
});

it("outcomes refuses a FIFO ledger without waiting for a writer", () => {
  put(join(dir, "export.jsonl"), lines([issue("app-1", "2026-12-01")]));
  mkdirSync(join(state, "shep"), { recursive: true });
  execFileSync("mkfifo", [join(state, "shep/questions.json")]);
  expect(() => outcomes("--json")).toThrow("questions.json is not a regular file");
});

it("refuses a questions ledger it cannot read, naming the file", () => {
  world();
  put(join(state, "shep/questions.json"), "{torn");
  expect(() => outcomes("--json")).toThrow(
    `bercail shep outcomes: ${join(state, "shep/questions.json")} is not JSON; inspect it`,
  );
  put(join(state, "shep/questions.json"), '{"questions":{}}');
  expect(() => outcomes("--json")).toThrow("questions.json; inspect it");
});
