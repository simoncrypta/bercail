#!/usr/bin/env bats
# .github/scripts/test-plan.sh: what each CI job runs for the event that
# started it. A stand-in tests/plan.sh, so the readers map can change freely.

setup() {
  load test_helper
  isolate
  need jq
  tree="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$tree/.github/scripts" "$tree/tests"
  cp "$ROOT/.github/scripts/test-plan.sh" "$tree/.github/scripts/"
  # The whole suite is a, b and vitest; --affected prints the file `affected`.
  cat >"$tree/tests/plan.sh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$BATS_TEST_TMPDIR/plan.log"
case "${1:-}" in
  '') printf '%s\n' tests/a.bats tests/b.bats vitest ;;
  --affected) cat "$BATS_TEST_TMPDIR/affected" ;;
  --shard) printf 'tests/b.bats\n' ;;
esac
EOF
  printf 'tests/a.bats\n' >"$BATS_TEST_TMPDIR/affected"
  # A gh that answers through its --jq from $BATS_TEST_TMPDIR/runs.json.
  # shellcheck disable=SC2016 # expands in the stand-in
  printf '%s\n' '#!/usr/bin/env bash' 'while (($#)); do [[ "$1" != --jq ]] || jq -r "$2" "$BATS_TEST_TMPDIR/runs.json"; shift; done' \
    >"$BATS_TEST_TMPDIR/bin/gh"
  chmod +x "$BATS_TEST_TMPDIR/bin/gh"
  export BD_VERSION=1.2.3 GITHUB_OUTPUT="$BATS_TEST_TMPDIR/output" GITHUB_REPOSITORY=o/r GITHUB_SHA=abc123
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
  : >"$GITHUB_OUTPUT"
}

windows=$'windows=tests/compiled.test.ts tests/config.test.ts tests/toml.test.ts tests/sibling.test.ts tests/install.test.ts'

# Runs the adapter for EVENT and REF with the options after them.
adapt() {
  GITHUB_EVENT_NAME="$1" GITHUB_REF="$2" GITHUB_BASE_REF="${BASE_REF:-}" run bash "$tree/.github/scripts/test-plan.sh" "${@:3}"
}

@test "a branch whose change needs part of the suite runs it in check, and spawns no shard" {
  adapt push refs/heads/feature --check
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$(cat "$GITHUB_OUTPUT")" == $'args=--affected origin/master\nrun=1\nbats=1' ]] || fail "$(cat "$GITHUB_OUTPUT")"
}

@test "only suites using real beads or tla-ts request their setup" {
  printf '%s\n' tests/handoff_beads.bats tests/statechart.bats >"$BATS_TEST_TMPDIR/affected"
  adapt push refs/heads/feature --check
  [[ "$status" == 0 ]]
  grep -Fxq 'tools=github:gastownhall/beads@1.2.3' "$GITHUB_OUTPUT"
  grep -Fxq 'statechart=1' "$GITHUB_OUTPUT"
}

@test "a branch whose change needs part of the suite and vitest runs nothing in check, and the whole suite in the shards" {
  printf '%s\n' tests/a.bats vitest >"$BATS_TEST_TMPDIR/affected"
  adapt push refs/heads/feature --check
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$(cat "$GITHUB_OUTPUT")" == $'full=1\n'"$windows" ]] || fail "$(cat "$GITHUB_OUTPUT")"
}

@test "a selection with one of the Windows tests asks for all of them on Windows" {
  printf '%s\n' tests/a.bats tests/toml.test.ts >"$BATS_TEST_TMPDIR/affected"
  adapt push refs/heads/feature --check
  [[ "$(cat "$GITHUB_OUTPUT")" == $'args=--affected origin/master\nrun=1\nbats=1\n'"$windows" ]] || fail "$(cat "$GITHUB_OUTPUT")"
}

@test "a PR plans against its base branch" {
  BASE_REF=release adapt pull_request refs/pull/7/merge --check
  [[ "$(cat "$GITHUB_OUTPUT")" == $'args=--affected origin/release\nrun=1\nbats=1' ]] || fail "$(cat "$GITHUB_OUTPUT")"
}

@test "a land candidate runs what its change needs and the smoke files" {
  adapt push refs/heads/bercail-land/login/0123456789ab --check
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$(cat "$GITHUB_OUTPUT")" == $'args=--affected origin/master --smoke\nrun=1\nbats=1' ]] || fail "$(cat "$GITHUB_OUTPUT")"
}

@test "a desk's verify ref runs the whole suite in the shards, whatever its change" {
  adapt push refs/heads/bercail-verify/login/0123456789ab --check
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$(cat "$GITHUB_OUTPUT")" == $'full=1\n'"$windows" ]] || fail "$(cat "$GITHUB_OUTPUT")"
  [[ "$(cat "$BATS_TEST_TMPDIR/plan.log")" == "" ]] || fail "planned with: $(cat "$BATS_TEST_TMPDIR/plan.log")"
}

# GitHub's recent runs, as actions/runs lists them: decoys that must not count
# (a red land run, another commit's, a manual one, another workflow's, a work
# branch's, one with no branch), then, for BRANCH, this commit's green ci.yml
# push run number 7.
runs() {
  jq -n --arg b "${1:-}" '[
      {head_sha: "abc123", event: "push", path: ".github/workflows/ci.yml", conclusion: "failure", head_branch: "bercail-land/x/abc123"},
      {head_sha: "def456", event: "push", path: ".github/workflows/ci.yml", conclusion: "success", head_branch: "bercail-land/x/def456"},
      {head_sha: "abc123", event: "workflow_dispatch", path: ".github/workflows/ci.yml", conclusion: "success", head_branch: "bercail-land/x/abc123"},
      {head_sha: "abc123", event: "push", path: ".github/workflows/deps.yml", conclusion: "success", head_branch: "bercail-land/x/abc123"},
      {head_sha: "abc123", event: "push", path: ".github/workflows/ci.yml", conclusion: "success", head_branch: "feature"},
      {head_sha: "abc123", event: "push", path: ".github/workflows/ci.yml", conclusion: "success", head_branch: null}
    ] | to_entries | map(.value + {html_url: "https://github.com/o/r/actions/runs/\(.key)"})
    + (if $b == "" then [] else [{head_sha: "abc123", event: "push", path: ".github/workflows/ci.yml",
      conclusion: "success", head_branch: $b, html_url: "https://github.com/o/r/actions/runs/7"}] end)
    | {workflow_runs: .}' >"$BATS_TEST_TMPDIR/runs.json"
}

@test "a master push of a commit that passed on a land candidate runs no tests, and names that run" {
  runs bercail-land/x/abc123
  adapt push refs/heads/master --check
  [[ "$status" -eq 0 && "$(cat "$GITHUB_OUTPUT")" == 'args=' ]] || fail "status $status: $(cat "$GITHUB_OUTPUT")"
  [[ "$output" == *"https://github.com/o/r/actions/runs/7"* ]] || fail "no run named: $output"
}

@test "master without a passed land candidate, or when GitHub fails, and a tag, the nightly and a manual run test everything" {
  local event
  runs
  adapt push refs/heads/master --check
  [[ "$(cat "$GITHUB_OUTPUT")" == $'full=1\n'"$windows" ]] || fail "decoys only: $(cat "$GITHUB_OUTPUT")"
  # The others never skip, even with a land run of this commit.
  runs bercail-land/x/abc123
  for event in push:refs/tags/v1.2.3 schedule:refs/heads/master workflow_dispatch:refs/heads/master; do
    : >"$GITHUB_OUTPUT"
    : >"$BATS_TEST_TMPDIR/plan.log"
    adapt "${event%%:*}" "${event#*:}" --check
    [[ "$(cat "$GITHUB_OUTPUT")" == $'full=1\n'"$windows" ]] || fail "$event: $(cat "$GITHUB_OUTPUT")"
    if grep -q -- --affected "$BATS_TEST_TMPDIR/plan.log"; then fail "$event planned against a base"; fi
  done
  # gh prints an API error's body on stdout, and fails.
  printf '%s\n' '#!/usr/bin/env bash' 'echo "{\"message\":\"Bad credentials\"}"' 'exit 1' >"$BATS_TEST_TMPDIR/bin/gh"
  : >"$GITHUB_OUTPUT"
  adapt push refs/heads/master --check
  [[ "$(cat "$GITHUB_OUTPUT")" == $'full=1\n'"$windows" ]] || fail "gh failed: $(cat "$GITHUB_OUTPUT") $output"
}

@test "a shard runs its part of the whole suite, never only a branch's change" {
  adapt push refs/heads/feature --shard 2/4
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$(cat "$GITHUB_OUTPUT")" == $'args=--shard 2/4\nrun=1\nbats=1' ]] || fail "$(cat "$GITHUB_OUTPUT")"
  [[ "$(cat "$BATS_TEST_TMPDIR/plan.log")" == "--shard 2/4" ]] || fail "$(cat "$BATS_TEST_TMPDIR/plan.log")"
}

@test "a plan that fails fails the step and writes no outputs" {
  sed -i '2i exit 3' "$tree/tests/plan.sh"
  adapt push refs/heads/feature --check
  [[ "$status" -ne 0 ]] || fail "a failed plan passed: $output"
  [[ ! -s "$GITHUB_OUTPUT" ]] || fail "outputs: $(cat "$GITHUB_OUTPUT")"
}

@test "shared CI setup requires a mise that retries expired GitHub downloads" {
  local floor=2026.12.0 version
  version="$(awk '
    /^    - / { mise = inputs = 0 }
    /^      uses: jdx\/mise-action@/ { mise = 1 }
    /^      [^ ]/ { inputs = mise && $1 == "with:" }
    inputs && /^        min_version:/ { gsub(/["\047]/, "", $2); print $2 }
  ' "$ROOT/.github/actions/setup/action.yml")"
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "missing or invalid mise min_version: $version"
  [[ "$(printf '%s\n' "$floor" "$version" | sort -V | head -1)" == "$floor" ]] \
    || fail "mise min_version must be at least $floor, got $version"
}
