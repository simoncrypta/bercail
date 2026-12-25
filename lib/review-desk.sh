#!/usr/bin/env bash
# shellcheck shell=bash
# One read-only Pi session, shown on the review space's desk and driven by the
# CLI. The reviewer is bstack's review.json argv: the judge's model, read-only
# tools, the pr-review rules, and review.ts, which keeps reads in the stack dir
# and, in the desk, takes the CLI's turns from desk/inbox/.

# RUN CMD ARGS...: a compiled command on the deployed reviewer, through run_compiled or
# exec_compiled, with the profile check of this lib/, so an update that swaps lib/
# meanwhile mixes no releases.
_review_deployed() {
  local run="$1" cmd="$2"
  shift 2
  "$run" review-pr "$cmd" -- "${BASH_SOURCE[0]%/*}/pi-log.sh" "${BSTACK_PI_DIR:-$BERCAIL_SHARE_DIR/pi}" "$@"
}

# CMD ARGS...: a compiled command that a caller may ask in an if, where an exit 130
# alone would let the caller carry on after a Ctrl-C.
_review_stoppable() {
  local rc=0
  # A command in the background ignores Ctrl-C. Node would not, nor would the hc it runs,
  # so there they get a process group of their own, which a Ctrl-C does not reach.
  # A TERM or HUP to it is passed on, and Bash's notice of the job goes nowhere.
  if (kill -INT "$BASHPID"); then
    (
      set -m
      "$@" &
      trap 'kill -TERM -- "-$!"; wait "$!"; exit 143' TERM HUP
      exec 2>/dev/null
      wait "$!"
    ) || rc=$?
  else
    "$@" || rc=$?
    ((rc != 130)) || kill -INT "$BASHPID"
  fi
  return "$rc"
}

# [SPACE]: the review desk's session, in a desk that runs it, started when there is
# none (src/reviewSession.ts). SPACE defaults to the one on the review worktree.
_review_desk_session() {
  _review_stoppable _review_deployed run_compiled desk-session "$R_STACK" "$R_WT" "${1:-}"
}

# CMD ARGS...: a compiled command on the deployed reviewer, as the last thing this shell
# does. In the background of a script it ignores Ctrl-C, which Node in the shell's place
# would not. There it is a job, in a group of its own as in _review_stoppable.
_review_take_over() {
  if ! (kill -INT "$BASHPID"); then
    _review_deployed exec_compiled "$@"
    return
  fi
  set -m
  _review_deployed exec_compiled "$@" &
  trap 'kill -TERM -- "-$!"; wait "$!" || exit 143' TERM
  trap 'kill -TERM -- "-$!"; wait "$!" || exit 129' HUP
  exec 2>/dev/null
  # Under set -m a job that is only stopped (SIGSTOP) ends a wait too.
  local rc=0
  while wait "$!" || rc=$?; kill -0 "$!"; do rc=0; sleep 0.1; done
  return "$rc"
}

# The stack's summary, from the review desk (src/reviewSummary.ts).
review_summarize() {
  _review_load "$@"
  _review_take_over summary "$R_STACK" "$R_WT" "$(_review_self)"
}

# Starts a summary when the stack needs one (src/reviewSummary.ts).
_review_spawn_summary() {
  _review_stoppable run_compiled review-pr spawn-summary -- "$R_STACK" "$(_review_self)"
}
