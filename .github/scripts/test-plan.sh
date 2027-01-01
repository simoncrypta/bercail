#!/usr/bin/env bash
# --check runs the selection or hands a full suite to the shards: Vitest
# alone has outgrown one runner. Land can reuse a verify run of its tree,
# master a land run of its commit. Both still lint.
# --shard I/N always plans the whole suite, never against a moving branch ref.
# The job installs the tools its tests need before running tests/run.sh.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
# The compiled bercail's tests that also run on native Windows.
windows=(tests/compiled.test.ts tests/config.test.ts tests/toml.test.ts tests/sibling.test.ts tests/install.test.ts)

# The URL of a successful ci.yml push run of this commit on a land candidate,
# or nothing; nothing too when GitHub cannot say, so the tests run. The
# unfiltered list, as land's wait reads it: GitHub's head_sha search has
# lagged a finished run by more than half an hour (docs/shep.md). gh prints an
# API error's body on stdout, and fails: its output counts only on success.
landed_run() {
  local url
  url="$(gh api "repos/$GITHUB_REPOSITORY/actions/runs?per_page=100" --jq '
    [.workflow_runs[] | select(.head_sha == env.GITHUB_SHA and .event == "push"
      and .path == ".github/workflows/ci.yml" and .conclusion == "success"
      and ((.head_branch // "") | startswith("bercail-land/")))][0].html_url // empty' 2>/dev/null)" || return 0
  printf '%s\n' "$url"
}

# Same tree means the same workflow and planner, which always run the whole
# suite for a verify push. The snapshot and land commits can have different IDs.
verified_run() {
  local tree url
  tree="$(git rev-parse "$GITHUB_SHA^{tree}")" || return 0
  url="$(TREE="$tree" gh api "repos/$GITHUB_REPOSITORY/actions/runs?per_page=100" --jq '
    [.workflow_runs[] | select(.head_commit.tree_id == env.TREE and .event == "push"
      and .head_repository.full_name == env.GITHUB_REPOSITORY
      and .path == ".github/workflows/ci.yml" and .status == "completed" and .conclusion == "success"
      and ((.head_branch // "") | startswith("bercail-verify/")))][0].html_url // empty' 2>/dev/null)" || return 0
  printf '%s\n' "$url"
}

args=("$@") shard_count=4 shards="" items="" run_url=""
if [[ "${1:-}" == --check ]]; then
  args=()
  case "$GITHUB_EVENT_NAME:$GITHUB_REF" in
    pull_request:*) args=(--affected "origin/$GITHUB_BASE_REF") ;;
    # The land worker waits on this exact candidate before updating master.
    push:refs/heads/bercail-land/*)
      run_url="$(verified_run)"
      [[ -n "$run_url" ]] || args=(--affected origin/master --smoke)
      shard_count=8 ;;
    push:refs/heads/master) run_url="$(landed_run)" ;;
    # A desk's staged tree, whose change needs the whole suite.
    push:refs/heads/bercail-verify/*) ;;
    push:refs/heads/*) args=(--affected origin/master) ;;
  esac
  if [[ -z "$run_url" ]]; then
    # Assigned first: a plan that fails stops here, not in the check. The
    # whole suite includes vitest, so this sends it to the shards too.
    items="$(bash tests/plan.sh ${args[@]+"${args[@]}"})"
    if grep -Fxq vitest <<<"$items"; then
      items=""
      shards="$(jq -cn --argjson n "$shard_count" '[range(1; $n+1) | "\(.)/\($n)"]')"
    fi
  fi
else
  items="$(bash tests/plan.sh "$@")"
fi
if [[ -n "$run_url" ]]; then
  printf 'Skipping tests based on this successful CI run: %s\n' "$run_url"
elif [[ -n "$shards" ]]; then
  printf 'The shards run the whole suite, the .bats and the .test.ts files.\n'
else
  printf 'tests/plan.sh %s:\n%s\n' "${args[*]}" "${items:-  nothing to run}"
fi
{
  [[ -n "$shards" ]] || printf 'args=%s\n' "${args[*]}"
  [[ -z "$items" ]] || printf 'run=1\n'
  ! grep -q '\.bats$' <<<"$items" || printf 'bats=1\n'
  ! grep -Eqx 'tests/handoff_beads\.(bats|test\.ts)' <<<"$items" || printf 'tools=github:gastownhall/beads@%s\n' "${BD_VERSION:?}"
  ! grep -Eqx 'tests/statechart\.(bats|test\.ts)' <<<"$items" || printf 'statechart=1\n'
  [[ -z "$shards" ]] || printf 'shards=%s\n' "$shards"
  [[ -z "$shards" ]] && ! grep -Fxqf <(printf '%s\n' "${windows[@]}") <<<"$items" || printf 'windows=%s\n' "${windows[*]}"
} >>"$GITHUB_OUTPUT"
if [[ ! -e ~/.config/bercail/config.toml ]]; then
  mkdir -p ~/.config/bercail
  printf '[tests]\nslots = 1\n' >~/.config/bercail/config.toml
fi
