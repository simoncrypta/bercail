// The land checks no land*.test.ts case reaches through the command: how a workflow's
// push filter reads, the CI branches it refuses, the origin URLs that are bercail's own
// repo, a handoff line's time, what the card's CI gate makes of an odd gh api answer, and
// the event's words for runs of odd shapes.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "@effect/vitest";
import { fromIso, landFull, noPushCi, pushFilter } from "../src/land.ts";
import { landEvent, landGate } from "../src/landWait.ts";
import type { Fixture } from "./parity_harness.ts";
import { cleanup, fixture, nativeRan, sh } from "./parity_harness.ts";

const posixOnly = it.skipIf(process.platform === "win32");

let f: Fixture | undefined;
afterEach(() => {
  if (f !== undefined) cleanup(f);
  f = undefined;
});

// Workflow files as latin1 bytes, and what the filter says of each: any, none, branches with
// its patterns, or maybe for a shape it does not read.
const WORKFLOWS: ReadonlyArray<readonly [string, string]> = [
  ["", "maybe\n"],
  ["\n", "maybe\n"],
  ["on: push\n", "any\n"],
  ["on: push", "any\n"],
  ["on:\n  push:\n    branches: [main]\n", "branches\nmain\n"],
  ["on:\n  push:\n    tags: [v*]\n  pull_request:\n", "none\n"],
  ["on:\n  push:\n    branches: ['release/**', '!bercail-land/**']\n", "branches\nrelease/**\n!bercail-land/**\n"],
  ["on: [pull_request, workflow_dispatch]\n", "none\n"],
  ["on:\r\n  push:\r\n    branches:\r\n    - main\r\n", "branches\nmain\n"],
  ['on:\n  push:\n    branches: [main, "bercail-land/**"]\n', "branches\nmain\nbercail-land/**\n"],
  ["on:\n  push:\n    branches: ['bercail-land/*/[0-9a-f]+']\n", "branches\nbercail-land/*/[0-9a-f]+\n"],
  ["on:\n  push:\n    branches: ['bercail-land/**/feature/*']\n", "branches\nbercail-land/**/feature/*\n"],
  ['on: ["pull_request", "push"]\n', "any\n"],
  ["on:\n- pull_request\n- push\n", "any\n"],
  ["on:\n  push:\n    branches: [main,\n      'bercail-land/**']\n", "maybe\n"],
  ["on:\n  push:\n    branches-ignore: ['bercail-land/**']\n", "maybe\n"],
  ["on:\n  push:\n    branches: &b [main]\n", "maybe\n"],
  ["on:\n  push :\n", "any\n"],
  ["on:\n  push:\n    branches:\n      - '[a-z]ercail-land/**'\n", "branches\n[a-z]ercail-land/**\n"],
  ["on:\n  push:\n    branches: ['it''s-main']\n", "maybe\n"],
  ["on: ! push\n", "maybe\n"],
  ["on:\n  push:\n    tags: [v*]\xc2\x85    branches: [bercail-land/**]\n", "maybe\n"],
  ['on: push\nname: "demo\non:\n  push:\n    branches: [main]\ndemo"\n', "maybe\n"],
  ["on:\n  push:\n    branches:\n      - main\n      - ! bercail-land/**\n", "maybe\n"],
  ["on: push\rjobs:\r  a:\r    runs-on: x\r\n", "maybe\n"],
  ["  on: push\n  name: 'demo''\non:\n  push:\n    branches: [main]\nlast: demo'\n", "maybe\n"],
  [
    'name: CI\non:\n  push:\n    branches:\n      - main\n      - "ci/**"\n  pull_request:\n',
    "branches\nmain\nci/**\n",
  ],
  ["name: Lint\non: pull_request\n", "none\n"],
  ["# a comment\nname: x # trailing\non: # events\n  push: # here\n    branches: [main] # only\n", "branches\nmain\n"],
  ["---\non:\n  push:\n    branches: [main]\n...\n", "branches\nmain\n"],
  ["on:\n  push:\n    branches: []\n", "maybe\n"],
  ['on:\n  push:\n    branches: [""]\n', "maybe\n"],
  ["on:\n  push: null\n", "any\n"],
  ["on:\n  push: ~\n", "any\n"],
  ["on:\n  push: {}\n", "any\n"],
  ["on:\n  push: {branches: [main]}\n", "maybe\n"],
  ["on: {push: {branches: [main]}}\n", "maybe\n"],
  ["on:\n  push:\n    branches: main\n", "branches\nmain\n"],
  ["on:\n  push:\n    branches:\n    - main\n    paths: ['src/**']\n", "branches\nmain\n"],
  ["on:\n  push:\n    paths: ['src/**']\n", "any\n"],
  ["on:\n  push:\n    tags-ignore: [v*]\n", "none\n"],
  ["on:\n  workflow_dispatch:\n  push:\n    branches: ['!main']\n", "maybe\n"],
  ["on:\n  push:\n    branches: ['!main', 'feature/**']\n", "branches\n!main\nfeature/**\n"],
  ["on:\n  Push:\n", "maybe\n"],
  ["on:\n  push:\n    branches: [main]\non: pull_request\n", "maybe\n"],
  ["on:\n  push:\n    branches: |\n      main\n", "maybe\n"],
  ["on:\n  push:\n    branches: >-\n      main\n", "maybe\n"],
  ["on:\n  push:\n    branches: *anchor\n", "maybe\n"],
  ['on:\n  push:\n    branches: ["a\\"b"]\n', "maybe\n"],
  ["on:\n  push:\n    branches: [main]\x01\n", "maybe\n"],
  ["on:\n  push:\n    branches: [main]\xe2\x80\xa8\n", "maybe\n"],
  ["on:\n\tpush:\n", "none\n"],
  ["on:\n  push:\n    branches: ['main\n", "maybe\n"],
  ["on:\n  push:\n    branches: [main\n", "maybe\n"],
  ["on:\n  push:\n    branches: {a: b\n", "maybe\n"],
  ["on:\n  push:\n    branches:\n      - main: x\n", "maybe\n"],
  ["on:\n  push:\n      branches:\n        - main\n    tags:\n      - v1\n", "branches\nmain\nv1\n"],
  ["jobs:\n  a:\n    on: push\n", "maybe\n"],
  ["on: push # comment\n", "any\n"],
  ["on: 'push'\n", "any\n"],
  ['on: "push"\n', "any\n"],
  ["'on': push\n", "any\n"],
  ["on:\n  'push':\n    'branches': ['main']\n", "branches\nmain\n"],
  [
    "on:\n  push:\n    branches:\n      - \"bercail-land/**\"\n      - '!bercail-land/old/**'\n",
    "branches\nbercail-land/**\n!bercail-land/old/**\n",
  ],
  ["on:\n  - push\n  - pull_request\n", "any\n"],
  ["on:\n  push:\n    branches:\n      -\n      - main\n", "branches\nmain\n"],
  ["on:\n  push:\n    branches: [  main  ,  ,  dev  ]\n", "branches\nmain\ndev\n"],
  ["on:\n  push:\n  branches: [main]\n", "any\n"],
  ["on:\0\n  push:\n", "maybe\n"],
  ["on:\n  push:\n    branches: [ma#in]\n", "branches\nma#in\n"],
  ["on:\n  push:\n    branches: [main] #x\n", "branches\nmain\n"],
  ["on:\n  push:\n    branches: [main]#x\n", "maybe\n"],
  ["x: [a, b\non: push\n", "maybe\n"],
  ["on:\n  push:\n    branches:\n      - 'café/**'\n", "branches\ncafé/**\n"],
  ["on:\n  push:\n    branches:\n      - é?x\n", "branches\né?x\n"],
];

it("the push filter reads each workflow's branches, and calls a shape it cannot read maybe", () => {
  for (const [text, want] of WORKFLOWS) {
    expect(pushFilter(text), JSON.stringify(text)).toBe(want);
  }
});

posixOnly("only a direct policy on gh with origin at bercail's own repo gets the full wait", async () => {
  f = fixture();
  const ours = "https://github.com/simoncrypta/bercail.git";
  for (const [url, backend, policy, rc] of [
    [ours, "gh", 'integrate = "direct"', 0],
    ["https://github.com/simoncrypta/bercail/", "gh", 'integrate = "direct"', 0],
    ["ssh://git@github.com/simoncrypta/bercail", "gh", 'integrate = "direct"', 0],
    [ours, "gt", 'integrate = "direct"', 1],
    [ours, "gh", 'integrate = "pr"', 1],
    [ours, "gh", "", 1],
    ["https://github.com/simoncrypta/bercail2.git", "gh", 'integrate = "direct"', 1],
  ] as const) {
    sh(`git remote remove origin 2>/dev/null || true; git remote add origin ${url}; mkdir -p .bercail`, f.repo);
    writeFileSync(join(f.repo, ".bercail/policy.toml"), `${policy}\n`);
    expect((await nativeRan(landFull(f.repo, backend))).value, `${url} ${backend} ${policy}`).toEqual({ rc });
  }
});

posixOnly("a push filter's pattern rules out a CI branch only by its text before any glob character", async () => {
  f = fixture();
  const land = "bercail-land/feature/<sha>";
  for (const [file, pattern, ref, refused] of [
    // A ? makes the character before it optional.
    ["ci.yml", "bercail-lan?", land, false],
    ["ci.yml", "bercail-lanx?", land, false],
    ["ci.yml", "bercail-lanxy?", land, true],
    ["ci.yml", "é?x", land, false],
    ["ci.yml", "éa?x", land, true],
    // The pattern is longer than the branch, and starts with it.
    ["ci.yml", "bercail-lanxy?", "b", false],
    ["café.yaml", "main", land, true],
  ] as const) {
    sh("git rm -rq --cached --ignore-unmatch .github; rm -rf .github; mkdir -p .github/workflows", f.repo);
    writeFileSync(join(f.repo, ".github/workflows", file), `on:\n  push:\n    branches: ['${pattern}']\n`);
    const tree = sh("git add -A .github && git write-tree", f.repo).trim();
    const said = (await nativeRan(noPushCi(f.repo, tree, ref, "main"))).value;
    const label = `${pattern} on ${ref}`;
    if (refused) {
      expect(said, label).toContain(
        `runs on a push to ${ref}, where land's wait reads CI; ${file} runs on pushes to ${pattern}. Add `,
      );
    } else {
      expect(said, label).toBe("");
    }
  }
});

posixOnly("a handoff line's time is read as jq's fromdateiso8601 reads it", () => {
  const times = [
    "2026-01-01T00:00:01Z",
    "2026-1-1T0:0:1Z",
    "02026-01-01T00:00:01Z",
    " 2026-01-01T00:00:01Z",
    "\t2026-01-01T00:00:01Z",
    "2026- 1-01T00:00:01Z",
    "2026-01-01T 0:00:01Z",
    "2026-01-01T00:00:01 Z",
    "2026-01-01T00:00:01.5Z",
    "2026-01-01T00:00:01",
    "2026-13-01T00:00:01Z",
    "2026-00-01T00:00:01Z",
    "2026-01-00T00:00:01Z",
    "2026-01-32T00:00:01Z",
    "2026-02-30T00:00:01Z",
    "2024-02-29T12:30:45Z",
    "2026-01-01T24:00:00Z",
    "2026-01-01T00:60:00Z",
    "2026-01-01T00:00:60Z",
    "2026-01-01T00:00:61Z",
    "2026-01-01T00:00:62Z",
    "0-01-01T00:00:00Z",
    "1600-03-01T00:00:00Z",
    "1969-12-31T23:59:59Z",
    "9999-12-31T23:59:59Z",
    "+2026-01-01T00:00:01Z",
    "2026-01-01t00:00:01Z",
    "2026-01-01T00:00:01Zx",
    "",
  ];
  const ran = spawnSync("jq", ["-r", '.[] | fromdateiso8601? // "none"'], {
    input: JSON.stringify(times),
    encoding: "utf8",
  });
  const want = ran.stdout.trimEnd().split("\n");
  times.forEach((time, i) => {
    expect(String(fromIso(time) ?? "none"), JSON.stringify(time)).toBe(want[i]);
  });
});

const SHA = "0123456789abcdef0123456789abcdef01234567";

// gh answering case $CASE from $CASES/$CASE.<kind>, and its .err; an api call with no answer fails.
const CASE_GH = String.raw`#!/usr/bin/env bash
case "$*" in
  "api "*actions/runs*) k=runs ;;
  "api "*check-suites*) k=suites ;;
  "run list"*"--event push"*) k=push ;;
  *) exit 1 ;;
esac
f="$CASES/$CASE.$k"
[[ ! -e "$f.err" ]] || cat "$f.err" >&2
exec cat "$f"
`;

posixOnly(
  "the card's CI gate takes the latest runs when they are all there, no verdict from an answer it cannot read whole, and the filtered search's otherwise",
  async ({ signal }) => {
    f = fixture();
    const cases = join(f.dir, "cases");
    mkdirSync(cases);
    writeFileSync(join(f.dir, "bin/gh"), CASE_GH, { mode: 0o755 });
    // The latest runs: run 7 of workflow 5, red, in red suite 1. The filtered search: an older green run 6.
    const run = {
      id: 7,
      run_attempt: 1,
      workflow_id: 5,
      name: "CI",
      html_url: "u7",
      head_sha: SHA,
      head_branch: "feature",
      event: "push",
      status: "completed",
      conclusion: "failure",
      check_suite_id: 1,
    };
    const runs = `${JSON.stringify({ workflow_runs: [run] })}\n`;
    const suites =
      '{"total_count":1,"check_suites":[{"id":1,"app":{"slug":"github-actions"},"head_branch":"feature","status":"completed","conclusion":"failure"}]}\n';
    const push = `[{"databaseId":6,"attempt":1,"workflowDatabaseId":5,"headSha":"${SHA}","headBranch":"feature","status":"completed","conclusion":"success"}]\n`;
    const deep = `"unused":${"[".repeat(3200)}0${"]".repeat(3200)},`;
    const failed = { passed: 0, total: 1, state: "failed", why: ".github/workflows/ci.yml failure" };
    const pending = (why: string) => ({ passed: 0, total: 0, state: "pending", why });
    const unread = pending("gh api's answer could not be read whole");
    const noList = pending("gh run list printed no list of runs");
    const green = { passed: 1, total: 1, state: "green" };
    // The run's and its suite's conclusion, the filtered search's red.
    const concluded = (conclusion: string) => ({
      runs: runs.replace('"failure"', `"${conclusion}"`),
      suites: suites.replace('"failure"', `"${conclusion}"`),
      push: push.replace('"success"', '"failure"'),
    });
    const all: ReadonlyArray<readonly [string, Record<string, string>, object]> = [
      ["one document each", { runs, suites, push }, failed],
      [
        "another commit's and another branch's runs among the latest",
        {
          runs: `${JSON.stringify({
            workflow_runs: [
              run,
              { ...run, id: 8, head_sha: "f".repeat(40), check_suite_id: 2 },
              { ...run, id: 9, head_branch: "other", check_suite_id: 3 },
            ],
          })}\n`,
          suites,
          push,
        },
        failed,
      ],
      // No latest runs (gh api fails): the filtered search's list decides, one document or none.
      ["the filtered search's green list", { push }, green],
      ["the filtered search's green list, then {}", { push: `${push}\n{}\n` }, noList],
      ["the filtered search's green list, then a red document", { push: `${push}${runs}` }, noList],
      // A raw NUL: no answer. An escaped one is read.
      ["a run and suite concluded suc NUL cess", concluded("suc\0cess"), unread],
      [
        "a run and suite concluded suc\\u0000cess",
        concluded(String.raw`suc\u0000cess`),
        { ...failed, why: ".github/workflows/ci.yml suc\0cess" },
      ],
      ["the filtered search's run concluded suc NUL cess", { push: push.replace('"success"', '"suc\0cess"') }, noList],
      ["the filtered search's green list with a NUL on stderr", { push, "push.err": "\0" }, noList],
      ["a second document after the suites", { runs, suites: `${suites}\n{}\n`, push }, unread],
      ["a second document after the runs", { runs: `${runs}\n{}\n`, suites, push }, unread],
      ["no suites", { runs, suites: "", push }, unread],
      ["a member nested 3,200 deep", { runs: runs.replace("[{", `[{${deep}`), suites, push }, failed],
      // Read whole, but not every run of the commit: the filtered search decides.
      ["a suite more than listed", { runs, suites: suites.replace('"total_count":1', '"total_count":2'), push }, green],
      // Whole answers of another shape, or whose suites do not match the runs: no latest runs either.
      ...(
        [
          ["null for the runs", { runs: "null\n" }],
          ["a list for the runs", { runs: "[]\n" }],
          ["a number for the runs", { runs: "7\n" }],
          ["null for workflow_runs", { runs: '{"workflow_runs":null}\n' }],
          ["workflow_runs that are no objects", { runs: '{"workflow_runs":[null,5]}\n' }],
          ["a run with no suite id", { runs: runs.replace(',"check_suite_id":1', "") }],
          ["null for the suites", { suites: "null\n" }],
          ["a list for the suites", { suites: "[]\n" }],
          ["an empty object for the suites", { suites: "{}\n" }],
          ["true for check_suites", { suites: '{"total_count":1,"check_suites":true}\n' }],
          ["a string for check_suites", { suites: '{"total_count":2,"check_suites":"ab"}\n' }],
          ["a string for total_count", { suites: suites.replace('"total_count":1', '"total_count":"1"') }],
          ["a suite whose app is a number", { suites: suites.replace('{"slug":"github-actions"}', "5") }],
          ["a suite of another app", { suites: suites.replace("github-actions", "dependabot") }],
          ["a suite of another branch", { suites: suites.replace('"feature"', '"other"') }],
          ["a suite with another status", { suites: suites.replace('"completed"', '"queued"') }],
        ] as const
      ).map(([label, files]) => [label, { runs, suites, push, ...files }, green] as const),
    ];
    for (const [i, [label, files, want]] of all.entries()) {
      signal.throwIfAborted();
      for (const [name, text] of Object.entries(files)) {
        writeFileSync(join(cases, `${i}.${name}`), text);
      }
      const ran = await nativeRan(
        landGate("github.com/o/r", SHA, "feature", [{ id: 5, path: ".github/workflows/ci.yml" }]),
        { CASES: cases, CASE: String(i) },
      );
      // The reviver can hit Node's stack limit on the deep one. It must not fall back to green.
      if (files.runs?.includes(deep) && ran.value.state === "pending") {
        expect(ran.value, label).toEqual(unread);
      } else {
        expect(ran.value, label).toEqual(want);
      }
    }
  },
);

posixOnly(
  "the land event names each run that did not pass, whatever its shape, and the desk's job as recorded",
  async () => {
    f = fixture();
    const { repo } = f;
    const sha = sh("git branch feature && git rev-parse HEAD", repo).trim();
    const state = join(f.home, ".local/state/bercail");
    mkdirSync(state, { recursive: true });
    writeFileSync(
      join(state, "handoffs.jsonl"),
      `${JSON.stringify({ path: repo, issue: 7, issue_title: false })}\n${JSON.stringify({ path: "/x", issue: "other" })}\n`,
    );
    const runs = [
      { name: "CI", conclusion: "success", url: "u1" },
      { name: "Lint", conclusion: null, url: "u2" },
      { name: null, conclusion: "failure", url: null },
      { name: { a: 1 }, conclusion: false, url: "u4" },
    ];
    const { value } = await nativeRan(landEvent(repo, sha, "feature", { status: "failed", runs }, "120", "feature"));
    expect(value).toMatchObject({
      land: { status: "failed", head: sha, branch: "feature", runs },
      desk: { issue: 7, issue_title: null },
      text: `CI did not pass on feature at ${sha.slice(0, 12)} in repo (Lint unfinished, null failure, {"a":1} unfinished). Do not land it: the desk fixes it.`,
    });
  },
);
