#!/usr/bin/env bash
# shellcheck shell=bash
# One read-only Pi session, shown on the review space's desk and driven by the
# CLI. The reviewer is bstack's review.json argv: the judge's model, read-only
# tools, the pr-review rules, and review.ts, which keeps reads in the stack dir
# and, in the desk, takes the CLI's turns from desk/inbox/.

# SIGNAL STATUS, under _review_take_over: pass SIGNAL to its job, if there is one yet, and
# exit with STATUS.
_review_stop() {
  trap '' TERM HUP
  if [[ ${!:-} != "$previous" ]]; then
    kill -"$1" -- "-$!" 2>/dev/null || :
    wait -f "$!" || :
  fi
  exit "$2"
}

# CMD ARGS...: a compiled command on the deployed reviewer, as the last thing this shell
# does, with the profile check of this lib/, so an update that swaps lib/ meanwhile mixes
# no releases. In the background of a script it ignores Ctrl-C, which Node in the shell's
# place would not. There it is a job in a group of its own, which a Ctrl-C does not reach.
_review_take_over() {
  local previous="${!:-}"
  set -- exec_compiled review-pr "$1" "${BASH_SOURCE[0]%/*}/pi-log.sh" "${BSTACK_PI_DIR:-$BERCAIL_SHARE_DIR/pi}" \
    "$BERCAIL_SELF" "${@:2}"
  if ! (kill -INT "$BASHPID"); then
    "$@"
    return
  fi
  # Before the fork, so a stop cannot miss the job: $! changes there.
  trap '_review_stop TERM 143' TERM
  trap '_review_stop HUP 129' HUP
  set -m
  "$@" &
  # Bash's notice of the job goes nowhere.
  exec 2>/dev/null
  # Under set -m a job that is only stopped (SIGSTOP) ends a plain wait too.
  wait -f "$!"
}
