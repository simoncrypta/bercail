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

# A Ctrl-Z interrupts wait. Pause the job before stopping this shell, then
# resume it when the caller's group gets CONT and wait again.
_review_pause() {
  paused=1
  if [[ ${!:-} != "$previous" ]]; then kill -TSTP -- "-$!" 2>/dev/null || :; fi
  kill -STOP "$BASHPID"
  if [[ ${!:-} != "$previous" ]]; then kill -CONT -- "-$!" 2>/dev/null || :; fi
}

# In the background of a script Bash ignores Ctrl-C, but Node in its place would not.
# There it is a job in a group of its own, which a Ctrl-C does not reach.
_review_take_over() {
  local previous="${!:-}" command="${1:-}" input output paused status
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
  if [[ "$command" == run ]]; then
    trap _review_pause TSTP
    # As Node does on startup, fill closed descriptors before copying them.
    [[ -e /dev/fd/0 ]] || exec </dev/null
    [[ -e /dev/fd/1 ]] || exec >/dev/null
    exec {input}<&0 {output}>&1
    # KILL cannot be trapped. Only this shell holds the pipe's write end.
    # Keep a reader in the pass's group, awake even while the pass is paused.
    coproc {
      set +m
      local group="$BASHPID"
      {
        trap '' TSTP TERM HUP
        TMOUT=0 read -r _ || :
        # A normal wait already reaped the leader. Its nohup summary may
        # still share this group on hosts without setsid.
        if kill -0 "$group"; then kill -KILL -- "-$group"; fi
      } <&0 >/dev/null 2>&1 &
      exec 0<&"$input" 1>&"$output" {input}<&- {output}>&-
      "$@"
    }
  else
    "$@" &
  fi
  # Bash's notice of the job goes nowhere.
  exec 2>/dev/null
  while :; do
    paused=0 status=0
    wait -f "$!" || status=$?
    (( paused )) || return "$status"
  done
}
