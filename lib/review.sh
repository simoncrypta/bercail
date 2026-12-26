#!/usr/bin/env bash
# shellcheck shell=bash
# bercail review-pr: review someone else's PR stack by intent and decisions.
#
# One stack is one run dir, one detached sibling worktree of the source
# checkout, and one Herdr space named by the root (bottom) PR. The run dir is
#   ${XDG_STATE_HOME:-~/.local/state}/bercail/reviews/<host>/<owner>/<repo>/stack-<root>/
# with stack.json, stack.md, and per PR and head sha
#   pr-<n>/<sha>/ pr.json intent.md diff.patch ci.json source/ template.md review.json run.json
# The worktree is <main>.review-<root> (for example ~/Work/leftlane_app.review-123),
# registered to the source git dir. It is not under the state dir.
#
# No local checkout: a normal clone goes to $HOME/Work/<repo>, or
# $HOME/Work/<owner>-<repo> when that first path exists and is a different
# repo. Never overwrite. The review worktree is the sibling of that clone.
# A clone made here is not Graphite-initialized.
#
# Gather is plain gh and git. Diffs are git diff <parent>...<head>, not trunk.
# The decisions pass is one Pi reviewer turn per non-thin PR (bstack's
# review.json: the lead's model, read-only tools), serially in the visible desk
# (parallel and headless without Herdr).
# Each pass reads pr-<n>/<sha>/source/,
# a snapshot of the changed text files at that sha, and cannot see the worktree.
# Agents never post to GitHub.

# shellcheck source=lib/review-desk.sh
source "$(dirname "${BASH_SOURCE[0]}")/review-desk.sh"

REVIEW_GH_TIMEOUT=60
REVIEW_GH_TRANSFER_TIMEOUT=300

# This bercail, for the commands the Stack tab runs.
_review_self() {
  if [[ -n "${BERCAIL_SELF:-}" ]]; then
    printf '%s' "$BERCAIL_SELF"
  else
    command -v bercail
  fi
}

_review_need() {
  local bin
  for bin in "$@"; do
    command -v "$bin" >/dev/null 2>&1 || die "review-pr needs $bin on PATH"
  done
}

# One process at a time per PR head and job (pass): a symlink to the
# owner's pid, made in one step. A lock whose owner is gone is taken over.
_review_lock() {
  local lock="$1.lock"
  # Every acquisition participates, including fresh owners. Otherwise a
  # recoverer could unlink an owner that acquired between its check and rm.
  # The reap is a file made with O_EXCL (noclobber), not mkdir(1): uutils'
  # (Ubuntu 26.04) returns 0 when the folder appears during its call.
  (set -C && : >"$lock.reap") 2>/dev/null || return 1
  if _review_locked "$1"; then
    rm -f "$lock.reap"
    return 1
  fi
  rm -f "$lock"
  local rc=0
  ln -s "${BASHPID:-$$}" "$lock" 2>/dev/null || rc=$?
  rm -f "$lock.reap"
  return "$rc"
}

_review_unlock() {
  [[ "$(readlink "$1.lock" 2>/dev/null)" != "${BASHPID:-$$}" ]] || rm -f "$1.lock"
}

_review_locked() {
  local pid
  pid="$(readlink "$1.lock" 2>/dev/null)" || return 1
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null
}

_review_passes_live() {
  local lock
  for lock in "$1"/pr-*/*/pass.lock "$1"/pr-*/*/pass.lock.reap; do
    # pass.lock is a symlink to a pid, so -e (follows the link) is false.
    [[ -L "$lock" || -e "$lock" ]] || continue
    [[ "$lock" == *.reap ]] && return 0
    _review_locked "${lock%.lock}" && return 0
  done
  return 1
}

# --- the stack ----------------------------------------------------------------

# Use one snapshot for the command. Workers still recheck the head after locking.
_review_load() {
  local -a fields
  mapfile -d '' -t fields < <(run_compiled review-pr load "$@")
  wait "$!" || exit $?
  [[ ${#fields[@]} -eq 10 ]] || die "incomplete review context; run review-pr <url> again"
  R_STACK="${fields[0]}" R_N="${fields[1]}" R_SHA="${fields[2]}"
  R_WT="${fields[3]}" R_BACKEND="${fields[4]}" R_COUNT="${fields[5]}"
  R_SOURCE="${fields[8]}" R_ROOT_URL="${fields[9]}"
}

# Detach the decisions pass from whoever asked (Shep's shell, the Stack tab).
_review_spawn() {
  local log="$1"
  shift
  if command -v setsid >/dev/null 2>&1; then
    setsid -f "$@" >"$log" 2>&1 </dev/null
  else
    nohup "$@" >"$log" 2>&1 </dev/null &
  fi
}

# --- bercail review-pr <url-or-branch> ------------------------------------------

# Refuse to gather again, but print the stack already there, so the caller
# still learns where it is and how its passes stand.
_review_busy() {
  [[ ! -f "$R_STACK/stack.json" ]] || run_compiled review-pr report -- "$R_STACK" "$1" || true
  die "the review stack is busy $2; try again when it ends ($R_STACK)"
}

review_start() {
  local url run host owner repo n t0 tmp
  local main sibling dir desk_ready num head_sha i
  local -a fields layout numbers=() started_dirs=()
  t0="${EPOCHREALTIME:-$(date +%s)}"
  tmp="$(mktemp -d)"
  # shellcheck disable=SC2064
  trap "rm -rf $(printf '%q' "$tmp")" EXIT

  # Only a real Ctrl-C should stop the calling script. A backend can also exit 130.
  trap 'trap - INT; kill -INT "$BASHPID"' INT
  run_compiled review-pr entry -- "$REVIEW_GH_TIMEOUT" "$REVIEW_GH_TRANSFER_TIMEOUT" "$tmp" "$@" >"$tmp/entry"
  trap - INT
  mapfile -d '' -t fields <"$tmp/entry"
  [[ ${#fields[@]} -ge 11 ]] || die "incomplete review entry; run review-pr <url> again"
  url="${fields[0]}" R_BACKEND="${fields[1]}" host="${fields[2]}" owner="${fields[3]}"
  repo="${fields[4]}" n="${fields[5]}" run="${fields[6]}"
  R_STACK="${fields[7]}" main="${fields[8]}" sibling="${fields[9]}"
  numbers=("${fields[@]:10}")

  mkdir -p "$R_STACK"
  _review_lock "$R_STACK/context" || _review_busy "$url" gathering
  # shellcheck disable=SC2064
  trap '_review_unlock "$R_STACK/context"; rm -rf '"$(printf '%q' "$tmp")" EXIT
  if _review_passes_live "$R_STACK"; then
    _review_busy "$url" "running a pass"
  fi

  trap 'trap - INT; kill -INT "$BASHPID"' INT
  run_compiled review-pr forge -- "$R_BACKEND" "$host/$owner/$repo" "$tmp" "$REVIEW_GH_TIMEOUT" "$main" "$n" "${numbers[@]}"
  # Defer a stop of just the lock owner until its foreground writer has settled.
  trap 'trap - TERM; kill -TERM "$BASHPID"' TERM
  trap 'trap - HUP; kill -HUP "$BASHPID"' HUP
  run_compiled review-pr publish -- "$tmp" "$host" "$owner" "$repo" "$R_BACKEND" "$sibling" "$main" "$R_STACK" "${numbers[@]}"
  layout=(_review_deployed run_compiled layout "$R_STACK" "$sibling" "$(_review_self)" "$run" "$t0")
  _review_stoppable "${layout[@]}" "" >"$tmp/eligible"
  mapfile -d '' -t fields <"$tmp/eligible"
  # Let the owner's pending stop take effect before starting a new desk.
  if [[ ${fields[0]} == desk ]]; then
    _review_stoppable "${layout[@]}" "${fields[1]}" >"$tmp/eligible"
    mapfile -d '' -t fields <"$tmp/eligible"
  fi
  trap - INT TERM HUP
  [[ ${fields[0]} == 0 ]] || exit "${fields[0]}"
  desk_ready="${fields[1]}"
  _review_unlock "$R_STACK/context"

  # Another gather can replace stack.json after unlock. Queue only the heads we prepared.
  for ((i = 2; i < ${#fields[@]}; i += 2)); do
    num="${fields[i]}" head_sha="${fields[i+1]}"
    dir="$R_STACK/pr-$num/$head_sha"
    _review_need pi
    _review_spawn "$dir/pass.log" "$(_review_self)" review-pr run "$num" --head "$head_sha" --stack "$R_STACK"
    started_dirs+=("$dir")
  done
  [[ "$desk_ready" != 1 || ${#started_dirs[@]} -gt 0 ]] || _review_spawn_summary

  run_compiled review-pr report -- "$R_STACK" "$url" "${started_dirs[@]}" \
    || die "could not report the review stack at $R_STACK; check stack.json and retry"
}

# --- bercail review-pr run ------------------------------------------------------

review_run() {
  local stack="" head="" n=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --stack | --head) [[ $# -ge 2 ]] || usage "error: $1 needs a value"
        if [[ "$1" == --stack ]]; then stack="$2"; else head="$2"; fi
        shift 2 ;;
      [0-9]*) n="$1"; shift ;;
      *) usage "error: unknown argument: $1" ;;
    esac
  done
  local -a load=()
  [[ -z "$stack" ]] || load+=(--stack "$stack")
  if [[ -n "$n" ]]; then
    load+=("$n")
    [[ -z "$head" ]] || load+=(--head "$head")
  fi
  _review_load "${load[@]}"
  if [[ -n "$n" || "$R_COUNT" -eq 1 ]]; then
    _review_take_over run-pass "$R_STACK" "$R_WT" "$(_review_self)" "$R_N" "$R_SHA"
  else
    # Every PR that is not thin, ready or running (src/reviewRun.ts).
    _review_take_over run-waiting "$R_STACK" "$R_WT" "$(_review_self)"
  fi
}

# --- ui -------------------------------------------------------------------------

# Show the review space's Stack tab (the bercail-review mod), or make it.
review_ui() {
  _review_load "$@"
  _review_take_over ui "$R_STACK" "$R_WT" "$(_review_self)"
}

# Re-review: gather the stack again, then run PR N's pass again (src/reviewRun.ts).
review_rereview() {
  _review_load "$@"
  _review_take_over rereview "$R_STACK" "$R_WT" "$(_review_self)" "$R_N" "$R_SOURCE" "$R_ROOT_URL"
}

review_usage() {
  cat <<'EOF'
Usage: bercail review-pr <command>

  <PR url or branch> [--no-run]
                        gather the whole stack into the root PR's run dir (named
                        on stderr first), one detached sibling worktree, and a
                        Herdr space. Thin PRs wait; the rest start. One line
                        of JSON lists thin flags and pass per PR. A single
                        thin PR still waits for: review-pr run. While the
                        stack gathers or a pass runs, it fails, naming the
                        stack dir, and prints the JSON of its last gather
  run [N]               N reviews that PR, even if thin. No N starts every
                        non-thin waiting pass in parallel (a stack of one runs
                        even if thin).
  card [N]              print the PR's card
  ui                    show the Stack tab (the bercail-review mod) in the
                        review space; needs the Herdr app
  state                 the stack, cards, and pass status as JSON (the mod's input)
  summarize             retry the desk's summary of an entirely ready stack
  select [N]            git switch --detach to that PR in the review worktree
  checkout [N]          the review worktree on that PR's branch (made at the head
                        if missing; never moves a branch of yours)
  rereview [N]          gather the stack again, then run that PR's pass again
  open [N]              a Review #N tab with tuicr pr N, seeded with the questions
  dir [N]               print the PR's run dir
  close [<PR url> | N] [--force]
                        remove the stack's worktree, run dir, and Herdr space
                        (desk and Stack tab). Refuses a worktree with local
                        changes unless --force. Nothing left to remove is fine.

run, card, ui, state, summarize, select, checkout, rereview, open, dir, and close take --stack DIR, or find the stack
from the review worktree they run in. N defaults to the stack's current PR;
close N finds the stack holding PR N for the checkout it runs in.
EOF
}

cmd_review_pr() {
  local sub="${1:-}"
  case "$sub" in
    ""|help|-h|--help) review_usage ;;
    run) shift; review_run "$@" ;;
    ui) shift; review_ui "$@" ;;
    summarize) shift; review_summarize "$@" ;;
    select | checkout | open) exec_compiled review-pr "$@" ;;
    rereview) shift; review_rereview "$@" ;;
    close) shift; exec_compiled review-pr close -- "$@" ;;
    *) review_start "$@" ;;
  esac
}
