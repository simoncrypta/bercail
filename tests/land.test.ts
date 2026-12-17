// bercail land <worktree> and land --wait (src/commands/land.ts), moved from
// tests/land.bats: Shep commits a desk's described change and starts the
// background wait for its CI in an hc terminal; the wait polls the commit's CI
// and writes one land event into Shep's inbox. Each case builds its own repo
// with real git in a temp HOME, with stand-ins for hc (runs the wait in the
// foreground), gh (answers from $RUNS), bd and entire first on PATH. The
// compiled command runs as bin/bercail runs it, a child with its words after
// --; LAND_VIA_BASH=1 runs the same cases against lib/land.sh's cmd_land
// instead, as the port was checked, and the wait land starts through hc is
// bash's too. tests/land.bats keeps one chain through bin/bercail.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";

const ROOT = join(import.meta.dirname, "..");
// bash, git and jq build the fixtures; none is on the Windows CI job.
const posixOnly = it.skipIf(process.platform === "win32");
const VIA_BASH = process.env.LAND_VIA_BASH === "1";
// A land runs Node, then the wait through bin/bercail: seconds, not milliseconds.
const SLOW = 120_000;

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
const STAND_INS: Record<string, string> = {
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
const self = () => (VIA_BASH ? join(dir, "bercail-bash") : join(ROOT, "bin/bercail"));

let dir: string;
let repo: string;
let log: string;
let inbox: string;

// A bash script with the helpers, in CWD: its stdout; a failure fails the test.
const sh = (script: string, cwd = repo) => {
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

interface Ran {
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number;
}

// bercail land WORDS..., from the repo, as bin/bercail runs it: compiled, its
// words after --; or, with LAND_VIA_BASH=1, bash's cmd_land under bin/bercail's
// set -euo pipefail with its libs. The wait it starts runs this checkout's bin/bercail.
const land = (...words: Array<string>): Ran => {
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
    : spawnSync(process.execPath, [join(ROOT, "src/main.ts"), "land", "--", ...words], {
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

const head = () => sh("git rev-parse HEAD");
const short = (sha: string) => sha.slice(0, 12);
const logText = () => readFileSync(log, "utf8");
const clearLog = () => writeFileSync(log, "");
const events = () => readdirSync(inbox).filter((name) => name.endsWith(".json"));
const clearInbox = () => {
  for (const name of events()) {
    rmSync(join(inbox, name));
  }
};
// The one event in Shep's inbox.
const event = () => {
  const all = events();
  expect(all, "one event").toHaveLength(1);
  return JSON.parse(readFileSync(join(inbox, all[0] ?? ""), "utf8"));
};
// XDG_STATE_HOME as the hc argv carries it.
const state = () => process.env.XDG_STATE_HOME ?? "";
// The hc line land logs for SHA and the wait's words after the sha.
const hcLine = (sha: string, ...wait: Array<string>) =>
  `hc run --bg --name land-${short(sha)} --cwd ${repo} --outlive-parent --no-notify --rm --label bercail.land=wait --label bercail.land_head=${sha} -- env BERCAIL_ROLE=shep XDG_STATE_HOME=${state()} ${self()} land --wait ${sha} ${wait.join(" ")} ${repo}`;
// What land prints once it started the wait, by the push line for Shep.
const startedText = (sha: string, subject: string, next: string) =>
  `committed ${short(sha)} on feature: ${subject}\nwaiting for CI on it in hc terminal land-${short(sha)}; the result comes to Shep as a land event\nnext: ${next}\n`;
// The hc and gh calls in the log: a wait started, or gh asked.
const started = () =>
  logText()
    .split("\n")
    .filter((line) => /^(hc|gh) /.test(line));
// Land refused, nothing committed, no wait started, no event.
const refusedWith = (ran: Ran, before: string, stderr: string, status = 1) => {
  expect(ran).toEqual({ stdout: "", stderr, status });
  expect(head(), "no commit").toBe(before);
  expect(started(), "hc or gh ran").toEqual([]);
  expect(events(), "an event").toEqual([]);
};
const green = () => sh("runs CI:completed:success");

posixOnly(
  "a green branch is committed with its described text, its wait started with hc's exact argv, and reaches Shep as ready",
  () => {
    sh('described "file: add a line"');
    green();
    const ran = land(repo);
    const sha = head();
    expect(ran).toEqual({
      stdout: startedText(sha, "file: add a line", `git -C ${repo} push origin feature, so its CI runs`),
      stderr: "",
      status: 0,
    });
    expect(sh("git log -1 --format=%B")).toBe(
      "file: add a line\n\nAdds a line for readers of file.txt.\n\nValidation: bash tests/run.sh passed.\n\nWritten with bercail; not yet reviewed\n",
    );
    expect(sh("git diff --cached --name-only"), "the staged change was committed").toBe("");
    expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", "feature"));
    expect(logText()).toContain(`gh run list --commit ${sha} --branch feature --event push`);
    const ev = event();
    expect(ev).toMatchObject({
      source: "bercail",
      kind: "land",
      land: { status: "ready", head: sha, branch: "feature" },
      space: { checkout_path: repo },
    });
    expect(ev.text).toBe(
      `feature at ${short(sha)} in repo is ready to land: CI passed. Land that commit the way the repo policy says (straight to main: git push origin ${sha}:main).`,
    );
  },
  SLOW,
);

posixOnly(
  "in an Entire repo land commits and starts no CI wait: the trail's gates decide",
  () => {
    sh("git remote add origin entire://aws-us-east-2.entire.io/et/acme/widgets");
    sh('described "file: add a line"');
    const ran = land(repo);
    const sha = head();
    expect(ran).toEqual({
      stdout: `committed ${short(sha)} on feature: file: add a line\nno CI wait: in an Entire repo the trail's gates decide (entire trail show <n>, from the repo's main checkout)\nnext: git -C ${repo} push origin feature, then link it to its trail\n`,
      stderr: "",
      status: 0,
    });
    expect(sh("git log -1 --format=%s")).toBe("file: add a line");
    expect(logText(), "a wait was started or gh asked").toBe("");
    expect(events()).toEqual([]);
  },
  SLOW,
);

posixOnly(
  "an interrupted backend probe commits nothing and starts no wait, with 130",
  () => {
    sh("git remote add origin https://origin.cursor.com/git/acme/widgets");
    writeFileSync(join(dir, "bin/origin"), "#!/bin/sh\nexit 130\n", { mode: 0o755 });
    sh("described");
    const before = head();
    expect(land(repo)).toEqual({ stdout: "", stderr: "", status: 130 });
    expect(head()).toBe(before);
    expect(logText()).toBe("");
  },
  SLOW,
);

posixOnly(
  "a CI branch name past ASCII letters, digits and ._/- gets the push in bash's own quoting, said so, in a UTF-8 locale",
  () => {
    vi.stubEnv("LC_ALL", "C.UTF-8");
    sh("described");
    for (const [name, quoted, again] of [
      ["it's-ci", String.raw`it\'s-ci`, ""],
      ["it’s-ci", "it’s-ci", "HEAD is already the described tree; no new commit\n"],
      ["café-ci", "café-ci", "HEAD is already the described tree; no new commit\n"],
    ]) {
      sh(`runs ${JSON.stringify(`CI:completed:success::${name}`)}`);
      clearLog();
      const ran = land(repo, "--ci-branch", name ?? "");
      const sha = head();
      expect(ran, name).toEqual({
        stdout: `${again}${startedText(sha, "file: add a line", `git -C ${repo} push origin ${sha}^{commit}:refs/heads/${quoted}, so its CI runs on that exact commit (quoted for bash)`)}`,
        stderr: "",
        status: 0,
      });
      expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", "feature", "--ci-branch", name ?? ""));
    }
  },
  SLOW,
);

posixOnly(
  "a commit pushed for CI under another branch name lands with --ci-branch, and the desk's branch keeps its name",
  () => {
    sh("described");
    sh("runs CI:completed:success::feature-restacked");
    const ran = land(repo, "--ci-branch", "feature-restacked");
    const sha = head();
    expect(ran).toEqual({
      stdout: startedText(
        sha,
        "file: add a line",
        `git -C ${repo} push origin '${sha}^{commit}:refs/heads/feature-restacked', so its CI runs on that exact commit`,
      ),
      stderr: "",
      status: 0,
    });
    expect(sh("git symbolic-ref --short HEAD")).toBe("feature");
    expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", "feature", "--ci-branch", "feature-restacked"));
    expect(logText()).toContain(`gh run list --commit ${sha} --branch feature-restacked --event push`);
    const ev = event();
    expect(ev.land).toMatchObject({ status: "ready", head: sha, branch: "feature" });
    expect(ev.land.delete, "a named CI branch is the person's to keep").toBeUndefined();
  },
  SLOW,
);

posixOnly(
  "--ci-branch on the trunk, not a branch name as written, or in an Entire repo is refused before any commit or wait",
  () => {
    sh("described");
    const before = head();
    refusedWith(
      land(repo, "--ci-branch", "main"),
      before,
      "bercail land: --ci-branch main is the trunk: pushing the commit there lands it before its CI; nothing was committed\n",
    );
    sh("git checkout -q main && git checkout -q feature");
    for (const name of ["-x", "@{-1}", ""]) {
      refusedWith(
        land(repo, "--ci-branch", name),
        before,
        "bercail land: --ci-branch takes the name of the branch of origin the commit is pushed to for CI\n",
      );
    }
    sh("git remote add origin entire://aws-us-east-2.entire.io/et/acme/widgets");
    refusedWith(
      land(repo, "--ci-branch", "elsewhere"),
      before,
      "bercail land: --ci-branch is for a CI wait, and an Entire repo's trail gates decide; nothing was committed\n",
    );
  },
  SLOW,
);

posixOnly(
  "in bercail's own direct repo, --ci-branch outside bercail-land/ is refused before any commit or wait",
  () => {
    sh("gated; described");
    refusedWith(
      land(repo, "--ci-branch", "feature-restacked"),
      head(),
      "bercail land: --ci-branch feature-restacked is not under bercail-land/, where the full CI runs; nothing was committed\n",
    );
  },
  SLOW,
);

posixOnly(
  "in bercail's own direct repo, --ci-branch under bercail-land/ waits for ci.yml on the exact commit there",
  () => {
    sh("gated; described");
    const ref = "bercail-land/feature";
    sh(`runs CI:completed:success:ci.yml:${ref}`);
    const ran = land(repo, "--ci-branch", ref);
    const sha = head();
    expect(ran).toEqual({
      stdout: startedText(
        sha,
        "file: add a line",
        `git -C ${repo} push origin '${sha}^{commit}:refs/heads/${ref}', so the full CI runs on that exact commit`,
      ),
      stderr: "",
      status: 0,
    });
    expect(logText().split("\n")[0]).toBe(hcLine(sha, "--full", "feature", "--ci-branch", ref));
    expect(logText()).toContain(
      `gh run list --repo github.com/simoncrypta/bercail --workflow ci.yml --commit ${sha} --branch ${ref} --event push`,
    );
    expect(event().land).toMatchObject({ status: "ready", branch: "feature" });
  },
  SLOW,
);

posixOnly(
  "a desk running land is refused, and nothing is committed or waited on",
  () => {
    sh("described");
    const before = head();
    for (const role of ["", "autopilot", "judge", "shep-bg"]) {
      vi.stubEnv("BERCAIL_ROLE", role);
      refusedWith(
        land(repo),
        before,
        "bercail land: landing is Shep's (BERCAIL_ROLE=shep): a desk stages its change and finishes with /validate, and Shep lands it\n",
      );
    }
  },
  SLOW,
);

posixOnly(
  "each option error, in cmd_land's order, refuses before anything is read or committed",
  () => {
    sh("described");
    const before = head();
    // The compiled land names --new-branch, which bash's cmd_land never had.
    const usage = `usage: bercail land <worktree> [--reviewed-by NAME] [--ci-branch NAME]${VIA_BASH ? "" : " [--new-branch NAME]"} | bercail land ask <worktree>`;
    for (const [words, said] of [
      [[repo, "--reviewed-by"], "--reviewed-by takes the reviewer's name"],
      [[repo, "--reviewed-by", "a\nb"], "--reviewed-by takes the reviewer's name"],
      [[repo, "--full", "-x"], "--full takes the branch land committed on"],
      [[repo, "--branch", "../x"], "--branch takes the branch land committed on"],
      [[repo, "--wait", "abc"], "--wait takes the full commit id"],
      [[repo, "--frob"], `unknown option: --frob; ${usage}`],
      [["-"], `unknown option: -; ${usage}`],
      [[repo, repo], usage],
      [[], usage],
      [["--ci-branch", "x"], usage],
      [[repo, "--full", "feature"], "--full and --branch go with --wait SHA"],
      [[repo, "--branch", "feature"], "--full and --branch go with --wait SHA"],
      [
        [repo, "--wait", before, "--full", "feature", "--branch", "feature"],
        "--full names the branch already; drop --branch",
      ],
      // The first bad option is the one named, whatever follows.
      [[repo, "--frob", "--reviewed-by"], `unknown option: --frob; ${usage}`],
      // --new-branch is the compiled land's alone: bash's cmd_land has no such option.
      ...(VIA_BASH
        ? []
        : ([
            [[repo, "--new-branch", "../x"], "--new-branch takes a valid branch name; nothing was committed"],
            [[repo, "--wait", before, "--new-branch", "feat"], "--new-branch goes with land <worktree>, not --wait"],
          ] as const)),
    ] as const) {
      // Each is a usage error, exit 2 (docs/cli.md#exit-codes), but a branch name git
      // refuses: that check runs git, which can fail for its own reasons.
      const git =
        said.startsWith("--full takes") || said.startsWith("--branch takes") || said.startsWith("--new-branch takes");
      refusedWith(land(...words), before, `bercail land: ${said}\n`, git ? 1 : 2);
    }
  },
  SLOW,
);

posixOnly(
  "a stale description is refused before any commit",
  () => {
    sh("described; printf 'more\\n' >>file.txt; git add file.txt");
    const ran = land(repo);
    expect(ran.stderr).toMatch(
      /^fail: .*stale.*\nbercail describe: not printing a description that fails the check\n$/s,
    );
    refusedWith(ran, head(), ran.stderr);
  },
  SLOW,
);

posixOnly(
  "a described change on the trunk itself, or on no branch, is refused: it has no branch CI to wait for",
  () => {
    sh("git checkout -q main; described");
    const before = head();
    refusedWith(
      land(repo),
      before,
      `bercail land: ${repo} is on main itself: land a desk's branch, so its CI runs before main\n`,
    );
    sh("git checkout -q --detach");
    refusedWith(
      land(repo),
      before,
      `bercail land: ${repo} is on no branch: land a desk's branch, so its CI runs before the trunk\n`,
    );
    refusedWith(
      land(join(dir, "nowhere")),
      before,
      `bercail describe: ${join(dir, "nowhere")} is not a git checkout\n`,
    );
  },
  SLOW,
);

// The check's warning, and land's refusal, of a trunk REF one commit past the change.
const MOVED = (ref: string) =>
  `the base moved: ${ref} has 1 commit(s) this change is not on; bring the branch onto it (rebase, restack or merge), then rerun /validate`;

posixOnly(
  "where the policy integrates direct, a trunk that moved past the change is refused before any commit, with /validate on the new base for the desk",
  () => {
    sh("direct");
    const base = head();
    for (const [ref, name] of [
      ["refs/heads/main", "main"],
      ["refs/remotes/origin/main", "origin/main"],
    ] as const) {
      sh(
        `described; git update-ref ${ref} "$(git commit-tree -p ${base} -m later "$(git rev-parse '${base}^{tree}')")"`,
      );
      refusedWith(
        land(repo),
        base,
        `warn: ${MOVED(name)}\nbercail land: refusing to commit: ${MOVED(name)}; send that to the desk; no commit was made\n`,
      );
      expect(sh("git diff --cached --name-only"), "the staged change is kept").toBe("file.txt");
      sh(`git update-ref ${ref} ${base}; git reset -q --hard`);
    }
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a trunk that moves while land reads it is refused, not only warned of",
  () => {
    sh("direct; described");
    const before = head();
    // git: after the first count of the trunk's commits HEAD is not on, the trunk moves.
    writeFileSync(
      join(dir, "bin/git"),
      `#!/usr/bin/env bash
/usr/bin/git "$@"
rc=$?
if [[ "$*" == *"rev-list --count HEAD..refs/heads/main" && ! -e "${dir}/moved" ]]; then
  : >"${dir}/moved"
  /usr/bin/git update-ref refs/heads/main "$(/usr/bin/git commit-tree -p main -m later "$(/usr/bin/git rev-parse 'main^{tree}')")"
fi
exit "$rc"
`,
      { mode: 0o755 },
    );
    const ran = land(repo);
    expect(existsSync(join(dir, "moved")), "the trunk never moved").toBe(true);
    refusedWith(
      ran,
      before,
      `bercail land: refusing to commit: ${MOVED("main")}; send that to the desk; no commit was made\n`,
    );
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a rerun after the commit is refused once the trunk moved past it, and starts no wait",
  () => {
    sh("direct; described");
    green();
    expect(land(repo).status, "first land").toBe(0);
    const before = head();
    clearLog();
    clearInbox();
    sh(`git update-ref refs/heads/main "$(git commit-tree -p main -m later "$(git rev-parse 'main^{tree}')")"`);
    refusedWith(
      land(repo),
      before,
      `warn: ${MOVED("main")}\nbercail land: refusing to commit: ${MOVED("main")}; send that to the desk; no commit was made\n`,
    );
  },
  SLOW,
);

// Land is refused before any commit or wait, with the reason WHY after the issue.
const refusedStacked = (why: string) => {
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
// The parent's head as cut, which stacked() commits on parent.
const cut = () => sh("git rev-parse parent");

posixOnly(
  "a handoff line that is no object hides no record after it: the stacked desk is still refused",
  () => {
    sh(`stacked
{ printf '5\\n["a"]\\n"text"\\nnull\\n'; cat "$XDG_STATE_HOME/bercail/handoffs.jsonl"; } >"$TMPDIR/h"
mv "$TMPDIR/h" "$XDG_STATE_HOME/bercail/handoffs.jsonl"`);
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
  },
  SLOW,
);

posixOnly(
  "a stack check whose bd a signal kills says so, with its status, and commits nothing",
  () => {
    sh("stacked");
    writeFileSync(join(dir, "bin/bd"), `#!/usr/bin/env bash\nprintf 'bd %s\\n' "$*" >>"$LOG"\nkill -TERM "$$"\n`, {
      mode: 0o755,
    });
    const before = head();
    const ran = land(repo);
    expect(ran.status).not.toBe(0);
    expect(ran.stderr).toContain(`bd show bercail-c1 in ${repo} failed: status 143`);
    expect(ran.stderr).not.toContain("command not found");
    expect(head()).toBe(before);
    expect(started()).toEqual([]);
  },
  SLOW,
);

posixOnly(
  "a bd answer is taken at its word while a helper bd started holds its stdout: the stack is still refused by name",
  () => {
    sh("stacked");
    writeFileSync(
      join(dir, "bin/bd"),
      (STAND_INS.bd ?? "").replace(
        'printf \'bd %s\\n\' "$*" >>"$LOG"\n',
        'printf \'bd %s\\n\' "$*" >>"$LOG"\nsleep 15 2>/dev/null &\n',
      ),
      { mode: 0o755 },
    );
    expect(readFileSync(join(dir, "bin/bd"), "utf8")).toContain("sleep 15");
    const t0 = Date.now();
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
    expect(Date.now() - t0, "no wait for the helper").toBeLessThan(8000);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a desk stacked on a parent that has not landed is refused by name: as cut, past a moved trunk, restacked early, at the parent's own commit, or with the parent closed unlanded",
  () => {
    sh("stacked");
    const CUT = cut();
    const ran = refusedStacked(
      `is stacked on bercail-p1, which cannot be shown landed: its head as cut, ${short(CUT)}, does not merge into main without changing it, and bercail-p1 is not closed as landed there. Land bercail-p1 first; then the desk moves HEAD to main's tip with only its own change staged, and runs /validate again; no commit was made`,
    );
    expect(ran.stderr).toBe(
      `bercail land: refusing to commit: bercail-c1 is stacked on bercail-p1, which cannot be shown landed: its head as cut, ${short(CUT)}, does not merge into main without changing it, and bercail-p1 is not closed as landed there. Land bercail-p1 first; then the desk moves HEAD to main's tip with only its own change staged, and runs /validate again; no commit was made\n`,
    );
    expect(logText(), "bd was asked for the job, then its parent").toBe(
      "bd show bercail-c1 --json\nbd show bercail-p1 --json\n",
    );
    // The trunk moved on its own: the stack is still what is named.
    const base = sh("git rev-parse main");
    sh(`git update-ref refs/heads/main "$(git commit-tree -p main -m later "$(git rev-parse 'main^{tree}')")"`);
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
    sh(`git update-ref refs/heads/main ${base}`);
    // Restacked early: the parent's work is in the staged change. A close that is not a land on the trunk proves nothing.
    sh("restack");
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
    sh('parent closed "dropped"');
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
    sh(`parent closed "Landed on main as ${CUT.slice(0, 7)}"`);
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
    // A parent issue bd does not know.
    rmSync(join(dir, "bd/bercail-p1.json"));
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
    // Nothing of its own: the parent's commit itself, described as HEAD's tree.
    sh(`parent in_progress; git reset -q --hard ${CUT}; retree`);
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a desk whose job bd cannot read is refused, with bd's error",
  () => {
    sh("stacked");
    writeFileSync(join(dir, "bd/bercail-c1.json"), "not json\n");
    const ran = land(repo);
    refusedWith(ran, head(), ran.stderr);
    expect(ran.stderr).toBe(
      `bd show bercail-c1 in ${repo} failed: bd answered with no JSON\nbercail land: refusing to commit: bd could not read bercail-c1 to check what it is stacked on (its error is above); rerun once bd answers; no commit was made\n`,
    );
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a desk handoff-spawn cut from another local branch, with no dispatch record of a stack, is refused until the cut it recorded is on the trunk",
  () => {
    sh("stacked");
    const CUT = cut();
    const plain = () =>
      writeFileSync(join(dir, "bd/bercail-c1.json"), '[{"id": "bercail-c1", "status": "in_progress"}]');
    // bd has bercail-c1 without dispatch's task record, then has no bercail-c1.
    plain();
    sh(`handoff --arg c ${CUT} '. + {cut: $c, parent: "parent"}'`);
    refusedStacked(`is stacked on parent, which cannot be shown landed: its head as cut, ${short(CUT)}`);
    rmSync(join(dir, "bd/bercail-c1.json"));
    refusedStacked("is stacked on parent");
    plain();
    // A line that names no local parent (a commit, tag or remote base), or dispatch's record without a stack, is no stack.
    green();
    for (const update of ["del(.parent)", '. + {parent: "main"}', 'del(.cut, .parent) | .base = "main"']) {
      sh(`handoff '${update}'`);
      expect(land(repo).status, update).toBe(0);
      sh(`git reset -q --soft HEAD^; handoff --arg c ${CUT} '. + {base: "parent", cut: $c, parent: "parent"}'`);
    }
    writeFileSync(
      join(dir, "bd/bercail-c1.json"),
      '[{"id": "bercail-c1", "status": "in_progress", "metadata": {"bercail_task": {"v": 2}}}]',
    );
    expect(land(repo).status, "Not stacked record").toBe(0);
    sh("git reset -q --soft HEAD^");
    plain();
    // The parent lands: the recorded cut is on the trunk.
    sh(`git branch -f main ${CUT}`);
    expect(land(repo).status, "after the parent landed").toBe(0);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a desk on a handoff line from before the cut was recorded is checked at its branch's creation entry from before that line, whatever its bare base names today",
  () => {
    sh("stacked");
    const CUT = cut();
    writeFileSync(join(dir, "bd/bercail-c1.json"), '[{"id": "bercail-c1", "status": "in_progress"}]');
    refusedStacked(
      `was cut from parent at ${short(CUT)}, which does not merge into main without changing it, and its handoff line is too old to say whether parent was a branch, so it is refused as a parent that cannot be shown landed: land parent first if it is a branch with work to land; if not, the change needs a desk on a branch cut from main; no commit was made`,
    );
    // The parent branch gone and a tag of its name on the trunk: still checked, by its cut.
    sh("git branch -qD parent && git tag parent main");
    refusedStacked(`was cut from parent at ${short(CUT)}`);
    sh(`handoff '.base = "refs/heads/parent"'`);
    refusedStacked(
      `was cut from parent at ${short(CUT)}, which does not merge into main without changing it (an old handoff line)`,
    );
    // A literal tag or remote ref, or a commit, is no parent.
    green();
    for (const base of ["refs/tags/parent", "refs/remotes/origin/parent", CUT]) {
      sh(`handoff --arg b ${base} '.base = $b'`);
      expect(land(repo).status, base).toBe(0);
      sh("git reset -q --soft HEAD^");
    }
    sh(`handoff '.base = "parent"'`);
    // The parent's work lands on the trunk: only the child's change is committed.
    sh(`git branch -f main ${CUT}`);
    expect(land(repo).status, "the cut on the trunk").toBe(0);
    expect(sh("git diff --name-only main HEAD")).toBe("file.txt");
    sh(`git reset -q --soft HEAD^; git branch -f main "$(git rev-parse ${CUT}^)"`);
    // Restacked early, then the branch made again on the trunk, the parent's work still staged, in the second of
    // its handoff line or later: its creation entry is not the cut. Nor is any, on a line with no time.
    sh(
      'git reset -q --soft main; git checkout -q --detach && git branch -qD feature && GIT_COMMITTER_DATE=2026-01-01T00:00:01Z git checkout -qb feature; "$ROOT/bin/bercail" describe stamp >/dev/null',
    );
    clearLog();
    for (const update of [".", '.at = "2000-01-01T00:00:00Z"', "del(.at)"]) {
      sh(`handoff '${update}'`);
      refusedStacked(
        "was cut from parent, as its handoff records, and neither a task record, the handoff line nor a creation entry of feature from before that line says at what commit, so parent cannot be shown landed; no commit was made",
      );
    }
    // Created long ago and restacked early: the creation entry expires, and the reset left is no cut.
    sh(`handoff '.at = "2026-01-01T00:00:01Z"'`);
    sh(
      `git checkout -q --detach && git branch -qD feature; GIT_COMMITTER_DATE="2000-01-01T00:00:00Z" git checkout -qb feature ${CUT}; git reset -q --soft main; git reflog expire --expire=2001-01-01 --expire-unreachable=2001-01-01 refs/heads/feature`,
    );
    expect(sh("git reflog show --format=%gs refs/heads/feature")).toBe("reset: moving to main");
    sh('"$ROOT/bin/bercail" describe stamp >/dev/null');
    clearLog();
    refusedStacked("was cut from parent, as its handoff records, and neither a task record");
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a stacked desk lands, restacked, once its parent closed as landed on a commit the trunk has, changed after the cut",
  () => {
    sh("stacked");
    // The parent landed changed (a review fix), as a commit of its own.
    const landed = sh(
      `printf 'parent, reviewed\\n' >"$TMPDIR/blob"; git commit-tree -p main -m "parent: its own commit" "$(git ls-tree main | { cat; printf '100644 blob %s\\tparent.txt\\n' "$(git hash-object -w "$TMPDIR/blob")"; } | git mktree)"`,
    );
    sh(
      `git update-ref refs/heads/main ${landed}; parent closed "Landed on main as ${landed.slice(0, 7)} (Simon's LGTM)"; git reset -q --soft main; git reset -q -- parent.txt; retree`,
    );
    green();
    const ran = land(repo);
    expect(ran.status, ran.stderr).toBe(0);
    expect(sh("git rev-parse HEAD^")).toBe(landed);
    expect(sh("git diff --name-only HEAD^ HEAD")).toBe("file.txt");
    const again = land(repo);
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toMatch(/^HEAD is already the described tree; no new commit\n/);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a parent whose work the trunk does not hold exactly is not shown landed: a near patch, or a merge with its own resolution",
  () => {
    sh("stacked");
    const base = sh("git rev-parse main");
    // Patch ids ignore whitespace, even in a string.
    sh(
      `pinned "$(git commit-tree -p ${base} -m parent "$(git ls-tree ${base} | { cat; printf '100644 blob %s\\tp.py\\n' "$(printf 'print("hello world")\\n' | git hash-object -w --stdin)"; } | git mktree)")"`,
    );
    sh(`on_trunk p.py 'print("helloworld")\n'; own_change`);
    refusedStacked("is stacked on bercail-p1");
    // The trunk merged both sides of the parent's merge, not its resolution.
    sh(`git update-ref refs/heads/main ${base}`);
    const a = sh(`on_trunk a.txt 'a\n' ${base}; git rev-parse main`);
    const b = sh(`on_trunk b.txt 'b\n' ${base}; git rev-parse main`);
    sh(
      `git update-ref refs/heads/main "$(git commit-tree -p ${a} -p ${b} -m merge "$(git ls-tree ${a} | { cat; git ls-tree ${b} | grep '	b.txt$'; } | git mktree)")"`,
    );
    sh(
      `pinned "$(git commit-tree -p ${a} -p ${b} -m "parent: resolved" "$(git ls-tree main | { cat; printf '100644 blob %s\\tresolution.txt\\n' "$(printf 'r\\n' | git hash-object -w --stdin)"; } | git mktree)")"; own_change`,
    );
    refusedStacked("is stacked on bercail-p1");
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a stacked desk lands once its parent's work merges into a moved trunk without changing it, as a cherry-pick puts it there",
  () => {
    sh("stacked");
    sh(String.raw`printf '1\n2\n3\n4\n5\n6\n' >lines.txt && git add lines.txt
base="$(git rev-parse main)"
git update-ref refs/heads/main "$(git commit-tree -p "$base" -m lines "$(git ls-tree "$base" | { cat; printf '100644 blob %s\tlines.txt\n' "$(git hash-object -w lines.txt)"; } | git mktree)")"
printf '1\n2\n3\n4\n5\nsix\n' >lines.txt && git add lines.txt
pinned "$(git commit-tree -p main -m "parent: line 6" "$(git ls-tree main | grep -v '	lines.txt$' | { cat; printf '100644 blob %s\tlines.txt\n' "$(git hash-object -w lines.txt)"; } | git mktree)")"
on_trunk lines.txt "$(printf '1\n2\n3\nfour\n5\n6\n')"$'\n'
on_trunk lines.txt "$(printf '1\n2\n3\nfour\n5\nsix\n')"$'\n'
git reset -q --soft main
git checkout -q main -- lines.txt
retree`);
    green();
    const ran = land(repo);
    expect(ran.status, ran.stderr).toBe(0);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a stacked desk lands while its parent's issue is open once the parent's head as cut is on the trunk, as it is or as the same patch",
  () => {
    sh("stacked");
    const CUT = cut();
    green();
    const base = sh("git rev-parse main");
    sh(`git branch -f main ${CUT}`);
    expect(land(repo).status, "land on the parent's head").toBe(0);
    expect(sh("git rev-parse HEAD^")).toBe(CUT);
    // The same patch in another commit, and the desk restacked on it.
    sh(
      `git reset -q --soft ${CUT}; git update-ref refs/heads/main "$(git commit-tree -p ${base} -m "parent: its own commit" "$(git rev-parse "${CUT}^{tree}")")"; restack`,
    );
    expect(land(repo).status, "land on the parent's patch").toBe(0);
    expect(sh("git rev-parse HEAD^")).toBe(sh("git rev-parse main"));
    expect(sh("git diff --name-only HEAD^ HEAD")).toBe("file.txt");
  },
  SLOW,
);

posixOnly(
  "a PR branch whose trunk moved is committed with a warning and waited on: the PR's merge checks it",
  () => {
    const base = head();
    // No policy (the default), then integrate = "pr".
    for (const policy of ["", 'integrate = "pr"']) {
      sh(`mkdir -p .bercail; printf '%s\\n' '${policy}' >.bercail/policy.toml; described`);
      green();
      sh(`git update-ref refs/heads/main "$(git commit-tree -p ${base} -m later "$(git rev-parse '${base}^{tree}')")"`);
      const ran = land(repo);
      const sha = head();
      expect(ran, policy).toEqual({
        stdout: startedText(sha, "file: add a line", `git -C ${repo} push origin feature, so its CI runs`),
        stderr: `warn: ${MOVED("main")}\n`,
        status: 0,
      });
      expect(sh("git rev-parse HEAD^")).toBe(base);
      expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", "feature"));
      sh(`git reset -q --hard ${base}; git update-ref refs/heads/main ${base}`);
      clearLog();
      clearInbox();
    }
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a staged merge of the trunk's tip lands as one commit on that tip, with the merge's exact tree, and a rerun makes no second commit",
  () => {
    sh("direct; merged; described");
    const tree = sh("git write-tree");
    green();
    const ran = land(repo);
    const sha = head();
    expect(ran).toEqual({
      stdout: `the desk's merge of main lands as one commit on its tip, not a merge commit\n${startedText(sha, "file: add a line", `git -C ${repo} push origin '${sha}^{commit}:refs/heads/bercail-land/feature/${sha}', so its CI runs on that exact commit`)}`,
      stderr: "",
      status: 0,
    });
    expect(sh("git log -1 --format=%P")).toBe(sh("git rev-parse main"));
    expect(sh("git rev-parse 'HEAD^{tree}'")).toBe(tree);
    expect(sh("git rev-list --merges main..HEAD")).toBe("");
    expect(existsSync(join(repo, ".git/MERGE_HEAD")), "the merge is still under way").toBe(false);
    expect(logText().split("\n")[0]).toBe(
      hcLine(sha, "--branch", "feature", "--ci-branch", `bercail-land/feature/${sha}`),
    );
    clearInbox();
    const again = land(repo);
    expect(again.stdout).toBe(
      `HEAD is already the described tree; no new commit\n${startedText(sha, "file: add a line", `git -C ${repo} push origin '${sha}^{commit}:refs/heads/bercail-land/feature/${sha}', so its CI runs on that exact commit`)}`,
    );
    expect(head(), "the rerun made a commit").toBe(sha);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a merge of the trunk's tip that land committed before is flattened onto that tip on a rerun",
  () => {
    sh("direct; merged; described");
    const tree = sh("git write-tree");
    sh("git commit -q -F - <<<'file: add a line'");
    expect(sh("git rev-list --merges main..HEAD")).not.toBe("");
    green();
    const ran = land(repo);
    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.stdout).toMatch(
      /^the desk's merge of main lands as one commit on its tip, not a merge commit\ncommitted /,
    );
    expect(sh("git log -1 --format=%P")).toBe(sh("git rev-parse main"));
    expect(sh("git rev-parse 'HEAD^{tree}'")).toBe(tree);
    expect(event().land.head, "the wait is not on the flat commit").toBe(head());
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a committed merge with more staged on top and described from that merge is refused: the flat commit would carry what was not described",
  () => {
    sh("direct; merged; described; git commit -q -F - <<<'file: add a line'");
    const before = head();
    sh('described "file: one more line"');
    expect(sh("sed -n 's/^base: //p' .bercail/description.md")).toBe(before);
    const tip = sh("git rev-parse main");
    refusedWith(
      land(repo),
      before,
      `bercail land: the description in ${repo} was measured from ${short(before)}, not main's tip (${short(tip)}), where its merge lands as one commit: the desk puts its change on main's tip as one staged change (git reset --soft ${short(tip)}) and runs /validate again; nothing was committed\n`,
    );
    expect(sh("git diff --cached --name-only")).toBe("file.txt");
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a committed merge of another branch is refused before any commit, never flattened",
  () => {
    sh(
      "direct; git branch -f main HEAD; git checkout -qb side; printf 'side\\n' >side.txt && git add side.txt && git commit -qm side; git checkout -q feature; git merge -q --no-ff -m 'merge side' side; described",
    );
    refusedWith(
      land(repo),
      head(),
      `bercail land: ${repo}'s branch holds a merge commit other than HEAD's merge of main's tip (${short(sh("git rev-parse main"))}), and main takes no merge commit: the desk brings its change onto main's tip as one staged change and runs /validate again; nothing was committed\n`,
    );
    expect(sh("git diff --cached --name-only")).toBe("file.txt");
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a commit a hook changed is undone, with or without a merge, and starts no wait",
  () => {
    sh("direct");
    // pre-commit: a formatter that rewrites the staged file.
    writeFileSync(join(repo, ".git/hooks/pre-commit"), "#!/bin/sh\nprintf formatted >file.txt && git add file.txt\n", {
      mode: 0o755,
    });
    let before = head();
    sh("described");
    const tree = sh("git write-tree");
    let ran = land(repo);
    expect(ran.stderr).toMatch(
      new RegExp(
        `^bercail land: the commit [0-9a-f]{12} was not the described tree ${short(tree)} on ${short(before)} \\(a hook changed it\\), so land undid it: what the hook made is staged in ${repo} for the desk to review, and it runs /validate again; no CI wait was started\\n$`,
      ),
    );
    refusedWith(ran, before, ran.stderr);
    expect(sh("git show :file.txt")).toBe("formatted");
    sh("git reset -q --hard; merged");
    before = head();
    sh("described");
    ran = land(repo);
    expect(ran.stderr).toMatch(/a hook changed it.*no CI wait was started\n$/s);
    refusedWith(ran, before, ran.stderr);
    expect(readFileSync(join(repo, ".git/MERGE_HEAD"), "utf8")).toBe(`${sh("git rev-parse main")}\n`);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a merge of anything but the trunk's tip is refused before any commit, and the merge is left as it was",
  () => {
    sh(
      "direct; git branch -f main HEAD; git checkout -qb side; printf 'side\\n' >side.txt && git add side.txt && git commit -qm side; git checkout -q feature",
    );
    const before = head();
    sh("git merge -q --no-commit --no-ff side; described");
    refusedWith(
      land(repo),
      before,
      `bercail land: ${repo} is merging something other than main's tip (${short(sh("git rev-parse main"))}), and main takes no merge commit: the desk merges only main's tip, or ends the merge, and runs /validate again; nothing was committed\n`,
    );
    expect(readFileSync(join(repo, ".git/MERGE_HEAD"), "utf8")).toBe(`${sh("git rev-parse side")}\n`);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a merge that holds an autostash is refused, and left as it was",
  () => {
    sh("direct; merged; described");
    const before = head();
    writeFileSync(join(repo, ".git/MERGE_AUTOSTASH"), `${before}\n`);
    refusedWith(
      land(repo),
      before,
      `bercail land: ${repo}'s merge holds an autostash, which ending the merge would move to the stash list: the desk commits or drops what it stashed, and runs /validate again; nothing was committed\n`,
    );
    expect(existsSync(join(repo, ".git/MERGE_HEAD"))).toBe(true);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a commit that fails after the flattening puts the desk's merge back as it was",
  () => {
    sh("direct; merged; described");
    const before = head();
    const tree = sh("git write-tree");
    const desc = readFileSync(join(repo, ".bercail/description.md"), "utf8");
    // As rerere leaves a resolved conflict; ending the merge removes it.
    writeFileSync(join(repo, ".git/MERGE_RR"), "rr\n");
    writeFileSync(join(repo, ".git/hooks/pre-commit"), "#!/bin/sh\necho refused >&2\nexit 1\n", { mode: 0o755 });
    refusedWith(
      land(repo),
      before,
      `refused\nbercail land: git commit failed in ${repo}; its error is above, and nothing was committed\n`,
    );
    expect(readFileSync(join(repo, ".git/MERGE_HEAD"), "utf8")).toBe(`${sh("git rev-parse main")}\n`);
    expect(sh("git write-tree")).toBe(tree);
    expect(readFileSync(join(repo, ".bercail/description.md"), "utf8")).toBe(desc);
    expect(readFileSync(join(repo, ".git/MERGE_RR"), "utf8")).toBe("rr\n");
    expect(readdirSync(join(dir, "tmp")), "the kept merge state is removed").toEqual([]);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a merge that cannot be put back after a failed commit stops land there, its saved state kept and named",
  () => {
    sh("direct; merged; described");
    const before = head();
    // The hook fails the commit and leaves the description unwritable, so it cannot be put back.
    writeFileSync(join(repo, ".git/hooks/pre-commit"), "#!/bin/sh\nchmod 444 .bercail/description.md\nexit 1\n", {
      mode: 0o755,
    });
    const ran = land(repo);
    expect(ran.stdout).toBe("");
    expect(ran.status).toBe(1);
    const kept = new RegExp(
      String.raw`^bercail land: could not put all of ${repo}'s merge back; its saved state is in (${join(dir, "tmp")}/\S+)\n$`,
    ).exec(ran.stderr.replace(/^cp: .*\n/m, ""));
    expect(kept, ran.stderr).not.toBeNull();
    expect(readFileSync(join(kept?.[1] ?? "", "HEAD"), "utf8"), "the saved state").toBe(`${before}\n`);
    expect(head()).toBe(before);
    expect(started()).toEqual([]);
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a staged merge whose tree is the trunk's own tip is refused: nothing to land",
  () => {
    sh(String.raw`direct; git branch -f main HEAD
printf 'same\n' >>file.txt && git commit -qam same
git checkout -q main
printf 'same\n' >>file.txt && git commit -qam 'same on the trunk'
git checkout -q feature
git merge -q --no-commit --no-ff main
jq -n --arg t "$(git write-tree)" '{tree: $t, checks: [{kind: "test", command: "bash tests/run.sh", exit_code: 0, evidence: "all passed"}]}' >.bercail/validate.json
printf -- '---\ntitle: merge the trunk\n---\nBrings the branch onto the trunk.\n\nValidation: bash tests/run.sh passed.\n' >.bercail/description.md
"$ROOT/bin/bercail" describe stamp >/dev/null`);
    refusedWith(
      land(repo),
      head(),
      `bercail land: the merged tree in ${repo} is main's own tip: main already has this change, so there is nothing to land; nothing was committed\n`,
    );
    expect(existsSync(join(repo, ".git/MERGE_HEAD")), "the merge is gone").toBe(true);
  },
  SLOW,
);

posixOnly(
  "on a PR branch, a staged merge of the trunk whose tree is HEAD's is still committed as the merge, never taken as already landed",
  () => {
    sh(String.raw`git branch -f main HEAD
printf 'same\n' >>file.txt && git commit -qam same
git checkout -q main
printf 'same\n' >>file.txt && git commit -qam 'same on the trunk'
git checkout -q feature
git merge -q --no-commit --no-ff main
mkdir -p .bercail
jq -n --arg t "$(git write-tree)" '{tree: $t, checks: [{kind: "test", command: "bash tests/run.sh", exit_code: 0, evidence: "all passed"}]}' >.bercail/validate.json
printf -- '---\ntitle: merge the trunk\n---\nBrings the branch onto the trunk.\n\nValidation: bash tests/run.sh passed.\n' >.bercail/description.md
"$ROOT/bin/bercail" describe stamp >/dev/null`);
    const base = head();
    green();
    const ran = land(repo);
    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.stdout).toMatch(/^committed /);
    expect(sh("git rev-parse HEAD^1 HEAD^2")).toBe(`${base}\n${sh("git rev-parse main")}`);
  },
  SLOW,
);

posixOnly(
  "a rerun after the commit waits on HEAD without a second commit",
  () => {
    sh("described");
    green();
    expect(land(repo).status, "first land").toBe(0);
    const sha = head();
    clearInbox();
    clearLog();
    const ran = land(repo);
    expect(ran).toEqual({
      stdout: `HEAD is already the described tree; no new commit\n${startedText(sha, "file: add a line", `git -C ${repo} push origin feature, so its CI runs`)}`,
      stderr: "",
      status: 0,
    });
    expect(head()).toBe(sha);
    expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", "feature"));
    expect(event().land.status).toBe("ready");
  },
  SLOW,
);

posixOnly(
  "nothing staged and HEAD not the described tree is refused, and starts no wait",
  () => {
    sh("described; git commit -qm 'by hand'; printf 'more\\n' >>file.txt; git commit -qam more");
    // The check fails first: the description's tree is not what is staged.
    const ran = land(repo);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("bercail describe: not printing a description that fails the check");
    expect(logText()).toBe("");
  },
  SLOW,
);

posixOnly(
  "in bercail's own direct repo, land prints a push of the exact commit to its own land ref and waits for ci.yml there",
  () => {
    sh("gated; described; runs CI:completed:success:ci.yml");
    const ran = land(repo);
    const sha = head();
    const ref = `bercail-land/feature/${sha}`;
    expect(ran).toEqual({
      stdout: startedText(
        sha,
        "file: add a line",
        `git -C ${repo} push origin '${sha}^{commit}:refs/heads/${ref}', so the full CI runs on that exact commit`,
      ),
      stderr: "",
      status: 0,
    });
    const lines = logText().split("\n");
    expect(lines[0]).toBe(hcLine(sha, "--full", "feature"));
    expect(lines).toContain(
      `gh run list --repo github.com/simoncrypta/bercail --commit ${sha} --branch ${ref} --event push --json databaseId,attempt,workflowDatabaseId,name,status,conclusion,url --limit 50`,
    );
    expect(logText()).not.toContain("--branch feature ");
    const ev = event();
    expect(ev.land).toMatchObject({ status: "ready", head: sha, branch: "feature" });
    expect(ev.text).toMatch(new RegExp(`git push origin ${sha}:main\\), then delete its CI ref\\.$`));
  },
  SLOW,
);

posixOnly(
  "in bercail's own direct repo, a candidate that deletes ci.yml or says integrate = pr still waits for ci.yml on its land ref",
  () => {
    const desk = join(dir, "desk");
    sh(`gated; git checkout -q main; git worktree add -q ${desk} feature`);
    sh(
      "git rm -q .github/workflows/ci.yml; printf 'integrate = \"pr\"\\n' >.bercail/policy.toml; git add -f .bercail/policy.toml; described; runs Deps:completed:success:deps.yml",
      desk,
    );
    const ran = land(desk);
    expect(ran.status, ran.stderr).toBe(0);
    const sha = sh("git rev-parse HEAD", desk);
    expect(ran.stdout).toContain(
      `push origin '${sha}^{commit}:refs/heads/bercail-land/feature/${sha}', so the full CI runs on that exact commit`,
    );
    expect(event().land.status, "not gated on ci.yml").toBe("timeout");
  },
  SLOW,
);

posixOnly(
  "another direct repo, or bercail fetched from but pushed elsewhere, waits on a land ref of the commit, never the desk's branch",
  () => {
    for (const remote of ["https://github.com/acme/widgets.git", "fork"]) {
      sh(`git reset -q --hard "$(git rev-list --max-parents=0 HEAD)"; git remote remove origin 2>/dev/null || true`);
      clearInbox();
      clearLog();
      sh(
        remote === "fork"
          ? "gated; git remote set-url --push origin git@github.com:someone/bercail.git"
          : `gated ${remote}`,
      );
      sh("described");
      green();
      const ran = land(repo);
      const sha = head();
      const ref = `bercail-land/feature/${sha}`;
      expect(ran, remote).toEqual({
        stdout: startedText(
          sha,
          "file: add a line",
          `git -C ${repo} push origin '${sha}^{commit}:refs/heads/${ref}', so its CI runs on that exact commit`,
        ),
        stderr: "",
        status: 0,
      });
      expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", "feature", "--ci-branch", ref));
      expect(logText()).toContain(`gh run list --commit ${sha} --branch ${ref} --event push`);
      expect(logText()).not.toMatch(/--workflow|--repo/);
      const ev = event();
      expect(ev.land).toMatchObject({
        status: "ready",
        branch: "feature",
        delete: { dir: repo, ref: `refs/heads/${ref}`, old: sha },
      });
      expect(ev.text).toMatch(new RegExp(`git push origin ${sha}:main\\), then delete its CI ref\\.$`));
    }
  },
  SLOW,
);

posixOnly(
  "a direct repo whose workflows run on pushes to named branches only is refused before any commit, naming the filter to widen",
  () => {
    sh(String.raw`gated https://github.com/acme/widgets.git
printf 'name: CI\non:\n  push:\n    branches:\n      - main\n      - "ci/**"\n  pull_request:\n' >.github/workflows/ci.yml
printf 'name: Lint\non: pull_request\n' >.github/workflows/lint.yml
git add .github/workflows
described`);
    refusedWith(
      land(repo),
      head(),
      "bercail land: no workflow in .github/workflows runs on a push to bercail-land/feature/<sha>, where land's wait reads CI; ci.yml runs on pushes to main, ci/**; lint.yml has no push trigger for branches. Add 'bercail-land/**' to a push branches filter, in this change or on main first, or land with a --ci-branch one of them takes other than main; nothing was committed\n",
    );
    // A --ci-branch the filter takes lands, and the wait reads CI there.
    sh("runs CI:completed:success::ci/feature");
    const ran = land(repo, "--ci-branch", "ci/feature");
    const sha = head();
    expect(ran.status, ran.stderr).toBe(0);
    expect(logText()).toContain(`gh run list --commit ${sha} --branch ci/feature --event push`);
    expect(event().land.status).toBe("ready");
    // A --ci-branch no workflow takes is named in the refusal, as the branch to add.
    sh("git reset -q --soft HEAD^");
    clearLog();
    clearInbox();
    refusedWith(
      land(repo, "--ci-branch", "elsewhere"),
      head(),
      "bercail land: no workflow in .github/workflows runs on a push to elsewhere, where land's wait reads CI; ci.yml runs on pushes to main, ci/**; lint.yml has no push trigger for branches. Add 'elsewhere' to a push branches filter, in this change or on main first, or land with a --ci-branch one of them takes other than main; nothing was committed\n",
    );
  },
  SLOW,
);

posixOnly(
  "a direct repo is refused only when its push filters read as skipping the land ref: a filter or shape land cannot rule out starts the wait",
  () => {
    sh("gated https://github.com/acme/widgets.git");
    const base = head();
    // Each workflow's on:, as printf %b writes it. A yes is a filter that runs on
    // the land ref or one land cannot prove does not; a no, one GitHub skips it on.
    const takes: ReadonlyArray<readonly [string, boolean]> = [
      [String.raw`\n  push:\n    branches: [main]`, false],
      [String.raw`\n  push:\n    tags: [v*]\n  pull_request:`, false],
      [String.raw`\n  push:\n    branches: ['release/**', '!bercail-land/**']`, false],
      [" [pull_request, workflow_dispatch]", false],
      [String.raw`\r\n  push:\r\n    branches:\r\n    - main\r`, false],
      [String.raw`\n  push:\n    branches: [main, "bercail-land/**"]`, true],
      [String.raw`\n  push:\n    branches: ['bercail-land/*/[0-9a-f]+']`, true],
      [String.raw`\n  push:\n    branches: ['bercail-land/**/feature/*']`, true],
      [' ["pull_request", "push"]', true],
      [String.raw`\n- pull_request\n- push`, true],
      [String.raw`\n  push:\n    branches: [main,\n      'bercail-land/**']`, true],
      [String.raw`\n  push:\n    branches-ignore: ['bercail-land/**']`, true],
      [String.raw`\n  push:\n    branches: &b [main]`, true],
      [String.raw`\n  push :`, true],
      [String.raw`\n  push:\n    branches:\n      - '[a-z]ercail-land/**'`, true],
      [String.raw`\n  push:\n    branches: ['it''s-main']`, true],
      [" ! push", true],
      [String.raw`\n  push:\n    tags: [v*]\xc2\x85    branches: [bercail-land/**]`, true],
      [String.raw` push\nname: "demo\non:\n  push:\n    branches: [main]\ndemo"`, true],
      [String.raw`\n  push:\n    branches:\n      - main\n      - ! bercail-land/**`, true],
      [String.raw` push\rjobs:\r  a:\r    runs-on: x\r`, true],
    ];
    for (const [filter, runs] of takes) {
      sh(`git reset -q --hard ${base}`);
      clearInbox();
      clearLog();
      sh(
        `printf 'on:%b\\n' ${shellQuote(filter)} >.github/workflows/ci.yml; git add .github/workflows; described; runs CI:completed:success`,
      );
      const ran = land(repo);
      if (runs) {
        expect(ran.status, `${filter}: ${ran.stderr}`).toBe(0);
        expect(logText(), filter).toContain(`gh run list --commit ${head()} --branch bercail-land/feature/`);
      } else {
        expect(ran.status, filter).toBe(1);
        expect(ran.stderr, filter).toContain("no workflow in .github/workflows runs on a push");
        expect(head(), filter).toBe(base);
      }
    }
    // An indented root hides the real on: from the column-0 one inside a quoted name.
    sh(String.raw`git reset -q --hard ${base}
printf "  on: push\n  name: 'demo''\non:\n  push:\n    branches: [main]\nlast: demo'\n" >.github/workflows/ci.yml
git add .github/workflows; described`);
    expect(land(repo).status, "refused an indented root").toBe(0);
    // A workflow that does run on the land ref is enough, beside one that does not, whatever its file is called.
    sh(String.raw`git reset -q --hard ${base}
git mv .github/workflows/ci.yml .github/workflows/café.yml
printf 'on:\n  push:\n    branches: [main]\n' >.github/workflows/main.yml
git add .github/workflows; described`);
    expect(land(repo).status, "refused beside café.yml's on: push").toBe(0);
  },
  SLOW * 3,
);

// A word as bash's single quotes keep it.
const shellQuote = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;

posixOnly(
  "a PR repo, with no policy or integrate = pr, still pushes the desk's branch and waits on it: its PR needs the branch",
  () => {
    sh("git remote add origin https://github.com/acme/widgets.git");
    for (const policy of ["", 'integrate = "pr"']) {
      sh(`git reset -q --hard "$(git rev-list --max-parents=0 HEAD)"`);
      clearInbox();
      clearLog();
      sh(`mkdir -p .bercail; printf '%s\\n' '${policy}' >.bercail/policy.toml; described`);
      green();
      const ran = land(repo);
      const sha = head();
      expect(ran, policy).toEqual({
        stdout: startedText(sha, "file: add a line", `git -C ${repo} push origin feature, so its CI runs`),
        stderr: "",
        status: 0,
      });
      expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", "feature"));
      expect(logText()).toContain(`gh run list --commit ${sha} --branch feature --event push`);
      const ev = event();
      expect(ev.land.status).toBe("ready");
      expect(ev.land.delete, "the PR's branch is not land's to delete").toBeUndefined();
    }
  },
  SLOW,
);

posixOnly(
  "an origin that pushes to bercail and to another URL is refused before any commit, never a branch wait",
  () => {
    sh(String.raw`gated git@github.com:simoncrypta/bercail
git remote set-url --add --push origin git@github.com:simoncrypta/bercail
git remote set-url --add --push origin https://example.com/mirror.git
described`);
    refusedWith(
      land(repo),
      head(),
      "bercail land: origin pushes to 2 URLs, one of them simoncrypta/bercail's: land waits on one pushed ref, so give origin one push URL; nothing was committed\n",
    );
  },
  SLOW,
);

posixOnly(
  "where git cannot read origin's push URL, land refuses before any commit, never a branch wait",
  () => {
    sh("gated; described");
    writeFileSync(
      join(dir, "bin/git"),
      '#!/usr/bin/env bash\n[[ "$*" != *"remote get-url --push"* ]] || { echo "fatal: bad config line 9" >&2; exit 128; }\nexec /usr/bin/git "$@"\n',
      { mode: 0o755 },
    );
    refusedWith(
      land(repo),
      head(),
      `bercail land: git could not read origin's push URL in ${repo} (fatal: bad config line 9); nothing was committed\n`,
    );
  },
  SLOW,
);

posixOnly(
  "a desk branch with no commit yet stops where bash's set -e stopped it, with git's error and status, before any commit",
  () => {
    sh("git checkout -q --orphan fresh; described");
    expect(land(repo)).toEqual({
      stdout: "",
      stderr:
        "fatal: ambiguous argument 'HEAD': unknown revision or path not in the working tree.\nUse '--' to separate paths from revisions, like this:\n'git <command> [<revision>...] -- [<file>...]'\n",
      status: 128,
    });
    expect(sh("git rev-parse --verify --quiet HEAD || echo none")).toBe("none");
    expect(started()).toEqual([]);
  },
  SLOW,
);

posixOnly(
  "an hc that cannot start the wait leaves the commit, says to rerun land, and fails",
  () => {
    sh("described");
    vi.stubEnv("HC_BIN", join(dir, "no-hc"));
    const ran = land(repo);
    const sha = head();
    expect(sh("git log -1 --format=%s")).toBe("file: add a line");
    expect(ran.stdout).toBe("");
    expect(ran.status).toBe(1);
    // The line before it is the shell's, or the compiled bercail's, that it could not run hc.
    expect(ran.stderr).toMatch(
      new RegExp(
        String.raw`no-hc: (No such file or directory|command not found)\nbercail land: committed ${short(sha)} on feature, but hc could not start the CI wait \(its error is above\); rerun the same bercail land command\n$`,
      ),
    );
  },
  SLOW,
);

posixOnly(
  "a stdout that cannot be written fails land after the commit and the wait's start, as bash's printf did",
  () => {
    sh("described");
    green();
    const env = { ...process.env, BERCAIL_ROOT: ROOT, BERCAIL_SELF: self() };
    const script = VIA_BASH
      ? 'set -euo pipefail; source "$0/lib/common.sh"; for n in "${BERCAIL_LIBS[@]}"; do source "$0/lib/$n.sh"; done; source "$0/lib/land.sh"; cmd_land "$1" >/dev/full'
      : `${JSON.stringify(process.execPath)} "$0/src/main.ts" land -- "$1" >/dev/full`;
    const ran = spawnSync("bash", ["-c", script, ROOT, repo], { cwd: repo, env, encoding: "utf8" });
    expect(ran.status).toBe(1);
    expect(ran.stderr).toMatch(
      VIA_BASH
        ? /printf: write error: No space left on device\n$/
        : /^bercail land: cannot write to stdout: .*no space left on device.*\n$/i,
    );
    expect(sh("git log -1 --format=%s")).toBe("file: add a line");
    expect(started()[0]).toBe(hcLine(head(), "--branch", "feature"));
  },
  SLOW,
);

it.skipIf(process.platform === "win32" || VIA_BASH)(
  "bin/bercail sends land ask and land run to the compiled bercail, as every land",
  () => {
    // hc must be able to signal the worker by the pid it started, not a shell waiting for it.
    writeFileSync(
      join(dir, "bin/node"),
      `#!/bin/sh\nprintf 'node %s\\n' "$*" >>"$LOG"\necho $$ >"$LOG.pid"\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
      { mode: 0o755 },
    );
    for (const [words, said] of [
      [["ask", "-x"], "usage: bercail land ask <worktree>"],
      [["run", "Q01@1"], "land run takes a card's Qn@rev token"],
    ] as const) {
      const ran = spawnSync(join(ROOT, "bin/bercail"), ["land", ...words], { cwd: repo, encoding: "utf8" });
      if (words[0] === "run") {
        expect(readFileSync(`${log}.pid`, "utf8").trim()).toBe(String(ran.pid));
      }
      expect({ stdout: ran.stdout, stderr: ran.stderr, status: ran.status }).toEqual({
        stdout: "",
        stderr: `bercail land: ${said}\n`,
        status: words[0] === "ask" ? 2 : 1,
      });
    }
    expect(
      logText()
        .split("\n")
        .filter((line) => line.startsWith("node ")),
    ).toEqual([`node ${ROOT}/src/main.ts land -- ask -x`, `node ${ROOT}/src/main.ts land -- run Q01@1`]);
  },
  SLOW,
);

it.skipIf(process.platform === "win32" || VIA_BASH)(
  "a worker that claimed its card but cannot open its log records unknown once and tells Shep",
  () => {
    mkdirSync(join(inbox, "../../land/Q1-1.log"), { recursive: true });
    writeFileSync(
      join(dir, "bin/node"),
      `#!/bin/sh
echo "$2" >>"$LOG"
case "$2" in
  land-claim) echo '{"accepted":true}' ;;
  land-result) cat >"$LOG.result" ;;
  land-tell) exit 0 ;;
  *) exit 1 ;;
esac\n`,
      { mode: 0o755 },
    );
    const ran = land("run", "Q1@1");
    expect(logText()).toBe("land-claim\nland-result\nland-tell\n");
    expect(ran.status).toBe(0);
    expect(JSON.parse(readFileSync(`${log}.result`, "utf8"))).toMatchObject({
      token: "Q1@1",
      outcome: "unknown",
      commit: null,
    });
  },
);

posixOnly(
  "the handoff line and Shep's state are read under XDG_STATE_HOME as written: a .. after a link is the kernel's to resolve",
  () => {
    // logical/link/.. is physical to the kernel, and logical once normalized.
    mkdirSync(join(dir, "logical"));
    mkdirSync(join(dir, "physical/path"), { recursive: true });
    symlinkSync("../physical/path", join(dir, "logical/link"));
    vi.stubEnv("XDG_STATE_HOME", `${dir}/logical/link/..`);
    writeFileSync(
      join(dir, "bin/node"),
      `#!/bin/sh\ncase "$1" in */question-cli.ts) printf 'question %s\\n' "$BERCAIL_SHEP_STATE" >>"$LOG"; echo '{"approved":false,"reason":"no card"}'; exit 0 ;; esac\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
      { mode: 0o755 },
    );
    sh("stacked");
    expect(existsSync(join(dir, "physical/bercail/handoffs.jsonl")), "the line is where the kernel put it").toBe(true);
    const before = head();
    expect(land(repo, "--reviewed-by", "Simon")).toEqual({
      stdout: "",
      stderr:
        "bercail land: refusing --reviewed-by Simon: no card; ask them for their LGTM on a review card of this tree; nothing was committed\n",
      status: 1,
    });
    expect(logText()).toBe(`question ${dir}/logical/link/../bercail/shep\n`);
    expect(head()).toBe(before);
    clearLog();
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
    expect(logText()).toBe("bd show bercail-c1 --json\nbd show bercail-p1 --json\n");
    // The wait's event goes into the inbox the kernel finds there, temp file and all.
    mkdirSync(join(dir, "physical/bercail/shep/inbox"), { recursive: true });
    sh("runs CI:completed:success");
    expect(land("--wait", head(), repo)).toEqual({ stdout: `CI on ${short(head())}: ready\n`, stderr: "", status: 0 });
    expect(readdirSync(join(dir, "physical/bercail/shep/inbox"))).toEqual([expect.stringMatching(/^land_.*\.json$/)]);
  },
  SLOW,
);

posixOnly(
  "a backend probe killed by SIGINT commits nothing and starts no wait, with 130",
  () => {
    sh("git remote add origin https://origin.cursor.com/git/acme/widgets");
    writeFileSync(join(dir, "bin/origin"), '#!/bin/sh\nkill -INT "$$"\nsleep 5\n', { mode: 0o755 });
    sh("described");
    const before = head();
    expect(land(repo)).toEqual({ stdout: "", stderr: "", status: 130 });
    expect(head()).toBe(before);
    expect(logText()).toBe("");
  },
  SLOW,
);

// A helper the probe leaves running with land's stdout pipe still open: the probe's own
// end is its answer, and the helper is ended with it, as bash's bounded runs did.
const HELPER = "sleep 15 2>/dev/null &\n";

posixOnly(
  "a backend probe killed by SIGINT while a helper it started holds its stdout still stops land with 130",
  () => {
    sh("git remote add origin https://origin.cursor.com/git/acme/widgets");
    writeFileSync(join(dir, "bin/origin"), `#!/bin/sh\n${HELPER}kill -INT "$$"\nexit 42\n`, { mode: 0o755 });
    sh("direct; described");
    const before = head();
    const t0 = Date.now();
    expect(land(repo)).toEqual({ stdout: "", stderr: "", status: 130 });
    expect(Date.now() - t0, "no wait for the helper").toBeLessThan(8000);
    expect(head()).toBe(before);
    expect(logText()).toBe("");
  },
  SLOW,
);

// setsid, which puts the probe's helper in a session of its own, where the host has it.
const hasSetsid = spawnSync("setsid", ["--version"]).status === 0;

for (const held of ["stderr", "stdout"] as const) {
  it.skipIf(process.platform === "win32" || !hasSetsid)(
    `a backend probe killed by SIGINT while a helper in another session holds its ${held} still stops land with 130`,
    () => {
      sh("git remote add origin https://origin.cursor.com/git/acme/widgets");
      // The helper leaves the probe's group for a session of its own, which land may not kill.
      const quiet = held === "stderr" ? ">/dev/null" : "2>/dev/null";
      writeFileSync(
        join(dir, "bin/origin"),
        `#!/usr/bin/env bash\nsetsid sh -c 'echo $$ >"${dir}/helper.pid"; exec sleep 14' ${quiet} &\nwhile ! test -s "${dir}/helper.pid"; do sleep .01; done\nkill -INT "$$"\nexit 42\n`,
        { mode: 0o755 },
      );
      sh("direct; described");
      const before = head();
      const ran = land(repo);
      try {
        expect([ran.stdout, ran.status]).toEqual(["", 130]);
        expect(ran.stderr).not.toContain("timed out");
        expect(head()).toBe(before);
        expect(logText()).toBe("");
      } finally {
        spawnSync("kill", [readFileSync(join(dir, "helper.pid"), "utf8").trim()]);
      }
    },
    SLOW,
  );
}

// A git that runs, prints what git prints, then dies of SIGNAL, for the calls matching PATTERN.
const gitDies = (pattern: string, signal: "TERM" | "INT") =>
  writeFileSync(
    join(dir, "bin/git"),
    `#!/usr/bin/env bash\nif [[ "$*" == ${pattern} ]]; then /usr/bin/git "$@" || exit 2; kill -${signal} "$$"; fi\nexec /usr/bin/git "$@"\n`,
    { mode: 0o755 },
  );
// A direct repo where every path is high stakes, with the change described.
const HIGH = String.raw`mkdir -p .bercail
printf 'integrate = "direct"\nhigh_stakes = ["**"]\n' >.bercail/policy.toml
git add -f .bercail/policy.toml && git commit -qm policy
described`;

for (const [what, setup, pattern] of [
  ["the staged names", HIGH, "*'diff --cached --no-renames --name-only '*"],
  ["the staged sizes", HIGH, "*'diff --cached --numstat -z'*"],
] as const) {
  posixOnly(
    `a git that prints ${what} and then dies of SIGTERM is read as bash read it: high stakes still want --reviewed-by`,
    () => {
      sh(setup);
      gitDies(pattern, "TERM");
      const before = head();
      const ran = land(repo);
      expect(ran.status).toBe(1);
      expect(ran.stderr).toContain("stakes high: file.txt; the person reviews it before it is committed or merged");
      expect(head()).toBe(before);
      expect(started()).toEqual([]);
    },
    SLOW,
  );
}

posixOnly(
  "a git that SIGINT kills stops land with 130, as it stopped bash, before any commit",
  () => {
    sh(HIGH);
    gitDies("*'diff --cached --no-renames --name-only '*", "INT");
    const before = head();
    const ran = land(repo);
    expect([ran.stdout, ran.status]).toEqual(["", 130]);
    expect(head()).toBe(before);
    expect(started()).toEqual([]);
  },
  SLOW,
);

posixOnly(
  "a git that prints the trunk's name and then dies of SIGTERM still names the trunk: land refuses on it",
  () => {
    sh("direct; git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/feature; described");
    gitDies("*'symbolic-ref --quiet refs/remotes/origin/HEAD'*", "TERM");
    const before = head();
    const ran = land(repo);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("is on feature itself");
    expect(head()).toBe(before);
    expect(started()).toEqual([]);
  },
  SLOW,
);

posixOnly(
  "a rerun whose HEAD-tree read prints and then dies of SIGTERM still waits on HEAD, with no new commit",
  () => {
    sh("direct; described; git commit -qm done");
    green();
    gitDies("*'rev-parse HEAD^{tree}'*", "TERM");
    const before = head();
    const ran = land(repo);
    expect(ran.status).toBe(0);
    expect(ran.stdout).toContain("HEAD is already the described tree; no new commit");
    expect(head()).toBe(before);
    expect(started().join("\n")).toContain(`land_head=${before}`);
  },
  SLOW,
);

posixOnly(
  "a commit readback missing its last line break, then SIGTERM, is not the described commit: land undoes it and starts no wait",
  () => {
    sh("direct; described");
    const before = head();
    writeFileSync(
      join(dir, "bin/git"),
      `#!/usr/bin/env bash\nif [[ "$*" == *'^{tree} '* ]]; then /usr/bin/git "$@" | head -c -1; kill -TERM "$$"; fi\nexec /usr/bin/git "$@"\n`,
      { mode: 0o755 },
    );
    const ran = land(repo);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("(a hook changed it), so land undid it");
    expect(head()).toBe(before);
    expect(started()).toEqual([]);
  },
  SLOW,
);

// A bd that answers its list, with a beads id the title names, then ends as END says.
const beadsList = (end: string) =>
  writeFileSync(
    join(dir, "bin/bd"),
    `#!/usr/bin/env bash\nprintf 'bd %s\\n' "$*" >>"$LOG"\n[[ $1 == list ]] || exit 1\nprintf '[{"id":"example-123"}]\\n'\n${end}\n`,
    { mode: 0o755 },
  );

for (const [how, end] of [
  ["a signal", 'kill -TERM "$$"'],
  ["its time limit", "exec sleep 25"],
] as const) {
  posixOnly(
    `a beads id in the title is refused even when bd's list ends by ${how} after its answer`,
    () => {
      sh("direct; mkdir .beads");
      beadsList(end);
      sh("described 'file: add a line for example-123'");
      const before = head();
      const ran = land(repo);
      expect(ran.status).toBe(1);
      expect(ran.stderr).toContain("fail: example-123 is a beads id");
      expect(head()).toBe(before);
      expect(started()).toEqual([]);
    },
    SLOW,
  );
}

posixOnly(
  "a beads list with no id the title names lets land commit, however bd ended",
  () => {
    sh("direct; mkdir .beads");
    beadsList('kill -TERM "$$"');
    sh("described");
    green();
    const before = head();
    const ran = land(repo);
    // (bash's shell also reports the signal that ended bd, on stderr.)
    expect(ran.status).toBe(0);
    expect(ran.stderr).not.toContain("beads id");
    expect(sh("git rev-parse HEAD^")).toBe(before);
  },
  SLOW,
);

posixOnly(
  "a backend probe that itself never ends is still stopped at its ten seconds, and land goes on with gh",
  () => {
    sh("git remote add origin https://origin.cursor.com/git/acme/widgets");
    writeFileSync(join(dir, "bin/origin"), "#!/bin/sh\nexec sleep 30\n", { mode: 0o755 });
    sh("described");
    green();
    const t0 = Date.now();
    const ran = land(repo);
    // land asks once, and the wait it starts once more: ten seconds each, never the probe's thirty.
    expect(Date.now() - t0, "stopped at its time limit").toBeLessThan(45_000);
    expect(ran.stderr).toContain("origin repo view timed out");
    expect(ran.status).toBe(0);
  },
  SLOW,
);

posixOnly(
  "a backend probe that answers while a helper it started holds its stdout is taken at its word: Origin, so --ci-branch xyz is waited on",
  () => {
    sh(String.raw`gated
git remote set-url origin https://origin.cursor.com/acme/widgets
git remote set-url --push origin https://github.com/simoncrypta/bercail.git
described`);
    writeFileSync(
      join(dir, "bin/origin"),
      `#!/bin/sh\nsleep 15 2>/dev/null &\necho $! >"${dir}/helper.pid"\nprintf '{"mirrorStatus":"outbound"}\\n'\nexit 0\n`,
      {
        mode: 0o755,
      },
    );
    const before = head();
    const t0 = Date.now();
    const ran = land(repo, "--ci-branch", "xyz");
    expect(Date.now() - t0, "no wait for the helper").toBeLessThan(8000);
    expect([ran.stderr, ran.status]).toEqual(["", 0]);
    expect(sh("git rev-parse HEAD^"), "committed on the old HEAD").toBe(before);
    expect(started().join("\n"), "the wait on xyz").toContain("--ci-branch xyz");
    const helper = Number(readFileSync(join(dir, "helper.pid"), "utf8"));
    expect(spawnSync("kill", ["-0", String(helper)]).status, "the helper was ended").not.toBe(0);
  },
  SLOW,
);

posixOnly(
  "in a UTF-8 locale, a fetch URL padded with U+3000 is still an Origin remote: its probe runs, and its SIGINT stops land with 130",
  () => {
    vi.stubEnv("LC_ALL", "C.UTF-8");
    sh(String.raw`gated
git remote set-url origin $'\u3000https://origin.cursor.com/acme/widgets'
git remote set-url --push origin https://github.com/simoncrypta/bercail.git
described`);
    writeFileSync(join(dir, "bin/origin"), '#!/bin/sh\nkill -INT "$$"\nsleep 5\n', { mode: 0o755 });
    expect(sh("git remote get-url origin | od -An -tx1 | head -1")).toContain("e3 80 80 68");
    const before = head();
    expect(land(repo)).toEqual({ stdout: "", stderr: "", status: 130 });
    expect(head()).toBe(before);
    expect(logText()).toBe("");
  },
  SLOW,
);

posixOnly(
  "a git dir git cannot read stops land with git's status, as set -e did, before any commit or wait",
  () => {
    sh("described");
    writeFileSync(
      join(dir, "bin/git"),
      '#!/usr/bin/env bash\n[[ "$*" != *"rev-parse --absolute-git-dir"* ]] || { echo "fatal: no git dir" >&2; exit 128; }\nexec /usr/bin/git "$@"\n',
      { mode: 0o755 },
    );
    const before = head();
    expect(land(repo)).toEqual({ stdout: "", stderr: "fatal: no git dir\n", status: 128 });
    expect(head()).toBe(before);
    expect(started()).toEqual([]);
  },
  SLOW,
);

posixOnly(
  "a HEAD git cannot read after the commit stops land with git's status, as set -e did, and starts no wait",
  () => {
    sh("described");
    // The commit is made; the hook then leaves a config git cannot read.
    writeFileSync(join(repo, ".git/hooks/post-commit"), "#!/bin/sh\nprintf '[invalid\\n' >>.git/config\n", {
      mode: 0o755,
    });
    const before = head();
    const ran = land(repo);
    expect(ran.stdout).toBe("");
    expect(ran.stderr).toMatch(/^fatal: bad config line \d+ in file \.git\/config\n$/);
    expect(ran.status).toBe(128);
    expect(started(), "a wait was started").toEqual([]);
    sh("sed -i '$d' .git/config");
    expect(sh("git rev-parse HEAD^")).toBe(before);
    expect(sh("git log -1 --format=%s")).toBe("file: add a line");
  },
  SLOW,
);

posixOnly(
  "a branch name's leading U+FEFF is part of it: the desk's branch, origin/HEAD's trunk and --ci-branch keep it",
  () => {
    vi.stubEnv("LC_ALL", "C.UTF-8");
    const BOM = "\uFEFF";
    // The desk's branch is U+FEFF then main, and the trunk is main: a desk branch.
    sh("git branch -m $'\\xef\\xbb\\xbfmain'; described");
    const ran = land(repo, "--ci-branch", `${BOM}ci`);
    const sha = head();
    expect(ran.status, ran.stderr).toBe(0);
    expect(sh("git symbolic-ref --short HEAD")).toBe(`${BOM}main`);
    expect(sh("git log -1 --format=%s")).toBe("file: add a line");
    expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", `${BOM}main`, "--ci-branch", `${BOM}ci`));
    // origin/HEAD names the same U+FEFF main: the desk is on the trunk.
    sh(
      "git reset -q --soft HEAD^; git symbolic-ref refs/remotes/origin/HEAD $'refs/remotes/origin/\\xef\\xbb\\xbfmain'",
    );
    clearLog();
    clearInbox();
    refusedWith(
      land(repo),
      head(),
      `bercail land: ${repo} is on ${BOM}main itself: land a desk's branch, so its CI runs before ${BOM}main\n`,
    );
  },
  SLOW,
);

posixOnly(
  "where the policy integrates direct, a commit that fails puts the desk's merge back even when the commit cannot write to land's stdout",
  () => {
    sh("direct; merged; described");
    const before = head();
    const gd = join(repo, ".git");
    const files = ["MERGE_HEAD", "MERGE_MSG", "MERGE_MODE"].map((name) => readFileSync(join(gd, name), "utf8"));
    writeFileSync(join(repo, ".git/hooks/pre-commit"), "#!/bin/sh\necho refused >&2\nexit 1\n", { mode: 0o755 });
    // git commit prints on land's own stdout, /dev/full, and logs that the write failed.
    writeFileSync(
      join(dir, "bin/git"),
      '#!/usr/bin/env bash\n[[ "$*" != *"commit -q -F -"* ]] || echo "said on stdout" || echo "commit stdout: refused" >>"$LOG"\nexec /usr/bin/git "$@"\n',
      { mode: 0o755 },
    );
    const env = { ...process.env, BERCAIL_ROOT: ROOT, BERCAIL_SELF: self() };
    const script = VIA_BASH
      ? 'set -euo pipefail; source "$0/lib/common.sh"; for n in "${BERCAIL_LIBS[@]}"; do source "$0/lib/$n.sh"; done; source "$0/lib/land.sh"; cmd_land "$1" >/dev/full'
      : `${JSON.stringify(process.execPath)} "$0/src/main.ts" land -- "$1" >/dev/full`;
    const ran = spawnSync("bash", ["-c", script, ROOT, repo], { cwd: repo, env, encoding: "utf8" });
    expect(ran.status, ran.stderr).toBe(1);
    expect(ran.stderr).toContain(
      `bercail land: git commit failed in ${repo}; its error is above, and nothing was committed\n`,
    );
    expect(head()).toBe(before);
    expect(["MERGE_HEAD", "MERGE_MSG", "MERGE_MODE"].map((name) => readFileSync(join(gd, name), "utf8"))).toEqual(
      files,
    );
    expect(logText(), "the commit wrote to land's stdout itself").toContain("commit stdout: refused\n");
    expect(started()).toEqual([]);
  },
  SLOW,
);

posixOnly(
  "under LC_ALL=C, a push filter's pattern is still read as UTF-8 characters: the compiled land commits and waits where bash refused",
  () => {
    vi.stubEnv("LC_ALL", "C");
    sh(String.raw`gated https://github.com/acme/widgets.git
printf "name: CI\non:\n  push:\n    branches: ['é?x']\n" >.github/workflows/ci.yml
git add .github/workflows
described`);
    sh("runs CI:completed:success::xyz");
    const before = head();
    const ran = land(repo, "--ci-branch", "xyz");
    if (VIA_BASH) {
      // The stated difference: bash's pattern follows the locale, where é is two characters.
      expect(ran.status).toBe(1);
      expect(head()).toBe(before);
      expect(started()).toEqual([]);
      return;
    }
    const sha = head();
    expect(ran).toEqual({
      stdout: startedText(
        sha,
        "file: add a line",
        `git -C ${repo} push origin '${sha}^{commit}:refs/heads/xyz', so its CI runs on that exact commit`,
      ),
      stderr: "",
      status: 0,
    });
    expect(sh("git rev-parse HEAD^")).toBe(before);
    expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", "feature", "--ci-branch", "xyz"));
  },
  SLOW,
);

posixOnly(
  "a Graphite config with only the trunk's metadata keeps the full CI: a BOM before the config, or a U+FEFF trunk, is no tracked branch",
  () => {
    sh("gated; described");
    const before = head();
    for (const setup of [
      String.raw`printf '\xef\xbb\xbf{"trunk":"main"}\n' >.git/.graphite_repo_config; git update-ref refs/branch-metadata/main HEAD`,
      String.raw`git update-ref -d refs/branch-metadata/main; printf '{"trunk":"\xef\xbb\xbfmain"}\n' >.git/.graphite_repo_config; git update-ref $'refs/branch-metadata/\xef\xbb\xbfmain' HEAD`,
    ]) {
      sh(setup);
      refusedWith(
        land(repo, "--ci-branch", "xyz"),
        before,
        `handoff-spawn: gt has a config here but tracks no branch, so not using Graphite. If this repo uses it, set "${repo}" = "gt" under [git] in bercail config.toml.\nbercail land: --ci-branch xyz is not under bercail-land/, where the full CI runs; nothing was committed\n`,
      );
    }
  },
  SLOW,
);

// util-linux's script, which gives a command a terminal; BSD's takes other words.
const SCRIPT = spawnSync("sh", ["-c", "command -v script && script --version"], { encoding: "utf8" });
const script = SCRIPT.status === 0 ? SCRIPT.stdout.split("\n")[0] : undefined;

it.skipIf(process.platform === "win32" || script === undefined)(
  "the commit's hooks see land's own stdout and stderr: one that refuses a terminal refuses under one, and commits without",
  () => {
    sh("described");
    green();
    writeFileSync(
      join(repo, ".git/hooks/pre-commit"),
      "#!/bin/sh\nif test -t 2; then echo 'refusing interactive commit' >&2; exit 1; fi\n",
      { mode: 0o755 },
    );
    const before = head();
    const env = {
      ...process.env,
      BERCAIL_ROOT: ROOT,
      BERCAIL_SELF: self(),
      SHELL: "/bin/bash",
      ROOT,
      REPO: repo,
      LAND: VIA_BASH
        ? 'set -euo pipefail; source "$0/lib/common.sh"; for n in "${BERCAIL_LIBS[@]}"; do source "$0/lib/$n.sh"; done; source "$0/lib/land.sh"; cmd_land "$1"'
        : `exec ${JSON.stringify(process.execPath)} "$0/src/main.ts" land -- "$1"`,
    };
    const ran = spawnSync(script ?? "script", ["-qec", 'bash -c "$LAND" "$ROOT" "$REPO"', "/dev/null"], {
      cwd: repo,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    expect(ran.status, ran.stdout).toBe(1);
    expect(ran.stdout).toContain("refusing interactive commit");
    expect(ran.stdout).toContain(
      `bercail land: git commit failed in ${repo}; its error is above, and nothing was committed`,
    );
    expect(head()).toBe(before);
    expect(started()).toEqual([]);
    // The same hook on pipes lets the commit through.
    const piped = land(repo);
    expect(piped.status, piped.stderr).toBe(0);
    expect(sh("git rev-parse HEAD^")).toBe(before);
    expect(logText().split("\n")[0]).toBe(hcLine(head(), "--branch", "feature"));
  },
  SLOW,
);

posixOnly(
  "a git killed by a signal on a read land needs stops land with 128 and the signal, as set -e did, before any commit or wait",
  () => {
    sh("described");
    writeFileSync(
      join(dir, "bin/git"),
      '#!/usr/bin/env bash\n[[ "$*" != *"rev-parse --absolute-git-dir"* ]] || { kill -"$SIG" "$$"; sleep 5; exit 1; }\nexec /usr/bin/git "$@"\n',
      { mode: 0o755 },
    );
    const before = head();
    for (const [signal, status] of [
      ["INT", 130],
      ["TERM", 143],
    ] as const) {
      vi.stubEnv("SIG", signal);
      const ran = land(repo);
      expect({ stdout: ran.stdout, status: ran.status }, `${signal}: ${ran.stderr}`).toEqual({ stdout: "", status });
      expect(head()).toBe(before);
      expect(started()).toEqual([]);
    }
  },
  SLOW,
);

posixOnly(
  "a handoff line of U+3000 is no JSON whitespace: the lines read end there, and a record after it cannot replace the desk's stack",
  () => {
    sh("stacked");
    const file = join(state(), "bercail/handoffs.jsonl");
    const own = readFileSync(file, "utf8");
    // jq stops at the U+3000 line; JS's trim would skip it, and the incomplete record after it would name the desk.
    writeFileSync(file, `${own}\u3000\n{"path":${JSON.stringify(JSON.parse(own).path)}}\n`);
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
  },
  SLOW,
);

posixOnly(
  "the handoff file's BOM is skipped only at its start, as jq reads it: a later line that has one ends the lines read",
  () => {
    sh("stacked");
    const file = join(state(), "bercail/handoffs.jsonl");
    const own = readFileSync(file, "utf8");
    writeFileSync(file, `\uFEFF${own}`);
    refusedStacked("is stacked on bercail-p1, which cannot be shown landed");
    clearLog();
    writeFileSync(file, `{"path":"/elsewhere"}\n\uFEFF${own}`);
    const before = head();
    const ran = land(repo);
    expect(logText(), "bd was asked").not.toContain("bd show");
    // No handoff line names the desk: it lands as any desk does, on its own HEAD.
    const sha = head();
    const ci = `bercail-land/feature/${sha}`;
    expect(ran).toEqual({
      stdout: startedText(
        sha,
        "file: add a line",
        `git -C ${repo} push origin '${sha}^{commit}:refs/heads/${ci}', so its CI runs on that exact commit`,
      ),
      stderr: "",
      status: 0,
    });
    expect(sh("git rev-parse HEAD^")).toBe(before);
    expect(logText().split("\n")[0]).toBe(hcLine(sha, "--branch", "feature", "--ci-branch", ci));
  },
  SLOW,
);

posixOnly(
  "a staged name that is U+FEFF, or starts with it, is high stakes: a direct land wants --reviewed-by, naming it, and starts no wait",
  () => {
    sh(String.raw`git config core.quotePath false
mkdir -p .bercail
printf 'integrate = "direct"\nhigh_stakes = ["**"]\n' >.bercail/policy.toml
git add -f .bercail/policy.toml && git commit -qm policy`);
    green();
    const before = head();
    for (const name of ["\uFEFF", "\uFEFFfile"]) {
      // The only staged path.
      vi.stubEnv("NAME", name);
      sh(String.raw`git reset -q; printf 'hi\n' >"$NAME"; git add -- "$NAME"
jq -n --arg t "$(git write-tree)" \
  '{tree: $t, checks: [{kind: "test", command: "bash tests/run.sh", exit_code: 0, evidence: "all passed"}]}' >.bercail/validate.json
printf -- '---\ntitle: x: add\n---\nAdds a line.\n\nValidation: bash tests/run.sh passed.\n' >.bercail/description.md
"$ROOT/bin/bercail" describe stamp >/dev/null`);
      refusedWith(
        land(repo),
        before,
        `bercail describe: 1 line in 1 file, stakes high: ${name}; the person reviews it before it is committed or merged, and this repo commits straight to main: once they gave their LGTM, pass --reviewed-by "<their name>"\n`,
      );
      rmSync(join(repo, name));
    }
  },
  SLOW,
);

posixOnly(
  "in bercail's own direct repo, a fetch URL of U+FEFF then entire:// is no Entire remote: the push URL's full CI is waited for",
  () => {
    sh(String.raw`gated
git remote set-url origin $'\xef\xbb\xbfentire://aws-us-east-2.entire.io/et/acme/widgets'
git remote set-url --push origin https://github.com/simoncrypta/bercail.git
described; runs CI:completed:success:ci.yml`);
    const before = head();
    const ran = land(repo);
    const sha = head();
    const ref = `bercail-land/feature/${sha}`;
    expect(ran).toEqual({
      stdout: startedText(
        sha,
        "file: add a line",
        `git -C ${repo} push origin '${sha}^{commit}:refs/heads/${ref}', so the full CI runs on that exact commit`,
      ),
      stderr: "",
      status: 0,
    });
    expect(sh("git rev-parse HEAD^")).toBe(before);
    expect(logText().split("\n")[0]).toBe(hcLine(sha, "--full", "feature"));
  },
  SLOW,
);

// util-linux's setsid --wait, which runs land as its own session's leader.
const SETSID = spawnSync("sh", ["-c", "command -v setsid && setsid --version"], { encoding: "utf8" });
const setsid = SETSID.status === 0 && SETSID.stdout.includes("util-linux") ? SETSID.stdout.split("\n")[0] : undefined;
const inSession = it.skipIf(process.platform === "win32" || setsid === undefined);
// land REPO as land() runs it, but as the leader of its own session, so a signal to it reaches no other process.
const landInSession = (): Ran => {
  const env = { ...process.env, BERCAIL_ROOT: ROOT, BERCAIL_SELF: self() };
  const words = VIA_BASH
    ? [
        "bash",
        "-c",
        'set -euo pipefail; source "$0/lib/common.sh"; for n in "${BERCAIL_LIBS[@]}"; do source "$0/lib/$n.sh"; done; source "$0/lib/land.sh"; cmd_land "$1"',
        ROOT,
        repo,
      ]
    : [process.execPath, join(ROOT, "src/main.ts"), "land", "--", repo];
  const ran = spawnSync(setsid ?? "setsid", ["--wait", ...words], { cwd: repo, env, encoding: "utf8" });
  return { stdout: ran.stdout, stderr: ran.stderr, status: ran.status ?? -1 };
};

// land REPO as landInSession runs it, with SIGINT at its default, as a Ctrl-C finds it, and the
// status a shell would give: 128 + the signal when land itself died of one.
const landInGroup = (): Ran => {
  const env = { ...process.env, BERCAIL_ROOT: ROOT, BERCAIL_SELF: self() };
  const words = VIA_BASH
    ? [
        "bash",
        "-c",
        'set -euo pipefail; source "$0/lib/common.sh"; for n in "${BERCAIL_LIBS[@]}"; do source "$0/lib/$n.sh"; done; source "$0/lib/land.sh"; cmd_land "$1"',
        ROOT,
        repo,
      ]
    : [process.execPath, join(ROOT, "src/main.ts"), "land", "--", repo];
  const ran = spawnSync("env", ["--default-signal=INT", setsid ?? "setsid", "--wait", ...words], {
    cwd: repo,
    env,
    encoding: "utf8",
  });
  const signal = ran.signal === null ? undefined : constants.signals[ran.signal];
  return { stdout: ran.stdout, stderr: ran.stderr, status: signal === undefined ? (ran.status ?? -1) : 128 + signal };
};

for (const style of ["direct", "pr"] as const) {
  inSession(
    `a Ctrl-C while land asks git whether anything is staged commits nothing (${style}), as bash`,
    () => {
      sh(style === "direct" ? "direct; described" : "described");
      const before = head();
      const index = sh("git write-tree");
      // Armed once land has its git dir; then its own session's group gets SIGINT, git first.
      writeFileSync(
        join(dir, "bin/git"),
        `#!/usr/bin/env bash
[[ "$*" != *"rev-parse --absolute-git-dir"* ]] || : >"${dir}/armed"
if [[ -e "${dir}/armed" && "$*" == *"diff --cached --quiet" ]]; then kill -INT 0; exit 130; fi
exec /usr/bin/git "$@"
`,
        { mode: 0o755 },
      );
      const ran = landInGroup();
      expect([ran.stdout, ran.status], "stopped by the interrupt").toEqual(["", 130]);
      expect(head(), "no commit").toBe(before);
      expect(sh("git write-tree"), "the staged change is as it was").toBe(index);
      expect(started(), "no wait").toEqual([]);
    },
    SLOW,
  );
}

inSession(
  "where the policy integrates direct, a SIGINT to land while its commit fails still puts the desk's merge back",
  () => {
    sh("direct; merged; described");
    const before = head();
    const gd = join(repo, ".git");
    const names = ["MERGE_HEAD", "MERGE_MSG", "MERGE_MODE"];
    const files = names.map((name) => readFileSync(join(gd, name), "utf8"));
    // The commit signals land itself, its parent, and fails.
    writeFileSync(
      join(dir, "bin/git"),
      '#!/usr/bin/env bash\n[[ "$*" != *"commit -q -F -"* ]] || { kill -INT "$PPID"; exit 1; }\nexec /usr/bin/git "$@"\n',
      { mode: 0o755 },
    );
    const ran = landInSession();
    // bash saw the commit fail and stopped with 1; the compiled land stops for the interrupt, with 130.
    expect(ran).toEqual(
      VIA_BASH
        ? {
            stdout: "",
            stderr: `bercail land: git commit failed in ${repo}; its error is above, and nothing was committed\n`,
            status: 1,
          }
        : { stdout: "", stderr: "", status: 130 },
    );
    expect(head()).toBe(before);
    expect(names.map((name) => readFileSync(join(gd, name), "utf8"))).toEqual(files);
    expect(started()).toEqual([]);
  },
  SLOW,
);

inSession(
  "where the policy integrates direct, a SIGINT to land while its commit goes through keeps the commit",
  () => {
    sh("direct; merged; described");
    green();
    const tip = sh("git rev-parse main");
    // The commit is made, then signals land itself, its parent.
    writeFileSync(
      join(dir, "bin/git"),
      '#!/usr/bin/env bash\n[[ "$*" != *"commit -q -F -"* ]] || { /usr/bin/git "$@"; rc=$?; kill -INT "$PPID"; exit "$rc"; }\nexec /usr/bin/git "$@"\n',
      { mode: 0o755 },
    );
    const ran = landInSession();
    expect(sh("git rev-parse HEAD^@"), "the commit was undone").toBe(tip);
    expect(sh("git log -1 --format=%s")).toBe("file: add a line");
    expect(existsSync(join(repo, ".git/MERGE_HEAD"))).toBe(false);
    if (VIA_BASH) {
      // bash saw the commit go through and went on to the wait.
      expect({ stderr: ran.stderr, status: ran.status }).toEqual({ stderr: "", status: 0 });
      expect(logText().split("\n")[0]).toBe(
        hcLine(head(), "--branch", "feature", "--ci-branch", `bercail-land/feature/${head()}`),
      );
      return;
    }
    // The compiled land stops for the interrupt once the commit is made, with 130 and no wait.
    expect(ran).toEqual({
      stdout: "",
      stderr: "",
      status: 130,
    });
    expect(started()).toEqual([]);
    expect(readdirSync(join(dir, "tmp")), "the saved merge was left behind").toEqual([]);
  },
  SLOW,
);

inSession(
  "where the policy integrates direct, a SIGINT to land while a hook changes its commit still undoes the commit and puts the merge back",
  () => {
    sh(String.raw`direct; merged; described
printf '#!/bin/sh\nprintf "hook\\n" >>file.txt\ngit add file.txt\n' >.git/hooks/pre-commit
chmod +x .git/hooks/pre-commit`);
    green();
    const before = head();
    const gd = join(repo, ".git");
    const names = ["MERGE_HEAD", "MERGE_MSG", "MERGE_MODE"];
    const files = names.map((name) => readFileSync(join(gd, name), "utf8"));
    // The commit is made, the hook's line in it, then signals land itself, its parent.
    writeFileSync(
      join(dir, "bin/git"),
      '#!/usr/bin/env bash\n[[ "$*" != *"commit -q -F -"* ]] || { /usr/bin/git "$@"; rc=$?; kill -INT "$PPID"; exit "$rc"; }\nexec /usr/bin/git "$@"\n',
      { mode: 0o755 },
    );
    const ran = landInSession();
    if (VIA_BASH) {
      // bash went on to read the commit back, and stopped on the hook's change.
      expect({ stdout: ran.stdout, status: ran.status }, ran.stderr).toEqual({ stdout: "", status: 1 });
      expect(ran.stderr).toContain("(a hook changed it), so land undid it");
    } else {
      expect(ran).toEqual({ stdout: "", stderr: "", status: 130 });
    }
    expect(head(), "the hook's commit was kept").toBe(before);
    expect(names.map((name) => readFileSync(join(gd, name), "utf8"))).toEqual(files);
    expect(sh("git show :file.txt"), "the hook's edit is not staged").toBe("base\nnew\nhook");
    expect(started()).toEqual([]);
    expect(readdirSync(join(dir, "tmp")), "the saved merge was left behind").toEqual([]);
  },
  SLOW,
);

inSession(
  "where the policy integrates direct, a SIGINT to land while its flatten fails still puts the desk's merge back",
  () => {
    sh("direct; merged; described");
    green();
    const before = head();
    const gd = join(repo, ".git");
    const names = ["MERGE_HEAD", "MERGE_MSG", "MERGE_MODE"];
    const files = names.map((name) => readFileSync(join(gd, name), "utf8"));
    // The flatten's reset onto the tip signals land itself, its parent, and fails.
    writeFileSync(
      join(dir, "bin/git"),
      `#!/usr/bin/env bash\n[[ "$*" != *'reset -q --soft '* ]] || { kill -INT "$PPID"; exit 1; }\nexec /usr/bin/git "$@"\n`,
      { mode: 0o755 },
    );
    const ran = landInSession();
    expect(ran).toEqual({
      stdout: "",
      stderr: `bercail land: could not put HEAD on ${short(sh("git rev-parse main"))} with the merged tree staged in ${repo}; its merge is as it was\n`,
      // bash saw the reset fail and stopped with 1; the compiled land stops for the interrupt, with 130.
      status: VIA_BASH ? 1 : 130,
    });
    expect(head()).toBe(before);
    expect(names.map((name) => readFileSync(join(gd, name), "utf8"))).toEqual(files);
    expect(started()).toEqual([]);
    expect(readdirSync(join(dir, "tmp")), "the saved merge was left behind").toEqual([]);
  },
  SLOW,
);

for (const step of ["merge --quit", "reset -q --soft "]) {
  inSession(
    `where the policy integrates direct, a SIGINT to land once its flatten's ${step.trim()} went through carries the merge to its one commit`,
    () => {
      sh("direct; merged; described");
      green();
      const tip = sh("git rev-parse main");
      vi.stubEnv("STEP", step);
      // The step is made, then signals land itself, its parent (under bash, the $(...) it runs in).
      writeFileSync(
        join(dir, "bin/git"),
        '#!/usr/bin/env bash\n[[ "$*" != *"$STEP"* ]] || { /usr/bin/git "$@"; rc=$?; kill -INT "$PPID"; exit "$rc"; }\nexec /usr/bin/git "$@"\n',
        { mode: 0o755 },
      );
      const ran = landInSession();
      // Never left dismantled: the merge is one commit on the trunk's tip, with the described text.
      expect(sh("git rev-parse HEAD^@"), ran.stderr).toBe(tip);
      expect(sh("git rev-parse HEAD^{tree}")).toBe(sh("sed -n 's/^tree: //p' .bercail/description.md"));
      expect(sh("git log -1 --format=%s")).toBe("file: add a line");
      expect(existsSync(join(repo, ".git/MERGE_HEAD"))).toBe(false);
      expect(readdirSync(join(dir, "tmp")), "the saved merge was left behind").toEqual([]);
      if (VIA_BASH) {
        // bash's $(...) took the signal for its child's and went on to the wait.
        expect({ stderr: ran.stderr, status: ran.status }).toEqual({ stderr: "", status: 0 });
        expect(logText().split("\n")[0]).toBe(
          hcLine(head(), "--branch", "feature", "--ci-branch", `bercail-land/feature/${head()}`),
        );
        return;
      }
      // The compiled land carries the step through to the commit's readback, then stops with 130 and no wait.
      expect(ran).toEqual({ stdout: "", stderr: "", status: 130 });
      expect(started()).toEqual([]);
    },
    SLOW,
  );
}

posixOnly(
  "where the policy integrates direct, a MERGE_HEAD that starts with a BOM names no trunk tip: land refuses the merge and leaves it",
  () => {
    sh(String.raw`direct; merged; described
{ printf '\xef\xbb\xbf'; cat .git/MERGE_HEAD; } >.git/MERGE_HEAD.new && mv -f .git/MERGE_HEAD.new .git/MERGE_HEAD`);
    const before = head();
    const merge = readFileSync(join(repo, ".git/MERGE_HEAD"), "latin1");
    refusedWith(
      land(repo),
      before,
      `bercail land: ${repo} is merging something other than main's tip (${short(sh("git rev-parse main"))}), and main takes no merge commit: the desk merges only main's tip, or ends the merge, and runs /validate again; nothing was committed\n`,
    );
    expect(readFileSync(join(repo, ".git/MERGE_HEAD"), "latin1"), "the merge was changed").toBe(merge);
  },
  SLOW,
);

// land --wait, moved from tests/land.bats: the background wait for a landed
// commit's CI, whose result reaches Shep's inbox as one land event (bercail-auev).

// land --wait SHA WORDS... REPO, as the hc terminal runs it.
const waitOn = (sha: string, ...words: Array<string>) => land("--wait", sha, ...words, repo);
// What the wait prints once it wrote its event.
const said = (sha: string, status: string): Ran => ({
  stdout: `CI on ${short(sha)}: ${status}\n`,
  stderr: "",
  status: 0,
});
// The gh calls in the log.
const asked = () =>
  logText()
    .split("\n")
    .filter((line) => line.startsWith("gh "));
// The wait refused before gh was asked: no event.
const waitRefused = (ran: Ran, stderr: string, status = 1) => {
  expect(ran).toEqual({ stdout: "", stderr, status });
  expect(events(), "an event").toEqual([]);
  expect(asked(), "gh was asked").toEqual([]);
};
// The repo's folder as pwd -P names it: the event's main checkout.
const physicalRepo = () => sh("pwd -P");
// An event's time, as date -u +%Y-%m-%dT%H:%M:%SZ writes it.
const AT = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/g;

posixOnly(
  "on red CI no event says ready: skipped or neutral alone is not a pass",
  () => {
    const sha = head();
    for (const [spec, bad] of [
      ["Lint:completed:success CI:completed:failure", "CI failure"],
      ["Lint:completed:success CI:completed:cancelled", "CI cancelled"],
      ["CI:completed:skipped", "CI skipped"],
      ["CI:completed:neutral", "CI neutral"],
    ]) {
      clearInbox();
      sh(`runs ${spec}`);
      expect(waitOn(sha), spec).toEqual(said(sha, "failed"));
      const ev = event();
      expect(ev.land.status, spec).toBe("failed");
      expect(ev.text, spec).toBe(
        `CI did not pass on feature at ${short(sha)} in repo (${bad}). Do not land it: the desk fixes it.`,
      );
    }
  },
  SLOW,
);

posixOnly(
  "a green commit the branch has moved past is not ready",
  () => {
    sh("runs CI:completed:success");
    const tested = head();
    sh("git commit -q --allow-empty -m later");
    expect(waitOn(tested)).toEqual(said(tested, "moved"));
    const ev = event();
    expect(ev.land.status).toBe("moved");
    expect(ev.text).toBe(
      `CI passed on feature at ${short(tested)} in repo, but the branch has moved on to ${short(head())}. Do not land it: the new commits need review and their own bercail land.`,
    );
  },
  SLOW,
);

posixOnly(
  "a run that a newer run of its workflow on the commit superseded does not decide; a cancelled run with nothing newer fails",
  () => {
    const sha = head();
    for (const spec of [
      "ready CI:completed:cancelled CI:completed:success",
      "timeout CI:completed:cancelled CI:in_progress:",
      "failed CI:completed:cancelled Lint:completed:success",
      "failed CI:completed:success CI:completed:failure",
    ]) {
      clearInbox();
      const [want = "", ...runs] = spec.split(" ");
      sh(`runs ${runs.join(" ")}`);
      expect(waitOn(sha), spec).toEqual(said(sha, want));
      expect(event().land.status, spec).toBe(want);
    }
    // The event names the run that decided, not the one it superseded.
    clearInbox();
    sh("runs CI:completed:cancelled CI:completed:success");
    waitOn(sha);
    expect(event().land.runs).toEqual([
      { name: "CI", conclusion: "success", url: "https://github.com/o/r/actions/runs/2" },
    ]);
  },
  SLOW,
);

posixOnly(
  "a run still going, none at all, or no list from gh when time is up times out, never ready",
  () => {
    const sha = head();
    for (const [spec, note] of [
      ["running", "CI still running"],
      ["none", "no CI run for it yet: is the branch pushed to origin, with its PR open?"],
      ["empty", "gh run list printed no list of runs"],
    ]) {
      clearInbox();
      sh(spec === "running" ? "runs CI:in_progress:" : "printf '[]\\n' >\"$RUNS\"");
      if (spec === "empty") {
        // gh api has no answer, and run list prints nothing.
        ghFrom(`  api*) exit 1 ;;\n  "run list"*) exit 0 ;;`);
      }
      expect(waitOn(sha), spec).toEqual(said(sha, "timeout"));
      const ev = event();
      expect(ev.land.status, spec).toBe("timeout");
      expect(ev.text, spec).toBe(
        `No CI result for feature at ${short(sha)} in repo after 0 minutes (${note}). Do not land it yet.`,
      );
    }
  },
  SLOW,
);

posixOnly(
  "in bercail's own direct repo, the wait reads the land ref's runs and ci.yml there, and its ready event carries the ref's delete whole",
  async () => {
    sh("gated; git commit -q --allow-empty -m change; runs CI:completed:success:ci.yml");
    const sha = head();
    const ref = `bercail-land/feature/${sha}`;
    expect(waitOn(sha, "--full", "feature")).toEqual(said(sha, "ready"));
    const pin = "--repo github.com/simoncrypta/bercail";
    expect(asked()).toEqual([
      "gh api --hostname github.com repos/simoncrypta/bercail/actions/runs?per_page=100",
      `gh api --hostname github.com repos/simoncrypta/bercail/commits/${sha}/check-suites?per_page=100`,
      `gh run list ${pin} --commit ${sha} --branch ${ref} --event push --json databaseId,attempt,workflowDatabaseId,name,status,conclusion,url --limit 50`,
      `gh run list ${pin} --workflow ci.yml --commit ${sha} --branch ${ref} --event push --json databaseId,attempt,headSha,headBranch,status,conclusion --limit 50`,
    ]);
    // The event, byte for byte but its time, in a file named after its id.
    const [name = ""] = events();
    const text = readFileSync(join(inbox, name), "utf8");
    const at = text.match(AT)?.[0] ?? "";
    expect(name).toBe(`land_${sha}_${at.replaceAll(":", "_")}_.json`);
    const main = physicalRepo();
    expect(text).toBe(
      `${JSON.stringify({
        source: "bercail",
        schema: "bercail.land/v1",
        kind: "land",
        sink: "shep",
        at,
        event_id: `land:${sha}:${at}`,
        land: {
          status: "ready",
          head: sha,
          branch: "feature",
          runs: [{ name: "CI", conclusion: "success", url: "https://github.com/o/r/actions/runs/1" }],
          delete: { dir: main, ref: `refs/heads/${ref}`, old: sha },
        },
        space: { repo: "repo", checkout_path: repo },
        desk: { issue: null, issue_title: null },
        text: `feature at ${short(sha)} in repo is ready to land: CI passed. Land that commit the way the repo policy says (straight to main: git push origin ${sha}:main), then delete its CI ref.`,
      })}\n`,
    );
    // The line Shep receives writes the delete whole, and the guard reads it as its leased delete of that ref.
    const line = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        "const { eventLine } = await import(process.argv[1]); console.log(eventLine(JSON.parse(process.argv[2])));",
        join(ROOT, "shep/pi/inbox.ts"),
        text,
      ],
      { encoding: "utf8" },
    ).stdout;
    const cmd = line.replace(/^.*alone in its message, which goes to a guard card: /s, "").replace(/ \[event .*$/s, "");
    expect(cmd).toBe(`git -C ${main} push --force-with-lease=refs/heads/${ref}:${sha} origin :refs/heads/${ref}`);
    const op = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'const g = await import(process.argv[1]); console.log(JSON.stringify(g.guardOperation(process.argv[2], "/", process.env.HOME)));',
        join(ROOT, "bstack/pi/extensions/guard.ts"),
        cmd,
      ],
      { encoding: "utf8" },
    ).stdout;
    expect(JSON.parse(op)).toEqual({
      kind: "push",
      dir: main,
      remote: "origin",
      refspecs: [],
      deletes: [{ ref: `refs/heads/${ref}`, old: sha }],
    });
  },
  SLOW,
);

posixOnly(
  "in bercail's own direct repo, only ci.yml passing on the land ref is ready: not the work branch's subset, another workflow, a run of another commit or branch, or ci.yml absent, queued or red",
  () => {
    sh("gated; git commit -q --allow-empty -m change");
    const sha = head();
    const ref = `bercail-land/feature/${sha}`;
    for (const spec of [
      "timeout CI:completed:success:ci.yml:feature",
      `timeout Deps:completed:success:deps.yml:${ref}`,
      `timeout CI:completed:success:other.yml:${ref}`,
      `timeout Deps:completed:success:deps.yml:${ref} CI:queued::ci.yml:${ref}`,
      `timeout CI:completed:success:ci.yml:${ref}:${ref}:${sh("git rev-parse HEAD^")}`,
      `timeout CI:completed:success:ci.yml:${ref}:feature:${sha}`,
      `failed Deps:completed:success:deps.yml:${ref} CI:completed:failure:ci.yml:${ref}`,
    ]) {
      clearInbox();
      const [want = "", ...runs] = spec.split(" ");
      sh(`runs ${runs.join(" ")}`);
      expect(waitOn(sha, "--full", "feature"), spec).toEqual(said(sha, want));
      expect(event().land.status, spec).toBe(want);
    }
    // A branch that moved past the green commit is moved, as on the branch wait.
    clearInbox();
    sh(`runs CI:completed:success:ci.yml:${ref}; git commit -q --allow-empty -m later`);
    expect(waitOn(sha, "--full", "feature")).toEqual(said(sha, "moved"));
  },
  SLOW,
);

posixOnly(
  "a run GitHub's filtered search misses is read from the latest runs, on the exact commit, ref and workflow only",
  () => {
    vi.stubEnv("UNINDEXED", "1");
    const old = head();
    sh("git commit -q --allow-empty -m change");
    let sha = head();
    const check = (specs: ReadonlyArray<string>, ...words: Array<string>) => {
      for (const spec of specs) {
        clearInbox();
        const [want = "", ...runs] = spec.split(" ");
        sh(`runs ${runs.join(" ")}`);
        expect(waitOn(sha, ...words), spec).toEqual(said(sha, want));
        expect(event().land.status, spec).toBe(want);
      }
    };
    check([
      `ready CI:completed:success::feature:feature:${sha}`,
      `failed CI:completed:success::feature:feature:${sha} CI:completed:failure::feature:feature:${sha}`,
      `timeout CI:completed:success::other:other:${sha}`,
      `timeout CI:completed:success::feature:feature:${old}`,
    ]);
    // bercail's own full wait: ci.yml on the land ref.
    sh("gated");
    sha = head();
    const ref = `bercail-land/feature/${sha}`;
    check(
      [
        `ready CI:completed:success:ci.yml:${ref}:${ref}:${sha}`,
        `failed CI:completed:success:ci.yml:${ref}:${ref}:${sha} CI:completed:failure:ci.yml:${ref}:${ref}:${sha}`,
        `timeout CI:completed:success:other.yml:${ref}:${ref}:${sha}`,
        `timeout CI:completed:success:ci.yml:${ref}:${ref}:${old}`,
        `timeout CI:completed:success:ci.yml:feature:feature:${sha}`,
      ],
      "--full",
      "feature",
    );
  },
  SLOW,
);

posixOnly(
  "the latest runs decide only when they hold every run of the commit, each as its check suite shows it",
  () => {
    vi.stubEnv("UNINDEXED", "1");
    sh("git commit -q --allow-empty -m change");
    let sha = head();
    const waitFor = (want: string, ...words: Array<string>) => {
      clearInbox();
      expect(waitOn(sha, ...words), want).toEqual(said(sha, want));
      expect(event().land.status).toBe(want);
    };
    const runs = (...specs: Array<string>) => sh(`runs ${specs.join(" ")}`);
    const edit = (filter: string) => sh(`jq '${filter}' "$RUNS" >"$RUNS.tmp" && mv "$RUNS.tmp" "$RUNS"`);
    // A red run, a green one of another workflow, then 99 of another branch: the latest 100 hold the green one only.
    runs(`A:completed:failure::feature:feature:${sha}`, `B:completed:success::feature:feature:${sha}`);
    sh("others 99 after");
    waitFor("timeout");
    // Behind 98 older runs, the latest 100 hold both.
    runs(`A:completed:failure::feature:feature:${sha}`, `B:completed:success::feature:feature:${sha}`);
    sh("others 98 before");
    waitFor("failed");
    runs(`A:completed:success::feature:feature:${sha}`, `B:completed:success::feature:feature:${sha}`);
    sh("others 98 before");
    waitFor("ready");
    // The filtered search still shows attempt 1 green; the latest runs show its attempt 2 red.
    vi.stubEnv("UNINDEXED", undefined);
    runs(`A:completed:failure::feature:feature:${sha}`);
    edit('.[0] += {attempt: 2, filtered: {attempt: 1, conclusion: "success"}}');
    waitFor("failed");
    // The latest runs still show attempt 1 green, and its suite, read after them, is red or running again:
    // the filtered search decides alone, and with nothing there, it is never ready.
    runs(`A:completed:success::feature:feature:${sha}`);
    edit('.[0] += {suite: {conclusion: "failure"}, filtered: {attempt: 2, conclusion: "failure"}}');
    waitFor("failed");
    vi.stubEnv("UNINDEXED", "1");
    waitFor("timeout");
    edit('.[0] += {suite: {status: "in_progress", conclusion: null}}');
    waitFor("timeout");
    // A red run whose suite says green is not made green.
    runs(`A:completed:failure::feature:feature:${sha}`);
    edit('.[0] += {suite: {conclusion: "success"}}');
    waitFor("timeout");
    // A red run on the branch, 99 on other branches, then a green one: the commit has more suites than one page shows.
    runs(
      `A:completed:failure::feature:feature:${sha}`,
      ...Array.from({ length: 99 }, (_, i) => `O${i + 1}:completed:success::b${i + 1}:b${i + 1}:${sha}`),
      `B:completed:success::feature:feature:${sha}`,
    );
    waitFor("timeout");
    // bercail's full wait: the filtered search shows only a green A, and the latest 100 a newer red A and a
    // green ci.yml, without the first A. Neither has them all, and ci.yml read alone does not make it ready.
    sh("gated");
    sha = head();
    const ref = `bercail-land/feature/${sha}`;
    runs(
      `A:completed:success:a.yml:${ref}:${ref}:${sha}`,
      `A:completed:failure:a.yml:${ref}:${ref}:${sha}`,
      `CI:completed:success:ci.yml:${ref}:${ref}:${sha}`,
    );
    sh("unlisted '.[1:]'; others 98 after");
    waitFor("timeout", "--full", "feature");
  },
  SLOW,
);

posixOnly(
  "in bercail's own direct repo, a wait without --full is refused, never an ordinary green; --full anywhere else is refused",
  () => {
    sh("gated; git commit -q --allow-empty -m change; runs CI:completed:success");
    const sha = head();
    waitRefused(
      waitOn(sha),
      `bercail land: ${repo} lands on its full CI run: wait with --full <branch>, as bercail land ${repo} starts it\n`,
    );
    for (const words of [["--full", "../x"], ["--full", "-x"], ["--full"]]) {
      waitRefused(waitOn(sha, ...words), "bercail land: --full takes the branch land committed on\n");
    }
    waitRefused(land("--full", "feature", repo), "bercail land: --full and --branch go with --wait SHA\n", 2);
    sh("git remote set-url origin https://github.com/acme/widgets.git");
    waitRefused(
      waitOn(sha, "--full", "feature"),
      `bercail land: --full is for bercail's own repo landing straight to its trunk on gh, and ${repo} is not that\n`,
    );
  },
  SLOW,
);

posixOnly(
  "a PR repo's CI that runs on pull_request only is seen, while push and pull_request runs both decide and other events do not",
  () => {
    const sha = head();
    const pr = ":::::pull_request";
    for (const spec of [
      `ready CI:completed:success${pr}`,
      `failed CI:completed:failure${pr} CI:completed:success`,
      `ready CI:completed:failure${pr} CI:completed:success${pr}`,
      "timeout CI:completed:success:::::workflow_dispatch",
    ]) {
      clearInbox();
      const [want = "", ...runs] = spec.split(" ");
      sh(`runs ${runs.join(" ")}`);
      expect(waitOn(sha), spec).toEqual(said(sha, want));
      expect(event().land.status, spec).toBe(want);
    }
    expect(event().text).toContain("is the branch pushed to origin, with its PR open?");
    // Newer runs of other events do not push a failed PR run out of the list.
    clearInbox();
    sh(
      `runs CI:completed:failure${pr} CI:completed:success ${"Dispatch:completed:success:::::workflow_dispatch ".repeat(49)}`,
    );
    expect(waitOn(sha)).toEqual(said(sha, "failed"));
  },
  SLOW,
);

posixOnly(
  "a direct repo's wait counts push runs only, never a pull_request run",
  () => {
    sh("direct; runs CI:completed:success:::::pull_request");
    const sha = head();
    expect(waitOn(sha)).toEqual(said(sha, "timeout"));
    expect(asked().at(-1)).toBe(
      `gh run list --commit ${sha} --branch feature --event push --json databaseId,attempt,workflowDatabaseId,name,status,conclusion,url --limit 50`,
    );
    expect(event().text).toContain("(no CI run for it yet: is the branch pushed to origin?)");
  },
  SLOW,
);

posixOnly(
  "a wait with --branch and --ci-branch reads CI on the named branch, and the moved check on the desk's branch",
  () => {
    sh("git commit -q --allow-empty -m change; runs CI:completed:success::feature-restacked");
    const sha = head();
    expect(waitOn(sha, "--branch", "feature", "--ci-branch", "feature-restacked")).toEqual(said(sha, "ready"));
    expect(logText()).toContain(`gh run list --commit ${sha} --branch feature-restacked --event push`);
    const ev = event();
    expect(ev.land).toEqual({
      status: "ready",
      head: sha,
      branch: "feature",
      runs: [{ name: "CI", conclusion: "success", url: "https://github.com/o/r/actions/runs/1" }],
    });
    // The moved check reads the desk's branch land named, not the named CI branch or HEAD.
    clearInbox();
    sh(`git checkout -qb elsewhere; git branch -f feature "$(git commit-tree -p ${sha} -m later ${sha}^{tree})"`);
    expect(waitOn(sha, "--branch", "feature", "--ci-branch", "feature-restacked")).toEqual(said(sha, "moved"));
    expect(event().land).toMatchObject({ status: "moved", branch: "feature" });
  },
  SLOW,
);

posixOnly(
  "a wait with --ci-branch on the trunk, in an Entire repo, or outside bercail-land/ on bercail's full wait is refused before gh is asked",
  () => {
    sh("git commit -q --allow-empty -m change; runs CI:completed:success");
    let sha = head();
    waitRefused(
      waitOn(sha, "--ci-branch", "main"),
      "bercail land: --ci-branch main is the trunk: pushing the commit there lands it before its CI; no wait started\n",
    );
    sh("git remote add origin entire://aws-us-east-2.entire.io/et/acme/widgets");
    waitRefused(
      waitOn(sha, "--ci-branch", "elsewhere"),
      "bercail land: --ci-branch is for a CI wait, and an Entire repo's trail gates decide; no wait started\n",
    );
    sh("git remote remove origin; gated");
    sha = head();
    waitRefused(
      waitOn(sha, "--full", "feature", "--ci-branch", "feature-restacked"),
      "bercail land: --ci-branch feature-restacked is not under bercail-land/, where the full CI runs; no wait started\n",
    );
    expect(logText(), "hc or gh ran").toBe("");
  },
  SLOW,
);

posixOnly(
  "a desk running land --wait is refused, and nothing is waited on",
  () => {
    const sha = head();
    for (const role of ["", "autopilot", "judge", "shep-bg"]) {
      vi.stubEnv("BERCAIL_ROLE", role);
      waitRefused(
        waitOn(sha),
        "bercail land: landing is Shep's (BERCAIL_ROLE=shep): a desk stages its change and finishes with /validate, and Shep lands it\n",
      );
    }
    expect(logText(), "hc or gh ran").toBe("");
  },
  SLOW,
);

posixOnly(
  "where git cannot read origin's push URL, the wait is refused, never a branch wait",
  () => {
    sh("gated");
    writeFileSync(
      join(dir, "bin/git"),
      '#!/usr/bin/env bash\n[[ "$*" != *"remote get-url --push"* ]] || { echo "fatal: bad config line 9" >&2; exit 128; }\nexec /usr/bin/git "$@"\n',
      { mode: 0o755 },
    );
    waitRefused(
      waitOn(head(), "--full", "feature"),
      `bercail land: git could not read origin's push URL in ${repo} (fatal: bad config line 9); no wait started\n`,
    );
    expect(logText(), "hc or gh ran").toBe("");
  },
  SLOW,
);

// The gh stand-in moved aside, once, for a gh that wraps it.
const wrapGh = (script: string) => {
  if (!existsSync(join(dir, "gh.real"))) {
    writeFileSync(join(dir, "gh.real"), readFileSync(join(dir, "bin/gh")), { mode: 0o755 });
  }
  writeFileSync(join(dir, "bin/gh"), `#!/usr/bin/env bash\nREAL=${JSON.stringify(join(dir, "gh.real"))}\n${script}`, {
    mode: 0o755,
  });
};

posixOnly(
  "a gh run list that a signal ends reads as a failed list: the wait goes on, and times out with gh's words",
  () => {
    const sha = head();
    for (const signal of ["TERM", "INT"]) {
      clearInbox();
      wrapGh(
        `[[ "$1 $2" != "run list" ]] || { printf 'gh: cut short\\n' >&2; kill -${signal} "$$"; }\nexec "$REAL" "$@"\n`,
      );
      sh("runs CI:completed:success");
      expect(waitOn(sha), signal).toEqual(said(sha, "timeout"));
      expect(event().text, signal).toBe(
        `No CI result for feature at ${short(sha)} in repo after 0 minutes (gh run list failed: gh: cut short). Do not land it yet.`,
      );
    }
  },
  SLOW,
);

posixOnly(
  "a gh api that a signal ends after its answer gives no latest runs: GitHub's filtered search decides",
  () => {
    vi.stubEnv("UNINDEXED", "1");
    sh("git commit -q --allow-empty -m change");
    const sha = head();
    sh(`runs CI:completed:success::feature:feature:${sha}`);
    expect(waitOn(sha)).toEqual(said(sha, "ready"));
    clearInbox();
    wrapGh('[[ "$1" != api ]] || { "$REAL" "$@"; kill -TERM "$$"; }\nexec "$REAL" "$@"\n');
    // The filtered search has nothing yet: the run the latest list shows does not count.
    expect(waitOn(sha)).toEqual(said(sha, "timeout"));
  },
  SLOW,
);

posixOnly(
  "a gh whose answer misses its last line break is read whole; one that misses its last line is no list",
  () => {
    const sha = head();
    sh("runs CI:completed:success");
    wrapGh(`[[ "$1 $2" != "run list" ]] || { printf '%s' "$("$REAL" "$@")"; exit; }\nexec "$REAL" "$@"\n`);
    expect(waitOn(sha)).toEqual(said(sha, "ready"));
    clearInbox();
    wrapGh(`[[ "$1 $2" != "run list" ]] || { "$REAL" "$@" | jq . | head -n -1; exit; }\nexec "$REAL" "$@"\n`);
    expect(waitOn(sha)).toEqual(said(sha, "timeout"));
    expect(event().text).toContain("(gh run list printed no list of runs)");
  },
  SLOW,
);

// gh answering from files in the test's folder, by its words: api's runs and
// suites, run list (and ci.yml's), workflow list. Each case is a shell line.
const ghFrom = (cases: string) =>
  wrapGh(`printf 'gh %s\\n' "$*" >>"$LOG"\ncd ${JSON.stringify(dir)}\ncase "$*" in\n${cases}\nesac\nexit 1\n`);
// A direct repo's commit, whose one push run of workflow 5 GitHub's latest runs
// show as RUN (red: run 7, suite 1) and its filtered search as an older green run 6.
const staleGreen = (sha: string) => {
  const run = {
    id: 7,
    run_attempt: 1,
    workflow_id: 5,
    name: "CI",
    html_url: "u7",
    head_sha: sha,
    head_branch: "feature",
  };
  writeFileSync(
    join(dir, "api"),
    `${JSON.stringify({ workflow_runs: [{ ...run, event: "push", status: "completed", conclusion: "failure", check_suite_id: 1 }] })}\n`,
  );
  writeFileSync(
    join(dir, "suites"),
    '{"total_count":1,"check_suites":[{"id":1,"app":{"slug":"github-actions"},"head_branch":"feature","status":"completed","conclusion":"failure"}]}\n',
  );
  writeFileSync(
    join(dir, "list"),
    '[{"databaseId":6,"attempt":1,"workflowDatabaseId":5,"name":"CI","status":"completed","conclusion":"success","url":"u6"}]\n',
  );
};

posixOnly(
  "a gh api answer that a helper writes after gh exits is read to its end: its newer red run fails the commit, never the filtered search's older green one",
  () => {
    sh("direct");
    const sha = head();
    staleGreen(sha);
    ghFrom(`  *actions/runs*) (sleep .25; cat api) & exit 0 ;;
  *check-suites*) exec cat suites ;;
  "run list"*) exec cat list ;;`);
    expect(waitOn(sha)).toEqual(said(sha, "failed"));
    expect(event().land.runs).toEqual([{ name: "CI", conclusion: "failure", url: "u7" }]);
    expect(asked().map((line) => line.split(" ")[1])).toEqual(["api", "api"]);
  },
  SLOW,
);

posixOnly(
  "a filtered gh run list whose helper adds a second answer after gh exits is no list: the wait times out, never ready",
  () => {
    sh("direct; runs CI:completed:success");
    const sha = head();
    wrapGh(
      `[[ "$1 $2" != "run list" ]] || { "$REAL" "$@"; (sleep .25; printf '[]\\n') & exit 0; }\nexec "$REAL" "$@"\n`,
    );
    expect(waitOn(sha)).toEqual(said(sha, "timeout"));
    expect(event().text).toBe(
      `No CI result for feature at ${short(sha)} in repo after 0 minutes (gh run list printed no list of runs). Do not land it yet.`,
    );
  },
  SLOW,
);

posixOnly(
  "a gh run list that writes to stderr in the middle of its list on success is not ready: bash's 2>&1 read it mixed, the port reads no list",
  () => {
    sh("direct");
    const sha = head();
    ghFrom(`  api*) exit 1 ;;
  "run list"*) printf '[{"name":"CI","status":"completed","conclusion":"'; printf ' ' >&2; printf 'success"}]\\n'; exit 0 ;;`);
    // bash read the conclusion " success", which is no pass.
    expect(waitOn(sha)).toEqual(said(sha, VIA_BASH ? "failed" : "timeout"));
    if (!VIA_BASH) {
      expect(event().text).toContain("(gh run list printed no list of runs)");
    }
  },
  SLOW,
);

posixOnly(
  "a run id that a double cannot hold, or a whole number written 1.0, is never ready: jq tells them apart, the port reads no verdict",
  () => {
    sh("direct");
    const sha = head();
    const listed = (runs: string) => {
      clearInbox();
      writeFileSync(join(dir, "list"), runs);
      ghFrom(`  api*) exit 1 ;;\n  "run list"*) exec cat list ;;`);
    };
    const red = '"name":"CI","status":"completed","conclusion":"failure"';
    const green = '"name":"CI","status":"completed","conclusion":"success"';
    // One workflow's newer red run, then an older green one that a double reads as the same id.
    listed(
      `[{"databaseId":9007199254740993,"attempt":1,"workflowDatabaseId":5,${red}},{"databaseId":9007199254740992,"attempt":1,"workflowDatabaseId":5,${green}}]\n`,
    );
    expect(waitOn(sha), "run ids").toEqual(said(sha, VIA_BASH ? "failed" : "timeout"));
    if (!VIA_BASH) {
      expect(event().text).toContain("(gh run list gave an id that is a list, an object or an inexact number)");
    }
    // Two workflows a double reads as one.
    listed(
      `[{"databaseId":1,"attempt":1,"workflowDatabaseId":9007199254740993,${red}},{"databaseId":2,"attempt":1,"workflowDatabaseId":9007199254740992,${green}}]\n`,
    );
    expect(waitOn(sha), "workflow ids").toEqual(said(sha, VIA_BASH ? "failed" : "timeout"));
    // The latest runs' green run 7 in suite 1, the suite listed as 1.0: jq's tostring keeps "1.0", so bash read
    // the filtered search's red run instead.
    clearInbox();
    staleGreen(sha);
    sh(
      `sed -i 's/"failure"/"success"/' "${dir}/api"; sed -i 's/"id":1,/"id":1.0,/; s/"failure"/"success"/' "${dir}/suites"`,
    );
    sh(`sed -i 's/"success"/"failure"/' "${dir}/list"`);
    ghFrom(`  *actions/runs*) exec cat api ;;
  *check-suites*) exec cat suites ;;
  "run list"*) exec cat list ;;`);
    expect(waitOn(sha), "suite id").toEqual(said(sha, VIA_BASH ? "failed" : "timeout"));
    if (!VIA_BASH) {
      expect(event().text).toContain("(gh api gave an id that is a list, an object or an inexact number)");
    }
  },
  SLOW,
);

// gh answering api, the suites and run list from staleGreen's files.
const fromFiles = () =>
  ghFrom(`  *actions/runs*) exec cat api ;;
  *check-suites*) exec cat suites ;;
  "run list"*) exec cat list ;;`);
// FILE in the test's folder, rewritten by EDIT.
const edit = (file: string, change: (text: string) => string) =>
  writeFileSync(join(dir, file), change(readFileSync(join(dir, file), "utf8")));

posixOnly(
  "a gh api answer that is not one JSON document gives no verdict: the filtered search's older green run never decides",
  () => {
    sh("direct");
    const sha = head();
    fromFiles();
    for (const [label, change] of [
      ["a second document after the suites", () => edit("suites", (text) => `${text}\n{}\n`)],
      ["a second document after the runs", () => edit("api", (text) => `${text}\n{}\n`)],
      ["nothing", () => writeFileSync(join(dir, "suites"), "")],
      [
        "run id 7.0, then a second document after the suites",
        () => {
          edit("api", (text) => text.replace('"id":7,', '"id":7.0,'));
          edit("suites", (text) => `${text}\n{}\n`);
        },
      ],
    ] as const) {
      clearInbox();
      clearLog();
      staleGreen(sha);
      change();
      expect(waitOn(sha), label).toEqual(said(sha, "timeout"));
      expect(
        asked().filter((line) => !line.startsWith("gh api ")),
        `${label}: the filtered search was asked`,
      ).toEqual([]);
      if (!label.startsWith("run id")) {
        expect(event().text, label).toContain("(gh api's answer could not be read whole)");
      }
    }
  },
  SLOW,
);

posixOnly(
  "a gh api answer nested deeper than the port reads gives no verdict there, never the filtered search's green: bash reads its red run",
  () => {
    sh("direct");
    const sha = head();
    fromFiles();
    const deep = `"unused":${"[".repeat(3200)}0${"]".repeat(3200)},`;
    // After the first { of the run, then of the suites document.
    for (const [label, file, at] of [
      ["on the run", "api", "[{"],
      ["on the suites", "suites", "{"],
    ] as const) {
      clearInbox();
      clearLog();
      staleGreen(sha);
      edit(file, (text) => text.replace(at, `${at}${deep}`));
      expect(waitOn(sha), label).toEqual(said(sha, VIA_BASH ? "failed" : "timeout"));
      expect(
        asked().filter((line) => !line.startsWith("gh api ")),
        `${label}: the filtered search was asked`,
      ).toEqual([]);
    }
  },
  SLOW,
);

posixOnly(
  "a gh api pair read whole that does not hold every run of the commit leaves the filtered search to decide",
  () => {
    sh("direct");
    const sha = head();
    fromFiles();
    for (const want of ["ready", "failed"]) {
      clearInbox();
      staleGreen(sha);
      edit("suites", (text) => text.replace('"total_count":1', '"total_count":2'));
      if (want === "failed") {
        edit("list", (text) => text.replace('"success"', '"failure"'));
      }
      expect(waitOn(sha), want).toEqual(said(sha, want));
      expect(event().land.runs, want).toEqual([
        { name: "CI", conclusion: want === "ready" ? "success" : "failure", url: "u6" },
      ]);
    }
  },
  SLOW,
);

posixOnly(
  "an id that is a list or an object is never ready: jq compares its text, the port reads no verdict",
  () => {
    sh("direct");
    const sha = head();
    const red = '"name":"CI","status":"completed","conclusion":"failure"';
    const green = '"name":"CI","status":"completed","conclusion":"success"';
    // One workflow's newer red run, then an older green one, their ids lists a double reads as the same.
    clearInbox();
    writeFileSync(
      join(dir, "list"),
      `[{"databaseId":[9007199254740993],"attempt":1,"workflowDatabaseId":5,${red}},{"databaseId":[9007199254740992],"attempt":1,"workflowDatabaseId":5,${green}}]\n`,
    );
    ghFrom(`  api*) exit 1 ;;\n  "run list"*) exec cat list ;;`);
    expect(waitOn(sha), "run ids").toEqual(said(sha, VIA_BASH ? "failed" : "timeout"));
    if (!VIA_BASH) {
      expect(event().text).toContain("(gh run list gave an id that is a list, an object or an inexact number)");
    }
    // The latest runs' green run 7, its suite id and the suite's own the same list or object to the port only:
    // jq's tostring tells them apart, so bash read the filtered search's red run.
    fromFiles();
    for (const [label, run, suite] of [
      ["lists", "[1]", "[1.0]"],
      ["objects", '{"2":2,"1":1}', '{"1":1,"2":2}'],
    ] as const) {
      clearInbox();
      staleGreen(sha);
      edit("api", (text) =>
        text.replace('"failure"', '"success"').replace('"check_suite_id":1', `"check_suite_id":${run}`),
      );
      edit("suites", (text) => text.replace('"failure"', '"success"').replace('"id":1,', `"id":${suite},`));
      edit("list", (text) => text.replace('"success"', '"failure"'));
      expect(waitOn(sha), label).toEqual(said(sha, VIA_BASH ? "failed" : "timeout"));
      if (!VIA_BASH) {
        expect(event().text, label).toContain("(gh api gave an id that is a list, an object or an inexact number)");
      }
    }
  },
  SLOW,
);

posixOnly(
  "gh output that is not UTF-8 is never ready: jq and a decoder replace bad bytes differently, so the port reads no answer",
  () => {
    sh("direct");
    const sha = head();
    // A red run of a workflow whose id holds the bytes ed a0 80, then a green one whose id is three U+FFFD.
    clearInbox();
    writeFileSync(
      join(dir, "list"),
      Buffer.concat([
        Buffer.from('[{"databaseId":6,"attempt":1,"workflowDatabaseId":"'),
        Buffer.from([0xed, 0xa0, 0x80]),
        Buffer.from(
          '","name":"CI","status":"completed","conclusion":"failure"},{"databaseId":6,"attempt":1,"workflowDatabaseId":"���","name":"CI","status":"completed","conclusion":"success"}]\n',
        ),
      ]),
    );
    ghFrom(`  api*) exit 1 ;;\n  "run list"*) exec cat list ;;`);
    expect(waitOn(sha), "run list").toEqual(said(sha, VIA_BASH ? "failed" : "timeout"));
    if (!VIA_BASH) {
      expect(event().text).toContain("(gh run list printed no list of runs)");
    }
    // The latest runs' red run named with those bytes: bash reads it, the port reads no answer, never the green list.
    clearInbox();
    staleGreen(sha);
    const api = readFileSync(join(dir, "api"), "utf8").split('"CI"');
    writeFileSync(
      join(dir, "api"),
      Buffer.concat([Buffer.from(`${api[0]}"C`), Buffer.from([0xed, 0xa0, 0x80]), Buffer.from(`"${api[1]}`)]),
    );
    fromFiles();
    expect(waitOn(sha), "api").toEqual(said(sha, VIA_BASH ? "failed" : "timeout"));
    if (!VIA_BASH) {
      expect(event().text).toContain("(gh api's answer could not be read whole)");
    }
  },
  SLOW,
);

posixOnly(
  "runs or suites that gh api gives as an object, not a list, give the port no verdict: jq takes their input order, a JS object its own",
  () => {
    sh("direct");
    const sha = head();
    fromFiles();
    staleGreen(sha);
    // staleGreen's red run 7 in its red suite 1; a copy of it that passed in suite 2; suite 1 green, or suite 2.
    const run = JSON.parse(readFileSync(join(dir, "api"), "utf8")).workflow_runs[0];
    const suite = JSON.parse(readFileSync(join(dir, "suites"), "utf8")).check_suites[0];
    const red = JSON.stringify(run);
    const passed = JSON.stringify({ ...run, conclusion: "success", check_suite_id: 2 });
    const green = (id: number) => JSON.stringify({ ...suite, id, conclusion: "success" });
    // Written as text, so the keys keep this order: jq reads 2 before 1, a JS object 1 before 2.
    for (const [label, api, suites, what] of [
      [
        "runs keyed 2, 1",
        `{"workflow_runs":{"2":${passed},"1":${red}}}\n`,
        `{"total_count":2,"check_suites":[${JSON.stringify(suite)},${green(2)}]}\n`,
        "workflow_runs",
      ],
      [
        "suites keyed 2, 1",
        `{"workflow_runs":[${red}]}\n`,
        `{"total_count":2,"check_suites":{"2":${green(1)},"1":${JSON.stringify(suite)}}}\n`,
        "check_suites",
      ],
    ] as const) {
      clearInbox();
      clearLog();
      writeFileSync(join(dir, "api"), api);
      writeFileSync(join(dir, "suites"), suites);
      expect(waitOn(sha), label).toEqual(said(sha, VIA_BASH ? "failed" : "timeout"));
      if (!VIA_BASH) {
        expect(event().text, label).toContain(`(gh api gave ${what} as an object, not a list)`);
        expect(
          asked().filter((line) => !line.startsWith("gh api ")),
          `${label}: the filtered search was asked`,
        ).toEqual([]);
      }
    }
  },
  SLOW,
);

posixOnly(
  "a run's name or the handoff's title nested 2,300 deep reaches Shep's event as bash writes it, and the verdict is said with it",
  () => {
    sh("direct");
    const sha = head();
    const deep = (n: number) => `${'{"a":'.repeat(n)}0${"}".repeat(n)}`;
    const name = deep(2300);
    const inboxText = () => readFileSync(join(inbox, events()[0] ?? ""), "utf8");
    ghFrom(`  api*) exit 1 ;;\n  "run list"*) exec cat list ;;`);
    for (const [want, conclusion] of [
      ["ready", "success"],
      ["failed", "failure"],
    ] as const) {
      clearInbox();
      writeFileSync(
        join(dir, "list"),
        `[{"databaseId":6,"attempt":1,"workflowDatabaseId":5,"name":${name},"status":"completed","conclusion":"${conclusion}","url":"u6"}]\n`,
      );
      expect(waitOn(sha), want).toEqual(said(sha, want));
      expect(inboxText(), want).toContain(`"runs":[{"name":${name},"conclusion":"${conclusion}","url":"u6"}]`);
      if (want === "failed") {
        expect(event().text).toContain(`(${name} failure). Do not land it`);
      }
    }
    // A green run, and the desk's handoff titled with an object 2,100 deep.
    clearInbox();
    edit("list", (text) => text.replace(name, '"CI"').replace('"failure"', '"success"'));
    writeFileSync(join(dir, "tmp/title"), deep(2100));
    sh(`mkdir -p "$XDG_STATE_HOME/bercail"
printf '{"path":%s,"issue":"job-1","issue_title":%s}\\n' "$(jq -n --arg p "$PWD" '$p')" "$(cat "$TMPDIR/title")" >"$XDG_STATE_HOME/bercail/handoffs.jsonl"`);
    expect(waitOn(sha), "title").toEqual(said(sha, "ready"));
    expect(inboxText(), "title").toContain(`"desk":{"issue":"job-1","issue_title":${deep(2100)}}`);
  },
  SLOW,
);

posixOnly(
  "a filtered gh run list, ci.yml's run list or gh workflow list followed by a second document is no list: never ready",
  () => {
    // gh's answer to WORDS, then DOC.
    const then = (words: string, doc: string) =>
      wrapGh(`if [[ "$*" == ${words} ]]; then "$REAL" "$@"; printf '%s\\n' '${doc}'; exit 0; fi\nexec "$REAL" "$@"\n`);
    sh("direct; runs CI:completed:success");
    let sha = head();
    for (const doc of ["{}", '{"workflow_runs":[{"conclusion":"failure"}]}']) {
      clearInbox();
      then('"run list"*', doc);
      expect(waitOn(sha), doc).toEqual(said(sha, "timeout"));
      expect(event().text, doc).toContain("(gh run list printed no list of runs)");
    }
    // bercail's full wait: ci.yml's id from gh workflow list, for the latest runs; ci.yml's own runs, for the filtered search's.
    sh("gated; git commit -q --allow-empty -m change");
    sha = head();
    const ref = `bercail-land/feature/${sha}`;
    for (const [runs, words] of [
      [`CI:completed:success:ci.yml:${ref}:${ref}:${sha}`, '"workflow list"*'],
      [`CI:completed:success:ci.yml:${ref}`, '*"--workflow ci.yml"*'],
    ] as const) {
      clearInbox();
      sh(`runs ${runs}`);
      then(words, "{}");
      expect(waitOn(sha, "--full", "feature"), words).toEqual(said(sha, "timeout"));
      expect(event().text, words).toContain("(gh run list --workflow ci.yml printed no list of runs)");
    }
  },
  SLOW,
);

posixOnly(
  "a raw NUL in gh's answer is no answer, never dropped into a pass; an escaped \\u0000 is read, and fails",
  () => {
    sh("direct");
    const sha = head();
    // The latest runs' run and suite say suc NUL cess; the filtered search says failure.
    for (const [label, conclusion, want] of [
      ["raw", "suc\0cess", "timeout"],
      ["escaped", String.raw`suc\u0000cess`, "failed"],
    ] as const) {
      clearInbox();
      clearLog();
      staleGreen(sha);
      edit("api", (text) => text.replace('"failure"', `"${conclusion}"`));
      edit("suites", (text) => text.replace('"failure"', `"${conclusion}"`));
      edit("list", (text) => text.replace('"success"', '"failure"'));
      fromFiles();
      expect(waitOn(sha), `api, ${label}`).toEqual(said(sha, want));
      expect(
        asked().filter((line) => !line.startsWith("gh api ")),
        `api, ${label}: the filtered search was asked`,
      ).toEqual([]);
      if (want === "timeout") {
        expect(event().text, label).toContain("(gh api's answer could not be read whole)");
      }
    }
    // No latest runs: the filtered search's own conclusion, or a NUL alone on its stderr.
    for (const [label, conclusion, stderr, want] of [
      ["raw", "suc\0cess", ":", "timeout"],
      ["escaped", String.raw`suc\u0000cess`, ":", "failed"],
      ["a NUL on stderr", "success", String.raw`printf '\0' >&2`, "timeout"],
    ] as const) {
      clearInbox();
      staleGreen(sha);
      edit("list", (text) => text.replace('"success"', `"${conclusion}"`));
      ghFrom(`  api*) exit 1 ;;\n  "run list"*) cat list; ${stderr}; exit 0 ;;`);
      expect(waitOn(sha), `run list, ${label}`).toEqual(said(sha, want));
      if (want === "timeout") {
        expect(event().text, label).toContain("(gh run list printed no list of runs)");
      }
    }
  },
  SLOW,
);

posixOnly(
  "BERCAIL_LAND_POLL takes what sleep takes: 1e0, or signed, spaced and with a suffix, polls again; a negative one stops with no event",
  () => {
    const sha = head();
    // Time enough for any poll: the first poll finds CI running and turns it green, the second finds it green.
    vi.stubEnv("BERCAIL_LAND_TIMEOUT", "30");
    wrapGh(`if [[ "$1 $2" == "run list" && ! -e "$RUNS.polled" ]]; then
  "$REAL" "$@"; : >"$RUNS.polled"
  jq '.[0].status = "completed" | .[0].conclusion = "success"' "$RUNS" >"$RUNS.tmp" && mv "$RUNS.tmp" "$RUNS"
  exit 0
fi
exec "$REAL" "$@"
`);
    const polls = () =>
      asked().filter((line) => line.startsWith("gh run list") && line.includes("--event push")).length;
    for (const [poll, want] of [
      ["1e0", 2],
      [" +1e0s", 2],
      ["-1", 1],
    ] as const) {
      clearInbox();
      clearLog();
      rmSync(`${process.env.RUNS}.polled`, { force: true });
      sh("runs CI:in_progress:");
      vi.stubEnv("BERCAIL_LAND_POLL", poll);
      const ran = waitOn(sha);
      expect(polls(), `${poll}: polls`).toBe(want);
      if (want === 2) {
        expect(ran, poll).toEqual(said(sha, "ready"));
        expect(event().land.status, poll).toBe("ready");
      } else {
        expect(ran.status, ran.stderr).toBe(1);
        expect(ran.stdout, poll).toBe("");
        expect(events(), `${poll}: an event`).toEqual([]);
      }
    }
  },
  SLOW,
);

posixOnly(
  "in bercail's own direct repo, green CI whose ci.yml check then fails with gh times out with gh's words",
  () => {
    sh("gated; git commit -q --allow-empty -m change");
    const sha = head();
    const ref = `bercail-land/feature/${sha}`;
    const failing = (words: string) =>
      wrapGh(`[[ "$*" != ${words}* ]] || { printf 'HTTP 502\\nretry later\\n' >&2; exit 1; }\nexec "$REAL" "$@"\n`);
    // The latest runs hold the commit's green run: gh workflow list finds ci.yml's id.
    sh(`runs CI:completed:success:ci.yml:${ref}:${ref}:${sha}`);
    failing('"workflow list"');
    expect(waitOn(sha, "--full", "feature")).toEqual(said(sha, "timeout"));
    expect(event().text).toContain("(gh workflow list failed: HTTP 502 retry later)");
    // The filtered search's green run: gh run list --workflow ci.yml reads ci.yml's run.
    clearInbox();
    sh(`runs CI:completed:success:ci.yml:${ref}`);
    failing('"run list --repo github.com/simoncrypta/bercail --workflow"');
    expect(waitOn(sha, "--full", "feature")).toEqual(said(sha, "timeout"));
    expect(event().text).toContain("(gh run list --workflow ci.yml failed: HTTP 502 retry later)");
  },
  SLOW,
);

posixOnly(
  "with no Shep inbox the wait says so, with the whole event, and fails",
  () => {
    const sha = head();
    sh("runs CI:completed:success");
    rmSync(inbox, { recursive: true });
    const ran = waitOn(sha);
    const at = ran.stderr.match(AT)?.[0] ?? "";
    const event = {
      source: "bercail",
      schema: "bercail.land/v1",
      kind: "land",
      sink: "shep",
      at,
      event_id: `land:${sha}:${at}`,
      land: {
        status: "ready",
        head: sha,
        branch: "feature",
        runs: [{ name: "CI", conclusion: "success", url: "https://github.com/o/r/actions/runs/1" }],
      },
      space: { repo: "repo", checkout_path: repo },
      desk: { issue: null, issue_title: null },
      text: `feature at ${short(sha)} in repo is ready to land: CI passed. Land that commit the way the repo policy says (straight to main: git push origin ${sha}:main).`,
    };
    expect(ran).toEqual({
      stdout: `CI on ${short(sha)}: ready\n`,
      stderr: `bercail land: no Shep inbox in ${state()}/bercail/shep: start Shep once; the event was: ${JSON.stringify(event)}\n`,
      status: 1,
    });
  },
  SLOW,
);

posixOnly(
  "the event names the desk's job from its last handoff record, as the follower does",
  () => {
    const sha = head();
    sh(`runs CI:completed:failure
mkdir -p "$XDG_STATE_HOME/bercail"
{ jq -nc --arg p "$PWD" '{path: $p, issue: "old-1", issue_title: "Old"}'
  jq -nc '{path: "/elsewhere", issue: "other-1"}'
  jq -nc --arg p "$PWD" '{path: $p, issue: "job-1", issue_title: "Fix the thing", stage: "bstack"}'
} >"$XDG_STATE_HOME/bercail/handoffs.jsonl"
mkdir -p .bercail; printf '{"status":"done"} {"status":"again"}\\n' >.bercail/handoff-result.json`);
    expect(waitOn(sha)).toEqual(said(sha, "failed"));
    expect(event().desk).toEqual({ issue: "job-1", issue_title: "Fix the thing" });
  },
  SLOW,
);

it.skipIf(process.platform === "win32" || VIA_BASH)(
  "bin/bercail runs land --wait compiled, which takes BERCAIL_LAND_TIMEOUT as whole seconds only",
  () => {
    sh("runs CI:completed:success");
    const sha = head();
    vi.stubEnv("BERCAIL_LAND_TIMEOUT", "7200s");
    const ran = spawnSync(join(ROOT, "bin/bercail"), ["land", "--wait", sha, repo], {
      cwd: repo,
      env: process.env,
      encoding: "utf8",
    });
    waitRefused(
      { stdout: ran.stdout, stderr: ran.stderr, status: ran.status ?? -1 },
      "bercail land: BERCAIL_LAND_TIMEOUT=7200s is not a whole number of seconds; no wait started\n",
    );
  },
  SLOW,
);

// land --wait SHA REPO as landInGroup runs land: its own session's leader, SIGINT at its default.
const waitInGroup = (sha: string): Ran => {
  const env = { ...process.env, BERCAIL_ROOT: ROOT, BERCAIL_SELF: self() };
  const words = VIA_BASH
    ? [join(dir, "bercail-bash"), "land", "--wait", sha, repo]
    : [process.execPath, join(ROOT, "src/main.ts"), "land", "--", "--wait", sha, repo];
  const ran = spawnSync("env", ["--default-signal=INT", setsid ?? "setsid", "--wait", ...words], {
    cwd: repo,
    env,
    encoding: "utf8",
  });
  const signal = ran.signal === null ? undefined : constants.signals[ran.signal];
  return { stdout: ran.stdout, stderr: ran.stderr, status: signal === undefined ? (ran.status ?? -1) : 128 + signal };
};
// In gh, as a Ctrl-C does: SIGINT to the wait's own group, the session its parent leads, after DELAY
// seconds, from a process in a session of its own, which gh waits for: no end of gh's group reaches it.
// bash's kill, not sh's: dash, Ubuntu's sh, takes the -- after -INT for a pid and sends nothing.
const ctrlC = (delay: number) =>
  `sid=$(cut -d' ' -f6 /proc/$PPID/stat); rm -f "$RUNS.killer"
setsid bash -c 'echo "$$ $2" >"$1.killer"; sleep ${delay}; kill -INT -- "-$2"' bash "$RUNS" "$sid" </dev/null >/dev/null 2>&1 &
while ! test -s "$RUNS.killer"; do sleep 0.01; done`;
const greenRuns = `jq '.[0].status = "completed" | .[0].conclusion = "success"' "$RUNS" >"$RUNS.tmp" && mv "$RUNS.tmp" "$RUNS"`;

inSession(
  "a Ctrl-C to the wait between polls ends it with 130 and writes no event, though CI passed since",
  () => {
    vi.stubEnv("BERCAIL_LAND_POLL", "30");
    vi.stubEnv("BERCAIL_LAND_TIMEOUT", "600");
    const sha = head();
    sh("runs CI:in_progress:");
    // gh answers its first list as running, turns the run green, and a second later the Ctrl-C comes, in the poll's sleep.
    wrapGh(`if [[ "$1 $2" == "run list" && ! -e "$RUNS.polled" ]]; then
  "$REAL" "$@"; : >"$RUNS.polled"; ${greenRuns}; ${ctrlC(1)}
  exit 0
fi
exec "$REAL" "$@"
`);
    const t0 = Date.now();
    expect(waitInGroup(sha)).toEqual({ stdout: "", stderr: "", status: 130 });
    expect(Date.now() - t0, "the sleep was cut short").toBeLessThan(20_000);
    expect(events(), "an event").toEqual([]);
  },
  SLOW,
);

inSession(
  "a Ctrl-C to the wait while gh lists its runs ends it with 130 and writes no event",
  () => {
    const sha = head();
    sh("runs CI:completed:success");
    // gh answers ready, but a second after the Ctrl-C reached the wait.
    wrapGh(`[[ "$1 $2" != "run list" ]] || { ${ctrlC(0)}; sleep 1; }\nexec "$REAL" "$@"\n`);
    const ran = waitInGroup(sha);
    expect(ran, "stopped by the interrupt").toEqual({ stdout: "", stderr: "", status: 130 });
    expect(events(), "an event").toEqual([]);
  },
  SLOW,
);
