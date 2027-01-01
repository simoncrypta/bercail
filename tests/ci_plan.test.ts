// .github/scripts/test-plan.sh: what each CI job runs for the event that
// started it. A stand-in tests/plan.sh, so the readers map can change freely.
import { it, type TestContext, vi } from "vite-plus/test";
import { BATS_RUN } from "./bats_run.ts";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture(ctx: TestContext) {
  const { dir, env, need, source } = shellChild();
  need(ctx, "jq");
  env.BATS_TEST_TMPDIR = dir;
  const { direct } = await source(String.raw`{
fail() { printf 'FAIL: %s\n' "$*" >&2; return 1; }
run() { ${BATS_RUN}; }

setup() {
  tree="$BATS_TEST_TMPDIR/tree"
  mkdir -p "$tree/.github/scripts" "$tree/tests"
  cp "$ROOT/.github/scripts/test-plan.sh" "$tree/.github/scripts/"
  # The whole suite is a, b and vitest; --affected prints the file "affected".
  cat >"$tree/tests/plan.sh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$BATS_TEST_TMPDIR/plan.log"
case "${"${1:-}"}" in
  '') printf '%s\n' tests/a.bats tests/b.bats vitest ;;
  --affected) cat "$BATS_TEST_TMPDIR/affected" ;;
  --shard) printf 'tests/b.bats\n' ;;
esac
EOF
  printf 'tests/a.bats\n' >"$BATS_TEST_TMPDIR/affected"
  printf '%s\n' '#!/usr/bin/env bash' '[[ "$*" == "rev-parse abc123^{tree}" ]] && echo tree123' >"$BATS_TEST_TMPDIR/bin/git"
  cat >"$BATS_TEST_TMPDIR/bin/gh" <<'EOF'
#!/usr/bin/env bash
[[ "$1" == api && "$3" == --jq ]] || exit 1
jq -r "$4" "$BATS_TEST_TMPDIR/runs.json" || exit 1
exit "${"${GH_STATUS:-0}"}"
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/gh" "$BATS_TEST_TMPDIR/bin/git"
  export BD_VERSION=1.2.3 GITHUB_OUTPUT="$BATS_TEST_TMPDIR/output" GITHUB_REPOSITORY=o/r GITHUB_SHA=abc123
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
  : >"$GITHUB_OUTPUT"
}

windows=$'windows=tests/compiled.test.ts tests/config.test.ts tests/toml.test.ts tests/sibling.test.ts tests/install.test.ts'

four=$'shards=["1/4","2/4","3/4","4/4"]\n'"$windows"
eight=$'shards=["1/8","2/8","3/8","4/8","5/8","6/8","7/8","8/8"]\n'"$windows"
land=refs/heads/bercail-land/login/0123456789ab

# Runs the adapter for EVENT and REF with the options after them.
adapt() {
  GITHUB_EVENT_NAME="$1" GITHUB_REF="$2" GITHUB_BASE_REF="${"${BASE_REF:-}"}" run bash "$tree/.github/scripts/test-plan.sh" "${"${@:3}"}"
}

# Put near misses before run 7. Master needs the exact land commit; land
# needs the verify tree, even when a different commit carried it.
runs() {
  jq -n --arg kind "$1" --arg only "${"${2:-}"}" '
    {event: "push", path: ".github/workflows/ci.yml", status: "completed", conclusion: "success",
     head_repository: {full_name: "o/r"}, head_commit: {tree_id: "tree123"},
     head_branch: "bercail-\($kind)/x/123", head_sha: (if $kind == "land" then "abc123" else "def456" end),
     html_url: "https://github.com/o/r/actions/runs/7"} as $run
    | [{conclusion: "failure"}, {event: "workflow_dispatch"}, {path: ".github/workflows/deps.yml"},
       {head_branch: "feature"}, {head_branch: null}]
    + (if $kind == "land" then [{head_sha: "def456"}] else
         [{status: "in_progress"}, {head_repository: {full_name: "fork/r"}},
          {head_commit: {tree_id: null}}, {head_commit: {tree_id: "other"}},
          {head_branch: "bercail-verify-lookalike/x"}, {head_branch: "bercail-land/x"}]
       end)
    | to_entries | map($run + .value + {html_url: "https://github.com/o/r/actions/runs/\(.key + 8)"})
    + (if $only == "decoys" then [] else [$run] end)
    | {workflow_runs: .}' >"$BATS_TEST_TMPDIR/runs.json"
}
setup
}`);
  // A bare call, so errexit judges each line of the body as in Bats.
  return (body: string) => direct(`ci_plan_case() {${body}\n}\nci_plan_case`);
}

it("a branch whose change needs part of the suite runs it in check, and spawns no shard", async (ctx) => {
  const plan = await fixture(ctx);
  await plan(String.raw`
  adapt push refs/heads/feature --check
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$(cat "$GITHUB_OUTPUT")" == $'args=--affected origin/master\nrun=1\nbats=1' ]] || fail "$(cat "$GITHUB_OUTPUT")"`);
});

it("only suites using real beads or tla-ts request their setup", async (ctx) => {
  const plan = await fixture(ctx);
  await plan(String.raw`
  printf '%s\n' tests/handoff_beads.bats tests/statechart.bats >"$BATS_TEST_TMPDIR/affected"
  adapt push refs/heads/feature --check
  [[ "$status" == 0 ]]
  grep -Fxq 'tools=github:gastownhall/beads@1.2.3' "$GITHUB_OUTPUT"
  grep -Fxq 'statechart=1' "$GITHUB_OUTPUT"`);
});

it("the beads and tla-ts suites request their setup under their Vitest names too, and the Shep inbox's statechart test does not", async (ctx) => {
  const plan = await fixture(ctx);
  await plan(String.raw`
  printf '%s\n' tests/handoff_beads.test.ts tests/statechart.test.ts >"$BATS_TEST_TMPDIR/affected"
  adapt push refs/heads/feature --check
  [[ "$status" == 0 ]] || fail "status $status: $output"
  grep -Fxq 'tools=github:gastownhall/beads@1.2.3' "$GITHUB_OUTPUT" || fail "no beads: $(cat "$GITHUB_OUTPUT")"
  grep -Fxq 'statechart=1' "$GITHUB_OUTPUT" || fail "no tla-ts: $(cat "$GITHUB_OUTPUT")"
  printf '%s\n' tests/shep_inbox_statechart.test.ts >"$BATS_TEST_TMPDIR/affected"
  : >"$GITHUB_OUTPUT"
  adapt push refs/heads/feature --check
  [[ "$status" == 0 ]] || fail "status $status: $output"
  ! grep -Eq '^(tools|statechart)=' "$GITHUB_OUTPUT" || fail "setup for a lookalike: $(cat "$GITHUB_OUTPUT")"`);
});

it("a branch whose change needs part of the suite and vitest runs nothing in check, and the whole suite in the shards", async (ctx) => {
  const plan = await fixture(ctx);
  await plan(String.raw`
  printf '%s\n' tests/a.bats vitest >"$BATS_TEST_TMPDIR/affected"
  adapt push refs/heads/feature --check
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$(cat "$GITHUB_OUTPUT")" == "$four" ]] || fail "$(cat "$GITHUB_OUTPUT")"`);
});

it("a selection with one of the Windows tests asks for all of them on Windows", async (ctx) => {
  const plan = await fixture(ctx);
  await plan(String.raw`
  printf '%s\n' tests/a.bats tests/toml.test.ts >"$BATS_TEST_TMPDIR/affected"
  adapt push refs/heads/feature --check
  [[ "$(cat "$GITHUB_OUTPUT")" == $'args=--affected origin/master\nrun=1\nbats=1\n'"$windows" ]] || fail "$(cat "$GITHUB_OUTPUT")"`);
});

it("a PR plans against its base branch", async (ctx) => {
  const plan = await fixture(ctx);
  await plan(String.raw`
  BASE_REF=release adapt pull_request refs/pull/7/merge --check
  [[ "$(cat "$GITHUB_OUTPUT")" == $'args=--affected origin/release\nrun=1\nbats=1' ]] || fail "$(cat "$GITHUB_OUTPUT")"`);
});

it("a land candidate runs what its change needs and the smoke files", async (ctx) => {
  const plan = await fixture(ctx);
  await plan(String.raw`
  runs verify decoys
  adapt push "$land" --check
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$(cat "$GITHUB_OUTPUT")" == $'args=--affected origin/master --smoke\nrun=1\nbats=1' ]] || fail "$(cat "$GITHUB_OUTPUT")"`);
});

it("a full land push deals eight shards when no verify run passed its tree", async (ctx) => {
  const plan = await fixture(ctx);
  await plan(String.raw`
  runs verify decoys
  printf 'vitest\n' >"$BATS_TEST_TMPDIR/affected"
  adapt push "$land" --check
  [[ "$status" -eq 0 && "$(cat "$GITHUB_OUTPUT")" == "$eight" ]] || fail "status $status: $(cat "$GITHUB_OUTPUT") $output"`);
});

it("land skips tests and names the verify run that passed the same tree on another commit", async (ctx) => {
  const plan = await fixture(ctx);
  await plan(String.raw`
  runs verify
  adapt push "$land" --check
  [[ "$status" -eq 0 && "$(cat "$GITHUB_OUTPUT")" == 'args=' ]] || fail "status $status: $(cat "$GITHUB_OUTPUT")"
  [[ "$output" == *"https://github.com/o/r/actions/runs/7"* ]] || fail "no run named: $output"
  # Even this URL must not count if gh failed.
  : >"$GITHUB_OUTPUT"
  GH_STATUS=1 adapt push "$land" --check
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$(cat "$GITHUB_OUTPUT")" == $'args=--affected origin/master --smoke\nrun=1\nbats=1' ]] || fail "$(cat "$GITHUB_OUTPUT")"`);
});

it("a desk's verify ref runs the whole suite in the shards, whatever its change", async (ctx) => {
  const plan = await fixture(ctx);
  await plan(String.raw`
  runs verify
  adapt push refs/heads/bercail-verify/login/0123456789ab --check
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$(cat "$GITHUB_OUTPUT")" == "$four" ]] || fail "$(cat "$GITHUB_OUTPUT")"
  [[ "$(cat "$BATS_TEST_TMPDIR/plan.log")" == "" ]] || fail "planned with: $(cat "$BATS_TEST_TMPDIR/plan.log")"`);
});

it("a master push of a commit that passed on a land candidate runs no tests, and names that run", async (ctx) => {
  const plan = await fixture(ctx);
  await plan(String.raw`
  runs land
  adapt push refs/heads/master --check
  [[ "$status" -eq 0 && "$(cat "$GITHUB_OUTPUT")" == 'args=' ]] || fail "status $status: $(cat "$GITHUB_OUTPUT")"
  [[ "$output" == *"https://github.com/o/r/actions/runs/7"* ]] || fail "no run named: $output"`);
});

it("master without a passed land candidate, or when GitHub fails, and a tag, the nightly and a manual run test everything", async (ctx) => {
  const plan = await fixture(ctx);
  await plan(String.raw`
  local event
  runs land decoys
  adapt push refs/heads/master --check
  [[ "$(cat "$GITHUB_OUTPUT")" == "$four" ]] || fail "decoys only: $(cat "$GITHUB_OUTPUT")"
  # The others never skip, even with a land run of this commit.
  runs land
  for event in push:refs/tags/v1.2.3 schedule:refs/heads/master workflow_dispatch:refs/heads/master; do
    : >"$GITHUB_OUTPUT"
    : >"$BATS_TEST_TMPDIR/plan.log"
    adapt "${"${event%%:*}"}" "${"${event#*:}"}" --check
    [[ "$(cat "$GITHUB_OUTPUT")" == "$four" ]] || fail "$event: $(cat "$GITHUB_OUTPUT")"
    if grep -q -- --affected "$BATS_TEST_TMPDIR/plan.log"; then fail "$event planned against a base"; fi
  done
  # gh prints an API error's body on stdout, and fails.
  printf '%s\n' '#!/usr/bin/env bash' 'echo "{\"message\":\"Bad credentials\"}"' 'exit 1' >"$BATS_TEST_TMPDIR/bin/gh"
  : >"$GITHUB_OUTPUT"
  adapt push refs/heads/master --check
  [[ "$(cat "$GITHUB_OUTPUT")" == "$four" ]] || fail "gh failed: $(cat "$GITHUB_OUTPUT") $output"`);
});

it("a shard runs its part of the whole suite, never only a branch's change", async (ctx) => {
  const plan = await fixture(ctx);
  await plan(String.raw`
  adapt push refs/heads/feature --shard 2/4
  [[ "$status" -eq 0 ]] || fail "status $status: $output"
  [[ "$(cat "$GITHUB_OUTPUT")" == $'args=--shard 2/4\nrun=1\nbats=1' ]] || fail "$(cat "$GITHUB_OUTPUT")"
  [[ "$(cat "$BATS_TEST_TMPDIR/plan.log")" == "--shard 2/4" ]] || fail "$(cat "$BATS_TEST_TMPDIR/plan.log")"`);
});

it("a plan that fails fails the step and writes no outputs", async (ctx) => {
  const plan = await fixture(ctx);
  await plan(String.raw`
  sed -i '2i exit 3' "$tree/tests/plan.sh"
  adapt push refs/heads/feature --check
  [[ "$status" -ne 0 ]] || fail "a failed plan passed: $output"
  [[ ! -s "$GITHUB_OUTPUT" ]] || fail "outputs: $(cat "$GITHUB_OUTPUT")"`);
});

it("shared CI setup requires a mise that retries expired GitHub downloads", async (ctx) => {
  const plan = await fixture(ctx);
  await plan(String.raw`
  local floor=2026.12.0 version
  version="$(awk '
    /^    - / { mise = inputs = 0 }
    /^      uses: jdx\/mise-action@/ { mise = 1 }
    /^      [^ ]/ { inputs = mise && $1 == "with:" }
    inputs && /^        min_version:/ { gsub(/["\047]/, "", $2); print $2 }
  ' "$ROOT/.github/actions/setup/action.yml")"
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "missing or invalid mise min_version: $version"
  [[ "$(printf '%s\n' "$floor" "$version" | sort -V | head -1)" == "$floor" ]] \
    || fail "mise min_version must be at least $floor, got $version"`);
});
