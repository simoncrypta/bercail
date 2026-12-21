// The shared fixture of the files that test bercail land <worktree> and land --wait
// (src/commands/land.ts), moved from tests/land.bats: tests/land.test.ts, land_refused,
// land_stacked, land_push, land_signals, land_wait and land_wait_gh. Shep commits a
// desk's described change and starts the background wait for its CI in an hc terminal;
// the wait polls the commit's CI and writes one land event into Shep's inbox. Each case builds its own repo
// with real git in a temp HOME, with stand-ins for hc (runs the wait in the foreground),
// gh (answers from $RUNS), bd and entire first on PATH. The compiled command runs as
// bin/bercail runs it, a child with its words after --; LAND_VIA_BASH=1 runs the same
// cases against lib/land.sh's cmd_land instead, as the port was checked, and the wait
// land starts through hc is bash's too. tests/land.bats keeps one chain through
// bin/bercail. Importing this file registers the beforeEach that builds a case's repo
// and the afterEach that removes it, for the importing file's tests. The cases are split
// over files so that tests/plan.sh can deal them to different CI shards: together they
// took about 450 seconds on CI in one file.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";

export const ROOT = join(import.meta.dirname, "..");
// bash, git and jq build the fixtures; none is on the Windows CI job.
export const posixOnly = it.skipIf(process.platform === "win32");
export const VIA_BASH = process.env.LAND_VIA_BASH === "1";
// The compiled bercail as bin/bercail runs it: tests/run.sh's bundle of this checkout, else src.
export const MAIN =
  process.env.TESTS_BUNDLE && process.env.TESTS_BUNDLE_OF === ROOT
    ? process.env.TESTS_BUNDLE
    : join(ROOT, "src/main.ts");
// A land runs Node, then the wait through bin/bercail: seconds, not milliseconds.
export const SLOW = 120_000;

// $ before a brace, which the template would take for its own.
const D = "$";
// tests/land.bats's helpers, for the fixtures.
const PRELUDE = String.raw`
set -euo pipefail
fail() { printf 'FAIL: %s\n' "$*" >&2; return 1; }
# A staged change with evidence and a stamped description titled $1.
described() {
  printf 'new\n' >>file.txt
  git add file.txt
  mkdir -p .bercail
  jq -n --arg t "$(git write-tree)" \
    '{tree: $t, checks: [{kind: "test", command: "bash tests/run.sh", exit_code: 0, evidence: "all passed"}]}' >.bercail/validate.json
  printf -- '---\ntitle: %s\n---\nAdds a line for readers of file.txt.\n\nValidation: bash tests/run.sh passed.\n' \
    "${D}{1:-file: add a line}" >.bercail/description.md
  "$ROOT/bin/bercail" describe stamp >/dev/null || fail "stamp"
}
# CI runs for the commit, one per argument, each newer than the one before:
# name:status:conclusion[:workflow file[:branch[:headBranch:headSha[:event]]]].
runs() {
  local spec id=0
  for spec in "$@"; do
    IFS=: read -r name status conclusion workflow branch head_branch head_sha event <<<"$spec"
    id=$((id + 1))
    jq -nc --arg n "$name" --arg s "$status" --arg c "$conclusion" --arg w "$workflow" --arg b "$branch" \
      --arg hb "$head_branch" --arg hs "$head_sha" --arg e "${D}{event:-push}" --argjson id "$id" '
      {databaseId: $id, attempt: 1, workflowDatabaseId: (if $w == "" then $n else $w end), name: $n, status: $s,
       conclusion: $c, workflow: $w, branch: $b, event: $e, url: "https://github.com/o/r/actions/runs/\($id)"}
      + (if $hs == "" then {} else {headBranch: $hb, headSha: $hs} end)'
  done | jq -s . >"$RUNS"
}
# A committed policy that integrates straight to the trunk.
direct() {
  mkdir -p .bercail
  printf 'integrate = "direct"\n' >.bercail/policy.toml
  git add -f .bercail/policy.toml && git commit -qm policy
}
# bercail's own repo landing straight to its trunk: integrate direct, origin
# pushes to bercail's GitHub repo, and its ci.yml on the trunk.
gated() {
  mkdir -p .bercail .github/workflows
  printf 'integrate = "direct"\n' >.bercail/policy.toml
  printf 'name: CI\non: push\n' >.github/workflows/ci.yml
  git add -f .bercail/policy.toml .github/workflows/ci.yml && git commit -qm gated
  git branch -f main HEAD
  git remote add origin "${D}{1:-https://github.com/simoncrypta/bercail.git}"
}
# A direct repo where the desk's job bercail-c1 was dispatched stacked on task
# bercail-p1 (open): its branch, feature, is cut from the parent branch's
# stack-base commit, kept as the parent's head in bercail-c1's task record,
# with the child's own change staged on top. bd answers show from $BD/<id>.json.
stacked() {
  direct
  git branch -f main HEAD
  git checkout -qb parent
  printf 'parent\n' >parent.txt
  git add parent.txt && git commit -qm "stack base: parent work, unreviewed"
  git branch -qD feature && GIT_COMMITTER_DATE=2026-01-01T00:00:00Z git checkout -qb feature
  mkdir -p "$XDG_STATE_HOME/bercail"
  jq -nc --arg p "$(git rev-parse --show-toplevel)" --arg at 2026-01-01T00:00:01Z \
    '{at: $at, path: $p, branch: "feature", issue: "bercail-c1", base: "parent"}' \
    >"$XDG_STATE_HOME/bercail/handoffs.jsonl"
  jq -n --arg h "$(git rev-parse HEAD)" '[{id: "bercail-c1", status: "in_progress", metadata: {bercail_task: {stack: {reason: "asked",
    parents: [{task: "task:bercail-p1", path: "/elsewhere", branch: "parent", head: $h}]}}}}]' >"$BD/bercail-c1.json"
  parent in_progress
  described "file: add a line"
}
# The parent issue's status $1, closed with the reason $2.
parent() { jq -n --arg s "$1" --arg r "${D}{2:-}" '[{id: "bercail-p1", status: $s, close_reason: $r}]' >"$BD/bercail-p1.json"; }
# The desk restacks: HEAD on the trunk's tip, its index as it was, and the description restamped.
restack() { git reset -q --soft main; "$ROOT/bin/bercail" describe stamp >/dev/null; }
# The desk restacks early: HEAD on the trunk's tip with only its own change staged.
own_change() {
  git reset -q --soft main && git read-tree main && git add file.txt
  retree
}
# validate.json and the stamp for the staged tree.
retree() {
  jq --arg t "$(git write-tree)" '.tree = $t' .bercail/validate.json >"$TMPDIR/v" && mv "$TMPDIR/v" .bercail/validate.json
  "$ROOT/bin/bercail" describe stamp >/dev/null
}
# The desk's handoff line, updated by jq with the arguments given.
handoff() { jq -c "$@" "$XDG_STATE_HOME/bercail/handoffs.jsonl" >"$TMPDIR/h" && mv "$TMPDIR/h" "$XDG_STATE_HOME/bercail/handoffs.jsonl"; }
# A trunk commit on main with FILE (relative) set to the text $2, on the parent $3 (main).
on_trunk() {
  local blob
  blob="$(printf '%s' "$2" | git hash-object -w --stdin)"
  git update-ref refs/heads/main "$(git commit-tree -p "${D}{3:-main}" -m "trunk: $1" \
    "$(git ls-tree "${D}{3:-main}" | grep -v "	$1\$" | { cat; printf '100644 blob %s\t%s\n' "$blob" "$1"; } | git mktree)")"
}
# The task record pins $1 as the parent's head.
pinned() { jq --arg h "$1" '.[0].metadata.bercail_task.stack.parents[0].head = $h' "$BD/bercail-c1.json" >"$TMPDIR/r" && mv "$TMPDIR/r" "$BD/bercail-c1.json"; }
# N green runs of another branch, before (older than) or after the runs in $RUNS.
others() {
  jq --argjson n "$1" --arg where "$2" '
    [range($n) | {databaseId: (1000 + .), attempt: 1, workflowDatabaseId: "Other", name: "Other", status: "completed",
      conclusion: "success", workflow: "", branch: "other", event: "push", headBranch: "other", headSha: "0", url: ""}] as $o
    | if $where == "before" then $o + . else . + $o end' "$RUNS" >"$RUNS.tmp" && mv "$RUNS.tmp" "$RUNS"
}
# Hide the runs at the jq PATH from GitHub's filtered search, as one that lags does.
unlisted() { jq "$1 |= map(.filtered = {hidden: true})" "$RUNS" >"$RUNS.tmp" && mv "$RUNS.tmp" "$RUNS"; }
# The trunk gets a commit of its own, and the desk merges it into feature, uncommitted.
merged() {
  git branch -f main HEAD
  git checkout -q main
  printf 'trunk\n' >trunk.txt && git add trunk.txt && git commit -qm trunk
  git checkout -q feature
  git merge -q --no-commit --no-ff main
}
`;

// The stand-ins at the process boundary, each logging its argv to $LOG.
export const STAND_INS: Record<string, string> = {
  // hc: logs its argv, then runs the command after -- where hc run would start it.
  hc: String.raw`#!/usr/bin/env bash
printf 'hc %s\n' "$*" >>"$LOG"
while [[ $# -gt 0 && "$1" != -- ]]; do shift; done
shift
"$@" >>"$LOG" 2>&1 || exit 1
printf '{"address":"t1","name":"land-x"}\n'
`,
  // gh: run list prints the newest --limit runs in $RUNS that match its --branch,
  // --workflow and --event (a run with no branch matches any), with the commit and
  // branch asked for unless the run names its own. A list with no --branch holds
  // every branch's runs. A list asked for a --commit or --branch is GitHub's
  // filtered search: it shows a run's .filtered fields over its own, as a search
  // that lags does, and with UNINDEXED set it is empty. api lists the newest 100
  // runs in $RUNS as GitHub's REST API does, and the first 100 of a commit's check
  // suites: one for each run in $RUNS that names that commit, with the run's status
  // and conclusion, or its .suite fields, as a rerun the list does not show yet.
  // workflow list prints the workflows of $RUNS.
  gh: String.raw`#!/usr/bin/env bash
printf 'gh %s\n' "$*" >>"$LOG"
case "$1 $2" in
  "run list") ;;
  "workflow list") exec jq '[.[] | {id: .workflowDatabaseId, path: ".github/workflows/\(.workflow)"}] | unique' "$RUNS" ;;
  api\ *) [[ "$*" != *actions/runs* ]] || exec jq '{workflow_runs: (.[-100:] | reverse | map({id: .databaseId,
      run_attempt: .attempt, workflow_id: .workflowDatabaseId, name, html_url: .url, head_sha: .headSha,
      head_branch: .headBranch, event, status, conclusion, check_suite_id: (.databaseId + 5000)}))}' "$RUNS"
    [[ "$*" =~ commits/([0-9a-f]+)/check-suites ]] || exit 1
    exec jq --arg c "${D}{BASH_REMATCH[1]}" '[.[] | select(.headSha == $c)] | {total_count: length, check_suites:
      (reverse | .[:100] | map({id: (.databaseId + 5000), app: {slug: "github-actions"}, head_branch: .headBranch, status, conclusion}
        + (.suite // {})))}' "$RUNS" ;;
  *) exit 1 ;;
esac
branch="" workflow="" commit="" event="" limit=1000
while (($#)); do
  case "$1" in
    --commit) commit="$2" ;;
    --branch) branch="$2" ;;
    --workflow) workflow="$2" ;;
    --event) event="$2" ;;
    --limit) limit="$2" ;;
  esac
  shift
done
[[ -z "${D}{UNINDEXED:-}" || -z "$commit$branch" ]] || { printf '[]\n'; exit 0; }
jq --arg b "$branch" --arg w "$workflow" --arg c "$commit" --arg e "$event" --argjson l "$limit" \
  'if type == "array" then map(select(($b == "" or .branch == "" or .branch == $b) and ($w == "" or .workflow == $w) and ($e == "" or .event == $e))
    | .headBranch = (.headBranch // $b) | .headSha = (.headSha // $c)
    | if $c != "" or $b != "" then . + (.filtered // {}) else . end) | map(select(.hidden | not)) | .[-$l:] else . end' "$RUNS"
`,
  // bd: show answers from $BD/<id>.json, else as bd does for an id it does not know.
  bd: String.raw`#!/usr/bin/env bash
printf 'bd %s\n' "$*" >>"$LOG"
[[ "$1" == show && -f "$BD/$2.json" ]] || { printf '{"error":"no issues found matching %s"}\n' "$2"; exit 1; }
cat "$BD/$2.json"
`,
  // entire: land never asks it; a call is logged and fails.
  entire: '#!/bin/sh\nprintf \'entire %s\\n\' "$*" >>"$LOG"\nexit 1\n',
  // The Node this suite runs on, for describe stamp: never a version manager's shim.
  node: `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
};

// The bercail the wait land starts runs: this checkout's bin/bercail, or with
// LAND_VIA_BASH=1, bash's cmd_land as bin/bercail ran it before the port.
const BASH_SELF = String.raw`#!/usr/bin/env bash
[[ "$1" != land ]] || shift
set -euo pipefail; source "$BERCAIL_ROOT/lib/common.sh"; for n in "${D}{BERCAIL_LIBS[@]}"; do source "$BERCAIL_ROOT/lib/$n.sh"; done
source "$BERCAIL_ROOT/lib/land.sh"; cmd_land "$@"
`;
export const self = () => (VIA_BASH ? join(dir, "bercail-bash") : join(ROOT, "bin/bercail"));

export let dir: string;
export let repo: string;
export let log: string;
export let inbox: string;

// A bash script with the helpers, in CWD: its stdout; a failure fails the test.
export const sh = (script: string, cwd = repo) => {
  const ran = spawnSync("bash", ["-c", `${PRELUDE}\n${script}`], {
    cwd,
    env: { ...process.env, ROOT },
    encoding: "utf8",
  });
  if (ran.status !== 0) {
    throw new Error(`${script}\nexited ${ran.status}: ${ran.stderr}`);
  }
  return ran.stdout.replace(/\n$/, "");
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "land-"));
  const home = join(dir, "home");
  for (const sub of ["bin", "home", "tmp", "run", "bd"]) {
    mkdirSync(join(dir, sub), { mode: 0o700 });
  }
  for (const [name, text] of Object.entries(STAND_INS)) {
    writeFileSync(join(dir, "bin", name), text, { mode: 0o755 });
  }
  writeFileSync(join(dir, "bercail-bash"), BASH_SELF, { mode: 0o755 });
  for (const [name, value] of Object.entries(process.env)) {
    if (/^(GIT_|BERCAIL_|HC_|XDG_)/.test(name) && value !== undefined) {
      vi.stubEnv(name, undefined);
    }
  }
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
  vi.stubEnv("XDG_STATE_HOME", join(home, ".local/state"));
  vi.stubEnv("XDG_DATA_HOME", join(home, ".local/share"));
  vi.stubEnv("XDG_CACHE_HOME", join(home, ".cache"));
  vi.stubEnv("XDG_RUNTIME_DIR", join(dir, "run"));
  vi.stubEnv("TMPDIR", join(dir, "tmp"));
  vi.stubEnv("BERCAIL_SCRATCH_ROOT", join(dir, "scratch"));
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(dir, "gitconfig"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_CEILING_DIRECTORIES", dir);
  vi.stubEnv("PATH", `${join(dir, "bin")}:/usr/bin:/bin`);
  vi.stubEnv("BERCAIL_ROLE", "shep");
  vi.stubEnv("BERCAIL_LAND_POLL", "0");
  vi.stubEnv("BERCAIL_LAND_TIMEOUT", "0");
  log = join(dir, "log");
  vi.stubEnv("LOG", log);
  vi.stubEnv("RUNS", join(dir, "runs.json"));
  vi.stubEnv("BD", join(dir, "bd"));
  writeFileSync(log, "");
  inbox = join(home, ".local/state/bercail/shep/inbox");
  mkdirSync(inbox, { recursive: true });
  sh(
    "git config --global user.name test && git config --global user.email test@example.com && git config --global init.defaultBranch main",
    dir,
  );
  repo = join(dir, "repo");
  mkdirSync(repo);
  sh(
    "git init -q && printf 'base\\n' >file.txt && git add file.txt && git commit -qm base && git checkout -qb feature",
  );
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

export interface Ran {
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number;
}

// bercail land WORDS..., from the repo, as bin/bercail runs it: compiled, its
// words after --; or, with LAND_VIA_BASH=1, bash's cmd_land under bin/bercail's
// set -euo pipefail with its libs. The wait it starts runs this checkout's bin/bercail.
export const land = (...words: Array<string>): Ran => {
  const env = { ...process.env, BERCAIL_ROOT: ROOT, BERCAIL_SELF: self() };
  const ran = VIA_BASH
    ? spawnSync(
        "bash",
        [
          "-c",
          'set -euo pipefail; source "$0/lib/common.sh"; for n in "${BERCAIL_LIBS[@]}"; do source "$0/lib/$n.sh"; done; source "$0/lib/land.sh"; cmd_land "$@"',
          ROOT,
          ...words,
        ],
        { cwd: repo, env, encoding: "utf8" },
      )
    : spawnSync(process.execPath, [MAIN, "land", "--", ...words], {
        cwd: repo,
        env,
        encoding: "utf8",
      });
  // A shell's $?: a land killed by a signal is 128 and its number, as bash's own SIGINT ends it.
  return {
    stdout: ran.stdout,
    stderr: ran.stderr,
    status: ran.status ?? 128 + (ran.signal ? constants.signals[ran.signal] : 0),
  };
};

export const head = () => sh("git rev-parse HEAD");
export const short = (sha: string) => sha.slice(0, 12);
export const logText = () => readFileSync(log, "utf8");
export const clearLog = () => writeFileSync(log, "");
export const events = () => readdirSync(inbox).filter((name) => name.endsWith(".json"));
export const clearInbox = () => {
  for (const name of events()) {
    rmSync(join(inbox, name));
  }
};
// The one event in Shep's inbox.
export const event = () => {
  const all = events();
  expect(all, "one event").toHaveLength(1);
  return JSON.parse(readFileSync(join(inbox, all[0] ?? ""), "utf8"));
};
// XDG_STATE_HOME as the hc argv carries it.
export const state = () => process.env.XDG_STATE_HOME ?? "";
// The hc line land logs for SHA and the wait's words after the sha.
export const hcLine = (sha: string, ...wait: Array<string>) =>
  `hc run --bg --name land-${short(sha)} --cwd ${repo} --outlive-parent --no-notify --rm --label bercail.land=wait --label bercail.land_head=${sha} -- env BERCAIL_ROLE=shep XDG_STATE_HOME=${state()} ${self()} land --wait ${sha} ${wait.join(" ")} ${repo}`;
// What land prints once it started the wait, by the push line for Shep.
export const startedText = (sha: string, subject: string, next: string) =>
  `committed ${short(sha)} on feature: ${subject}\nwaiting for CI on it in hc terminal land-${short(sha)}; the result comes to Shep as a land event\nnext: ${next}\n`;
// The hc and gh calls in the log: a wait started, or gh asked.
export const started = () =>
  logText()
    .split("\n")
    .filter((line) => /^(hc|gh) /.test(line));
// Land refused, nothing committed, no wait started, no event.
export const refusedWith = (ran: Ran, before: string, stderr: string, status = 1) => {
  expect(ran).toEqual({ stdout: "", stderr, status });
  expect(head(), "no commit").toBe(before);
  expect(started(), "hc or gh ran").toEqual([]);
  expect(events(), "an event").toEqual([]);
};
export const green = () => sh("runs CI:completed:success");

// The check's warning, and land's refusal, of a trunk REF one commit past the change.
export const MOVED = (ref: string) =>
  `the base moved: ${ref} has 1 commit(s) this change is not on; run bercail catch-up <worktree> for a staged patch (otherwise rebase, restack or merge), then rerun /validate`;

// Land is refused before any commit or wait, with the reason WHY after the issue.
export const refusedStacked = (why: string) => {
  const before = head();
  const index = sh("git write-tree");
  const ran = land(repo);
  expect(ran.status, ran.stderr).toBe(1);
  expect(ran.stdout).toBe("");
  expect(ran.stderr).toContain(`bercail land: refusing to commit: bercail-c1 ${why}`);
  expect(ran.stderr).toMatch(/; no commit was made\n$/);
  expect(head(), "a commit was made").toBe(before);
  expect(sh("git write-tree"), "the index changed").toBe(index);
  expect(started(), "hc or gh ran").toEqual([]);
  return ran;
};

// util-linux's setsid --wait, which runs land as its own session's leader.
const SETSID = spawnSync("sh", ["-c", "command -v setsid && setsid --version"], { encoding: "utf8" });
export const setsid =
  SETSID.status === 0 && SETSID.stdout.includes("util-linux") ? SETSID.stdout.split("\n")[0] : undefined;
export const inSession = it.skipIf(process.platform === "win32" || setsid === undefined);

// land --wait's helpers, for tests/land_wait.test.ts and tests/land_wait_gh.test.ts.
// land --wait SHA WORDS... REPO, as the hc terminal runs it.
export const waitOn = (sha: string, ...words: Array<string>) => land("--wait", sha, ...words, repo);
// What the wait prints once it wrote its event.
export const said = (sha: string, status: string): Ran => ({
  stdout: `CI on ${short(sha)}: ${status}\n`,
  stderr: "",
  status: 0,
});
// The gh calls in the log.
export const asked = () =>
  logText()
    .split("\n")
    .filter((line) => line.startsWith("gh "));
// The wait refused before gh was asked: no event.
export const waitRefused = (ran: Ran, stderr: string, status = 1) => {
  expect(ran).toEqual({ stdout: "", stderr, status });
  expect(events(), "an event").toEqual([]);
  expect(asked(), "gh was asked").toEqual([]);
};
// An event's time, as date -u +%Y-%m-%dT%H:%M:%SZ writes it.
export const AT = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/g;
// The gh stand-in moved aside, once, for a gh that wraps it.
export const wrapGh = (script: string) => {
  if (!existsSync(join(dir, "gh.real"))) {
    writeFileSync(join(dir, "gh.real"), readFileSync(join(dir, "bin/gh")), { mode: 0o755 });
  }
  writeFileSync(join(dir, "bin/gh"), `#!/usr/bin/env bash\nREAL=${JSON.stringify(join(dir, "gh.real"))}\n${script}`, {
    mode: 0o755,
  });
};
// gh answering from files in the test's folder, by its words: api's runs and
// suites, run list (and ci.yml's), workflow list. Each case is a shell line.
export const ghFrom = (cases: string) =>
  wrapGh(`printf 'gh %s\\n' "$*" >>"$LOG"\ncd ${JSON.stringify(dir)}\ncase "$*" in\n${cases}\nesac\nexit 1\n`);
