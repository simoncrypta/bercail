import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";
import { Effect } from "effect";
import type { Records } from "../src/shep/context.ts";
import { queue, queueText } from "../src/shep/queue.ts";
import { native } from "./parity_harness.ts";

const posix = it.skipIf(process.platform === "win32");
let home: string;
let repo: string;
const fake = (name: string, script: string) =>
  writeFileSync(join(home, "bin", name), `#!/bin/sh\nprintf '%s\\n' '${name} '"$*" >>"$HOME/log"\n${script}\n`, {
    mode: 0o700,
  });
const records = (branch: string, issue: string): Records =>
  new Map([
    [
      `${repo}\x1f${issue}`,
      { repo, path: `${repo}.${branch}`, issue, branch, desk: "t1", space: "sp1", label: null, model: null },
    ],
  ]);

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "shep-queue-"));
  repo = join(home, "app");
  for (const key of Object.keys(process.env)) {
    if (/^(HC_|HERDR_|BERCAIL_|BD_|BEADS_|GIT_|GH_|ENTIRE_|BASH_ENV)/.test(key)) vi.stubEnv(key, undefined);
  }
  vi.stubEnv("HOME", home);
  for (const key of [
    "XDG_RUNTIME_DIR",
    "XDG_CONFIG_HOME",
    "XDG_STATE_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
    "TMPDIR",
  ]) {
    mkdirSync(join(home, key));
    vi.stubEnv(key, join(home, key));
  }
  mkdirSync(join(home, "bin"));
  vi.stubEnv("PATH", join(home, "bin"));
  mkdirSync(join(repo, ".bercail"), { recursive: true });
  writeFileSync(join(repo, ".bercail/policy.toml"), "review_budget = 2\n");
  fake("herdr-app", "exit 1");
  fake("hc", "exit 1");
  fake(
    "git",
    String.raw`
if [ "$1" = -C ]; then cd "$2" || exit 1; shift 2; fi
case "$*" in
  'remote -v') echo 'origin git@github.com:o/app.git (fetch)' ;;
  'remote get-url origin') echo 'entire://host/et/lab/app' ;;
  'rev-parse --show-toplevel') pwd ;;
  'worktree list --porcelain') echo "worktree $HOME/app" ;;
  'rev-parse --path-format=absolute --git-path MERGE_HEAD') echo "$PWD/MERGE_HEAD" ;;
  'rev-parse --path-format=absolute --git-path index') echo "$PWD/index" ;;
  'diff --cached --quiet') [ ! -f "$PWD/staged" ] ;;
  'diff --cached --numstat -z') [ ! -f "$PWD/staged" ] || exit 128 ;;
  status*) exit 0 ;;
  write-tree) echo tree ;;
  *) exit 1 ;;
esac`,
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

posix("a PR for a gone handoff counts even without a request; lockfiles and drafts don't", async () => {
  fake(
    "gh",
    `case "$1 $2" in
    'api user') echo me ;;
    'pr list') echo '[{"number":1,"title":"Start","url":"u1","headRefName":"fix","files":[{"path":"lib/a","additions":1,"deletions":2},{"path":"sub/go.sum","additions":90,"deletions":0}]},
      {"number":2,"headRefName":"fix","isDraft":true}, {"number":3,"headRefName":"fix","reviewDecision":"APPROVED"}]' ;;
    *) exit 1 ;;
  esac`,
  );
  const result = await native(queue([{ path: repo, backend: "gh" }], [], records("fix", "app-1"), repo));
  expect(queueText(result, home)).toBe(`Review queue: 3 lines in 1 change
~/app: 3 of 2 lines, over its review budget
- PR #1: Start · 3 lines · u1
~/app is over its review budget: 3 lines wait on the person, the budget is 2. Report it; accepted work is not held for review budget.`);
});

posix("the board's queue only borrows a title from the job's own repo", async () => {
  const cwd = `${repo}.merge`;
  mkdirSync(cwd);
  writeFileSync(join(cwd, "MERGE_HEAD"), "abc\n");
  const issue = { id: "trail:1", status: "open" };
  const known = [
    { path: repo, backend: null, issues: [{ ...issue, title: "Here" }] },
    { path: `${repo}-other`, backend: null, issues: [{ ...issue, title: "Elsewhere" }] },
  ];
  const result = await native(queue(known, [], records("merge", issue.id), ""));
  expect(result.items).toMatchObject([{ repo, issue: issue.id, title: "Here" }]);
});

posix("a closed job's empty merge waits for review with its desk's title and index time", async () => {
  const cwd = `${repo}.merge`;
  mkdirSync(cwd);
  mkdirSync(join(repo, ".beads"));
  writeFileSync(join(cwd, "MERGE_HEAD"), "abc\n");
  writeFileSync(join(cwd, "index"), "index");
  utimesSync(join(cwd, "index"), 1700000000, 1700000000);
  fake("bd", `echo '[{"id":"app-3","status":"closed","title":"Old title"}]'`);
  const desk = {
    repo,
    cwd,
    address: "t9",
    state: "idle",
    bg: false,
    title: "Keep me",
    issue: null,
    space: null,
    name: null,
    model: null,
    turn: null,
    stale_code: false,
  };
  const result = await native(queue([{ path: repo, backend: null }], [desk], records("merge", "app-3"), ""));
  expect(result.items).toMatchObject([
    {
      kind: "staged",
      state: "unknown",
      issue: "app-3",
      title: "Keep me",
      space: "sp1",
      desk: "t9",
      counts: true,
      change: { files: 0, lines: 0 },
      since: "2023-11-14T22:13:20Z",
      why: "issue closed but staged changes remain; custody/outcome unproven",
    },
  ]);
});

posix("a staged change git cannot measure fails the queue rather than disappearing", async () => {
  const path = `${repo}.fix`;
  mkdirSync(path);
  writeFileSync(join(path, "staged"), "");
  const failed = await native(
    Effect.isFailure(queue([{ path: repo, backend: null }], [], records("fix", "app-1"), repo)),
  );
  expect(failed).toBe(true);
  expect(readFileSync(join(home, "log"), "utf8")).toContain("diff --cached --numstat -z");
});

posix("the board's trail list is reused and a failed gate outweighs mergeable", async () => {
  fake(
    "entire",
    `case "$*" in
    'trail show 7 --project et/lab --json') echo '{"number":7,"title":"Fix","changes":[{"number":9,"status":"open","branch":"fix","repository":"app","url":"u9","readyForReview":false,"mergeability":{"head_sha":"abc","mergeable":true,"gates":[{"blocking":true,"gate_key":"checks","outcome":"failed"}]}}]}' ;;
    'trail finding list --trail app/9 --project et/lab --json') echo '{"counts":{"Open":1,"OpenHigh":1,"OpenMedium":0,"OpenLow":0}}' ;;
    *) exit 1 ;;
  esac`,
  );
  const result = await native(
    queue([{ path: repo, backend: "entire", review: ["7"] }], [], records("fix", "trail:7"), ""),
  );
  expect(result.items).toMatchObject([
    {
      path: `${repo}.fix`,
      space: "sp1",
      kind: "trail",
      findings: { open: 1, high: 1 },
      gates: { state: "failed", text: "checks failed; a draft, so approvals wait on entire trail ready" },
    },
  ]);
  expect(readFileSync(join(home, "log"), "utf8")).not.toContain("entire trail list");
});

posix("a malformed finding count fails the queue, never reading as no reviews", async () => {
  fake(
    "entire",
    `case "$1 $2" in
    'trail list') echo '{"items":[{"number":7,"phase":"building","status":"open"}]}' ;;
    'trail show') echo '{"number":7,"changes":[{"number":9,"status":"open","repository":"app"}]}' ;;
    'trail finding') echo '{"counts":{"Open":0,"OpenHigh":0,"OpenMedium":0}}' ;;
    *) exit 1 ;;
  esac`,
  );
  const failed = await native(Effect.isFailure(queue([{ path: repo, backend: "entire" }], [], new Map(), repo)));
  expect(failed).toBe(true);
  expect(readFileSync(join(home, "log"), "utf8")).toContain("entire trail finding list --trail app/9");
});
