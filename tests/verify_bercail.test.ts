// verify-bercail's run.sh and github.sh: a desk runs only what its change needs
// here, and gets the whole suite from GitHub for its staged tree.
import { it, type TestContext, vi } from "vite-plus/test";
import { BATS_RUN } from "./bats_run.ts";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture(ctx: TestContext) {
  const { dir, env, need, source } = shellChild();
  need(ctx, "git", "jq");
  env.BATS_TEST_TMPDIR = dir;
  const { direct } = await source(String.raw`{
fail() { printf 'FAIL: %s\n' "$*" >&2; return 1; }
run() { ${BATS_RUN}; }

setup() {
  tree="$BATS_TEST_TMPDIR/tree"
  skill="$tree/.agents/skills/verify-bercail"
  mkdir -p "$skill" "$tree/lib" "$tree/tests"
  cp "$ROOT/.agents/skills/verify-bercail/run.sh" "$ROOT/.agents/skills/verify-bercail/github.sh" "$skill/"
  cp "$ROOT/lib/slots.sh" "$ROOT/lib/toml.sh" "$tree/lib/"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
}

# A repo on a branch with one commit.
repo_on_branch() {
  git init -q -b feature "$tree"
  git -C "$tree" config user.name t
  git -C "$tree" config user.email t@example.com
  git -C "$tree" add -A
  git -C "$tree" commit -qm base
}

# A gh that answers the run list from $RUNS and run N from $RUNS's run N.
gh_runs() {
  # shellcheck disable=SC2016 # expands in the stand-in
  printf '%s\n' '#!/usr/bin/env bash' 'printf "%s\n" "$*" >>"$BATS_TEST_TMPDIR/gh.log"' \
    'case "$2" in' \
    '  *"/runs?"*) jq "{workflow_runs: .}" "$RUNS" | jq -r "$4" ;;' \
    '  */runs/*) jq --argjson id "${"${2##*/}"}" ".[] | select(.id == \$id)" "$RUNS" | jq -r "$4" ;;' \
    'esac' >"$BATS_TEST_TMPDIR/bin/gh"
  chmod +x "$BATS_TEST_TMPDIR/bin/gh"
}
setup
}`);
  // A bare call, so errexit judges each line of the body as in Bats.
  return (body: string) => direct(`verify_case() {${body}\n}\nverify_case`);
}

async function failingDrive(ctx: TestContext) {
  const bash = await fixture(ctx);
  await bash(String.raw`
  printf '#!/bin/sh\nexit 1\n' >"$BATS_TEST_TMPDIR/bin/mise"
  printf '#!/bin/sh\nexec "%s" "$@"\n' '${process.execPath}' >"$BATS_TEST_TMPDIR/bin/node"
  export HERDR_APP_BIN="$BATS_TEST_TMPDIR/bin/herdr-app"
  export HERDR_APP_CONFIG_DIR="$BATS_TEST_TMPDIR" ENTIRE_PLUGIN_DIR="$BATS_TEST_TMPDIR"
  for tool in bd herdr-app claude entire entire-brain entire-graph gh origin tuicr; do
    printf '#!/bin/sh\necho "$0 $*" >>"$BATS_TEST_TMPDIR/host-calls"\n' >"$BATS_TEST_TMPDIR/bin/$tool"
    chmod +x "$BATS_TEST_TMPDIR/bin/$tool"
  done
  # A bercail whose every command fails at once, but leaves the routine run
  # the drive waits ten seconds for.
  mkdir -p "$tree/bin"
  # shellcheck disable=SC2016 # expands in the stand-in
  printf '%s\n' '#!/bin/sh' \
    'case "$1 $2" in' \
    '  "reconfigure ") tuicr --version ;;' \
    '  "doctor ") bd dolt status --json' \
    '    claude auth status --json; entire auth status; gh repo view' \
    '    [ "$HERDR_APP_CONFIG_DIR" = "$BATS_TEST_TMPDIR" ] && echo HERDR_APP_CONFIG_DIR >>"$BATS_TEST_TMPDIR/host-calls"' \
    '    [ -z "$ENTIRE_PLUGIN_DIR" ] || "$ENTIRE_PLUGIN_DIR/bin/entire-brain" version' \
    '    entire-brain version; entire-graph version' \
    '    herdr-app status; bare=$?' \
    '    "${"${HERDR_APP_BIN:-herdr-app}"}" status; echo "herdr status: $bare $?" ;;' \
    '  "shep repos"|"shep run") bd list --all --json --limit 0; origin repo view --json mirrorStatus ;;' \
    'esac' \
    'd="$XDG_STATE_HOME/bercail/routines/verify-tick"' 'mkdir -p "$d" && echo "{}" >"$d/runs.jsonl"' 'exit 1' \
    >"$tree/bin/bercail"
  chmod +x "$BATS_TEST_TMPDIR/bin/mise" "$tree/bin/bercail"
  cd "$BATS_TEST_TMPDIR"`);
  return bash;
}

it("/validate reports affected test and lint failures and still drives the CLI", async (ctx) => {
  const bash = await failingDrive(ctx);
  await bash(String.raw`
  # shellcheck disable=SC2016 # expands in the stand-in
  printf '%s\n' '#!/usr/bin/env bash' 'printf "%s\n" "$*" >>"$LOG"' \
    'echo "tests/plan.sh: affected, but too heavy to run here: tests/big.bats"' 'exit 1' >"$tree/tests/run.sh"
  printf '%s\n' 'echo "$HOME" >>"$BATS_TEST_TMPDIR/lint.log"' 'echo "missing skill hash" >&2' 'exit 7' >"$tree/tests/lint.sh"
  run env LOG="$BATS_TEST_TMPDIR/suite.log" bash "$skill/run.sh" "$BATS_TEST_TMPDIR/evidence"
  [[ "$(cat "$BATS_TEST_TMPDIR/suite.log")" == "--affected origin/master" ]] || fail "the suite ran as: $(cat "$BATS_TEST_TMPDIR/suite.log")"
  [[ "$status" == 1 && "$output" == *'too heavy to run here: tests/big.bats'* ]] || fail "$output"
  grep -qx $'tests\t1\tbash tests/run.sh --affected origin/master' "$BATS_TEST_TMPDIR/evidence/summary.tsv" ||
    fail "summary: $(cat "$BATS_TEST_TMPDIR/evidence/summary.tsv")"
  grep -qx $'FAIL\ttests pass' "$BATS_TEST_TMPDIR/evidence/checks.tsv" || fail "$output"
  grep -qx $'lint\t7\tbash tests/lint.sh' evidence/summary.tsv || fail "summary: $(cat evidence/summary.tsv)"
  grep -qx $'FAIL\tlint passes' evidence/checks.tsv || fail "$output"
  [[ "$(cat lint.log)" == "$HOME" ]] || fail "expected lint once before the HOME switch"
  grep -qx 'missing skill hash' evidence/lint.out || fail "lint: $(cat evidence/lint.out)"
  grep -q $'^routine-start\t' evidence/summary.tsv || fail "the drive stopped early: $output"
  [[ ! -e host-calls ]] || fail "the drive reached host tools: $(cat host-calls)"
  grep -qx 'herdr status: 1 1' evidence/doctor.out || fail "status probes: $(cat evidence/doctor.out)"`);
});

it("run.sh --tests-only runs affected tests and lint without launching the CLI", async (ctx) => {
  const bash = await failingDrive(ctx);
  await bash(String.raw`
  echo 'echo "$*"' >"$tree/tests/run.sh"
  echo 'echo linted' >"$tree/tests/lint.sh"
  repo_on_branch
  run bash "$skill/run.sh" evidence --tests-only
  [[ $status == 0 ]] || fail "$output"
  [[ $(cat evidence/tests.out) == '--affected origin/master' && $(cat evidence/lint.out) == linted ]] || fail "$output"
  [[ ! -e evidence/hc-calls.log ]] || fail "the drive started"
  [[ $(cut -f1 evidence/summary.tsv) == $'tests\nlint' ]] || fail "$(cat evidence/summary.tsv)"
  [[ $(cat evidence/checks.tsv) == $'ok\ttests pass\nok\tlint passes\nok\ttracked files unchanged' ]] || fail "$(cat evidence/checks.tsv)"`);
});

it("run.sh --drive-only reports CLI failures without running or claiming tests or lint", async (ctx) => {
  const bash = await failingDrive(ctx);
  await bash(String.raw`
  echo 'touch retested' >"$tree/tests/run.sh"
  echo 'touch relinted' >"$tree/tests/lint.sh"
  repo_on_branch
  run bash "$skill/run.sh" evidence --drive-only
  [[ $status == 1 && ! -e retested && ! -e relinted ]] || fail "$output"
  grep -q $'^routine-start\t1\t' evidence/summary.tsv || fail "$output"
  grep -qx $'ok\ttracked files unchanged' evidence/checks.tsv || fail "$output"
  ! grep -E $'^(tests|lint)\t' evidence/summary.tsv || fail "$(cat evidence/summary.tsv)"
  ! grep -E $'\t(tests pass|lint passes)$' evidence/checks.tsv || fail "$(cat evidence/checks.tsv)"`);
});

it.for([
  [
    "swaps a staged file and restores its bytes and mtime",
    'echo master >candidate; cp -p "$BATS_TEST_TMPDIR/saved" candidate',
    "FAIL",
  ],
  ["leaves a staged file edited", "echo master >candidate", "FAIL"],
  ["only restages the same bytes", "git reset -q -- candidate; git add candidate", "ok"],
])("run.sh checks tracked files when the suite %s", async ([, change, expected], ctx) => {
  const bash = await failingDrive(ctx);
  await bash(String.raw`
  echo '.bercail/' >"$tree/.gitignore"
  : >"$tree/tests/lint.sh"
  cat >"$tree/tests/run.sh" <<'SUITE'
set -e
cd "$(dirname "$0")/.."
${change}
SUITE
  repo_on_branch
  echo staged >"$tree/candidate"
  git -C "$tree" add candidate
  cp -p "$tree/candidate" saved
  local evidence="$tree/.bercail/verify"
  run bash "$skill/run.sh" "$evidence"
  grep -qx $'ok\ttests pass' "$evidence/checks.tsv" || fail "suite: $(cat "$evidence/tests.out")"
  # The stub CLI fails either way; check the verifier's own verdict.
  grep -qx $'${expected}\ttracked files unchanged' "$evidence/checks.tsv" || fail "checks: $(cat "$evidence/checks.tsv")"
  if [[ ${expected} == FAIL ]]; then
    [[ $status == 1 && "$output" == *candidate* ]] || fail "status $status: $output"
  fi`);
});

it("github.sh makes a commit of the staged tree on HEAD and prints the push to a verify ref", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  repo_on_branch
  printf 'new\n' >"$tree/staged"
  git -C "$tree" add staged
  local push sha head
  head="$(git -C "$tree" rev-parse HEAD)"
  run bash "$skill/github.sh"
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  push="$(sed -n 's/^next: //p' <<<"$output")"
  [[ "$push" =~ origin\ ([0-9a-f]{40}):refs/heads/bercail-verify/feature/([0-9a-f]{40})$ && "${"${BASH_REMATCH[1]}"}" == "${"${BASH_REMATCH[2]}"}" ]] ||
    fail "push: $output"
  sha="${"${BASH_REMATCH[1]}"}"
  [[ "$(git -C "$tree" rev-parse "$sha^{tree}")" == "$(git -C "$tree" write-tree)" ]] || fail "not the staged tree"
  [[ "$(git -C "$tree" rev-parse "$sha^")" == "$head" ]] || fail "not on HEAD"
  [[ "$(git -C "$tree" rev-parse HEAD)" == "$head" ]] || fail "it moved the branch"
  [[ "$output" == *"wait bercail-verify/feature/$sha"* ]] || fail "no wait line: $output"`);
});

it("github.sh refuses a tree with unstaged or untracked changes, which the run would not test", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  repo_on_branch
  refuses_loose() {
    run bash "$skill/github.sh"
    [[ "$status" -eq 2 && "$output" == *"stage these first"*loose* ]] || fail "$1: status $status: $output"
    [[ "$output" != *next:* ]] || fail "$1: it printed a push: $output"
  }
  printf 'loose\n' >"$tree/loose"
  refuses_loose untracked
  git -C "$tree" add loose
  printf 'edit\n' >>"$tree/loose"
  refuses_loose unstaged`);
});

it("github.sh wait reports ci.yml's run of the verify ref and prints its delete", async (ctx) => {
  const bash = await fixture(ctx);
  await bash(String.raw`
  repo_on_branch
  gh_runs
  local sha other=89abcdef0123456789abcdef0123456789abcdef
  sha="$(git -C "$tree" rev-parse HEAD)"
  local ref="bercail-verify/feature/$sha"
  # Decoys: another workflow, another commit, a land ref; then the run, failed.
  jq -n --arg ref "$ref" --arg sha "$sha" --arg other "$other" '[
      {id: 11, head_branch: $ref, head_sha: $sha, event: "push", path: ".github/workflows/deps.yml", status: "completed", conclusion: "success", html_url: "u1"},
      {id: 12, head_branch: $ref, head_sha: $other, event: "push", path: ".github/workflows/ci.yml", status: "completed", conclusion: "success", html_url: "u2"},
      {id: 13, head_branch: "bercail-land/feature/\($sha)", head_sha: $sha, event: "push", path: ".github/workflows/ci.yml", status: "completed", conclusion: "success", html_url: "u3"},
      {id: 4, head_branch: $ref, head_sha: $sha, event: "push", path: ".github/workflows/ci.yml", status: "completed", conclusion: "failure", html_url: "u4"}
    ]' >"$BATS_TEST_TMPDIR/runs.json"
  run env RUNS="$BATS_TEST_TMPDIR/runs.json" bash "$skill/github.sh" wait "$ref"
  [[ "$status" -eq 1 ]] || fail "a failed run passed: $status: $output"
  [[ "$output" == *"ci.yml on $ref: failure, u4"* ]] || fail "$output"
  [[ "$output" == *"push origin --delete refs/heads/$ref"* ]] || fail "no delete: $output"
  jq '(.[] | select(.id == 4) | .conclusion) = "success"' "$BATS_TEST_TMPDIR/runs.json" >"$BATS_TEST_TMPDIR/green.json"
  run env RUNS="$BATS_TEST_TMPDIR/green.json" bash "$skill/github.sh" wait "$ref"
  [[ "$status" -eq 0 && "$output" == *"ci.yml on $ref: success, u4"* ]] || fail "status $status: $output"
  touch "$tree/later"
  git -C "$tree" add later
  run env RUNS="$BATS_TEST_TMPDIR/green.json" bash "$skill/github.sh" wait "$ref"
  [[ "$status" -ne 0 && "$output" == *"staged tree changed"* ]] || fail "stale result: $output"`);
});
