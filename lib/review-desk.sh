#!/usr/bin/env bash
# shellcheck shell=bash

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

# In the background of a script Bash ignores Ctrl-C, but Node in its place would not.
# There it is a job in a group of its own, which a Ctrl-C does not reach.
_review_take_over() {
  local previous="${!:-}"
  export BERCAIL_SELF BERCAIL_REVIEW_LIB="${BASH_SOURCE[0]%/*}"
  set -- exec_compiled review-pr "$@"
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
