#!/usr/bin/env bash
# shellcheck shell=bash
# Stack discovery for bercail review-pr.
#
# Backend: shared handoff detection chooses gh, gt, or origin. A Graphite
# config alone is not evidence: only tracked branches (or an override) select gt.
# Local `gt log` is not the source of truth (it can omit a remote stack). Sync
# with `gt get` only in a private clone (its own git dir, never a linked
# worktree of the source). Never run gt against the source: even
# `gt get --no-checkout` rewrites branches. After get, the private clone is
# switched onto the PR branch so `gt log short --stack` (current branch, no
# JSON) can list it. Order is that drawing plus each branch's Parent from
# `gt branch info --branch`. The log is taken from the stack root, with a
# second `gt get` in the private clone only when the named branch is not the
# root, so a sibling below the entry is not missed. gt 1.8.6 leaves Children:
# empty, so it is not used.
#
# Otherwise: walk baseRefName down to trunk and `gh pr list --base` up from the
# root, not from the PR that was named. A fork or two open PRs on one head
# reviews that PR alone (its own run dir), never a partial root stack. A cycle
# or a truncated list is still an error. Trunk is
# origin/HEAD, or the repo's default branch when there is no checkout. Down
# does not ask `--head <trunk>`. A cross-repo head is not a parent and is not
# walked up from; a single cross-repo child of a same-repo branch can still be
# in the stack.
#
# No local checkout: the caller clones a normal repo to $HOME/Work/<repo>
# (or $HOME/Work/<owner>-<repo> when the first path exists and is a different
# repo; never overwrite) and adds the review worktree beside it. A fresh clone
# has no .graphite_repo_config, so that path uses the GitHub walk.

# Source tree: symlink to the skill script. Installed CLI: a standalone copy.
# shellcheck source=lib/git-backend.sh
source "$(dirname "${BASH_SOURCE[0]}")/git-backend.sh"

STACK_GH_TIMEOUT=60
STACK_GH_TRANSFER_TIMEOUT=300

# Catalog reads should be quick; a clone can transfer a whole repo. Neither may
# hold a review open forever.
_stack_gh() {
  local seconds="$STACK_GH_TIMEOUT"
  case "$1 ${2:-}" in
    "repo clone") seconds="$STACK_GH_TRANSFER_TIMEOUT" ;;
  esac
  _git_backend_bounded "$seconds" gh "$@"
}

_stack_trunk_name() {
  jq -r '.trunk // .trunks[0].name // "main"' "$1"
}

# origin/HEAD when a checkout exists, else the repo's default branch.
# Never `gh pr list --head <trunk>`: that lists fork PRs whose head is named trunk.
_stack_trunk() {
  local source="$1" slug="$2" ref name
  if [[ -n "$source" ]]; then
    ref="$(git -C "$source" symbolic-ref --quiet refs/remotes/origin/HEAD 2>/dev/null || true)"
    if [[ "$ref" == refs/remotes/origin/* ]]; then
      printf '%s' "${ref#refs/remotes/origin/}"
      return 0
    fi
  fi
  name="$(_stack_gh repo view "$slug" --json defaultBranchRef | jq -r '.defaultBranchRef.name // empty')" || return 1
  [[ -n "$name" && "$name" != null ]] || return 1
  printf '%s' "$name"
}

# Root-first PR numbers of the Graphite stack holding BRANCH, synced with gt
# only in the private clone SYNC (src/reviewStack.ts). 2 is a fork.
_stack_graphite() { run_compiled review-pr graphite-stack -- "$1" "$2" "$3"; }

# Root-first PR numbers from the PR in ENTRY (view JSON) down to TRUNK and back
# up (src/reviewStack.ts). 2 is a fork.
_stack_github() { run_compiled review-pr github-stack -- "$1" "$2" "$3" "$STACK_GH_TIMEOUT"; }

# Prints one JSON object: {via, trunk, numbers:[root..tip]}.
# source may be empty (GitHub walk only). sync is the private clone path.
# A fork is not fatal: review the named PR alone, in its own run dir.
_stack_alone() {
  local entry="$1" via="${2:-github}" n
  n="$(jq -r '.number' "$entry")"
  printf 'branched stack; reviewing PR #%s alone\n' "$n" >&2
  jq -nc --argjson n "$n" --arg via "$via" --arg trunk "$(jq -r '.baseRefName' "$entry")" \
    '{via: $via, trunk: $trunk, numbers: [$n]}'
}

# A native backend's parent graph as one linear PR order (src/reviewStack.ts).
_stack_native_order() { run_compiled review-pr native-order <<<"$1"; }

# The requested PR's gh stack, synced only in the private clone SYNC
# (src/reviewStack.ts): {trunk, members}, or 3 when gh has none for it.
_stack_gh_stack() {
  run_compiled review-pr gh-stack -- "$1" "$2" "$3" "$4" "$STACK_GH_TIMEOUT" "$STACK_GH_TRANSFER_TIMEOUT"
}

_stack_origin_stack() {
  local slug="$2" n="$3" neutral rc=0
  # Even view can reconcile/write records inside a checkout. Query remotely
  # outside any repository so stale local records cannot hide remote members.
  neutral="$(mktemp -d)" || return 1
  (cd "$neutral" && origin stack view "$n" -R "${slug#*/}" --json source,trunk,members </dev/null) || rc=$?
  rmdir "$neutral"
  return "$rc"
}

stack_discover() {
  local slug="$1" entry="$2" source="$3" sync="$4" via trunk text line rc=0 n backend="${5:-}" payload found=0
  local -a numbers=()
  n="$(jq -r '.number' "$entry")"
  if [[ -z "$backend" ]]; then
    backend=gh
    [[ -z "$source" ]] || backend="$(git_backend "$source")"
  fi
  if [[ "$backend" == origin ]]; then
    via=origin
    payload="$(_stack_origin_stack "$source" "$slug" "$n")" || return 1
    trunk="$(jq -r '.trunk | sub("^refs/heads/"; "")' <<<"$payload")"
    text="$(_stack_native_order "$payload")" || rc=$?
  elif [[ "$backend" == gt && -n "$source" ]] \
    && jq -e '.isCrossRepository != true' "$entry" >/dev/null; then
    via=graphite
    trunk="$(_stack_trunk_name "$(git -C "$source" rev-parse --path-format=absolute --git-common-dir)/.graphite_repo_config")"
    text="$(_stack_graphite "$source" "$(jq -r '.headRefName' "$entry")" "$sync")" || rc=$?
  else
    via=github
    trunk="$(_stack_trunk "$source" "$slug")" || {
      printf 'could not tell the trunk branch for %s\n' "$slug" >&2
      return 1
    }
    if [[ -n "$source" ]] && jq -e '.isCrossRepository != true' "$entry" >/dev/null; then
      payload="$(_stack_gh_stack "$source" "$entry" "$sync" "$slug")" || rc=$?
    else
      rc=3
    fi
    if [[ "$rc" -eq 3 ]]; then
      rc=0
      text="$(_stack_github "$slug" "$entry" "$trunk")" || rc=$?
    elif [[ "$rc" -eq 0 ]]; then
      via=gh-stack
      trunk="$(jq -r .trunk <<<"$payload")"
      text="$(_stack_native_order "$payload")" || rc=$?
    fi
  fi
  if [[ "$rc" -eq 2 ]]; then
    if [[ "$backend" == origin ]]; then _stack_alone "$entry" origin; else _stack_alone "$entry"; fi
    return 0
  fi
  [[ "$rc" -eq 0 ]] || return "$rc"
  while IFS= read -r line; do
    [[ -n "$line" ]] && numbers+=("$line")
  done <<<"$text"
  # Always the root PR's base, even when that is not the default branch.
  if [[ "$via" == github ]]; then
    if [[ "${numbers[0]}" == "$n" ]]; then
      trunk="$(jq -r '.baseRefName' "$entry")"
    else
      trunk="$(_stack_gh pr view "${numbers[0]}" -R "$slug" --json baseRefName | jq -r .baseRefName)" || return 1
    fi
  fi
  [[ ${#numbers[@]} -gt 0 ]] || return 1
  # Not printf | grep -q: grep can exit before printf is done, and under
  # pipefail the SIGPIPE fails the check even when the PR is in the stack.
  for line in "${numbers[@]}"; do
    [[ "$line" == "$n" ]] && found=1
  done
  [[ "$found" -eq 1 ]] || {
    printf 'native stack omitted requested PR #%s\n' "$n" >&2
    return 1
  }
  jq -nc --arg via "$via" --arg trunk "$trunk" --args \
    '{via: $via, trunk: $trunk, numbers: ($ARGS.positional | map(tonumber))}' -- "${numbers[@]}"
}
