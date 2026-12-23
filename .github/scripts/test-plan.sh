#!/usr/bin/env bash
# --check runs the selection, or nothing when it is the whole suite: the four
# shards run it all, since Vitest alone has outgrown one runner. A branch, a
# PR and a land candidate (bercail-land/**) select what their change needs,
# a land candidate with the smoke files too. A master push whose commit
# already passed ci.yml on a land candidate runs no tests. Master's other
# pushes, tags, the nightly and manual runs run everything, and so does a
# desk's verify ref (bercail-verify/**, verify-bercail's github.sh).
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

args=("$@") full="" items="" run_url=""
if [[ "${1:-}" == --check ]]; then
  args=()
  case "$GITHUB_EVENT_NAME:$GITHUB_REF" in
    pull_request:*) args=(--affected "origin/$GITHUB_BASE_REF") ;;
    # The land worker waits on this exact candidate before updating master.
    push:refs/heads/bercail-land/*) args=(--affected origin/master --smoke) ;;
    push:refs/heads/master) run_url="$(landed_run)" ;;
    # A desk's staged tree, whose change needs the whole suite.
    push:refs/heads/bercail-verify/*) ;;
    push:refs/heads/*) args=(--affected origin/master) ;;
  esac
  if [[ -z "$run_url" ]]; then
    # Assigned first: a plan that fails stops here, not in the check. The
    # whole suite includes vitest, so this sends it to the shards too.
    items="$(bash tests/plan.sh ${args[@]+"${args[@]}"})"
    ! grep -Fxq vitest <<<"$items" || { items="" full=1; }
  fi
else
  items="$(bash tests/plan.sh "$@")"
fi
if [[ -n "$run_url" ]]; then
  printf 'This commit passed on its land candidate, so no tests run here: %s\n' "$run_url"
elif [[ -n "$full" ]]; then
  printf 'The shards run the whole suite, the .bats and the .test.ts files.\n'
else
  printf 'tests/plan.sh %s:\n%s\n' "${args[*]}" "${items:-  nothing to run}"
fi
{
  [[ -n "$full" ]] || printf 'args=%s\n' "${args[*]}"
  [[ -z "$items" ]] || printf 'run=1\n'
  ! grep -q '\.bats$' <<<"$items" || printf 'bats=1\n'
  ! grep -Eqx 'tests/handoff_beads\.(bats|test\.ts)' <<<"$items" || printf 'tools=github:gastownhall/beads@%s\n' "${BD_VERSION:?}"
  ! grep -Eqx 'tests/statechart\.(bats|test\.ts)' <<<"$items" || printf 'statechart=1\n'
  [[ -z "$full" ]] || printf 'full=1\n'
  [[ -z "$full" ]] && ! grep -Fxqf <(printf '%s\n' "${windows[@]}") <<<"$items" || printf 'windows=%s\n' "${windows[*]}"
} >>"$GITHUB_OUTPUT"
if [[ ! -e ~/.config/bercail/config.toml ]]; then
  mkdir -p ~/.config/bercail
  printf '[tests]\nslots = 1\n' >~/.config/bercail/config.toml
fi
