#!/usr/bin/env bash
# shellcheck shell=bash

# SIGNAL STATUS, under _review_take_over: pass SIGNAL to its job, if there is one yet, and
# exit with STATUS.
_review_stop() {
  trap '' TERM HUP TSTP CONT
  if [[ ${!:-} != "$previous" ]]; then
    kill -"$1" -- "-$!" 2>/dev/null || :
    # A stopped pass cannot handle TERM or HUP until it runs again.
    if [[ $command == run ]]; then kill -CONT -- "-$!" 2>/dev/null || :; fi
    wait -f "$!" || :
  fi
  exit "$2"
}

# Stay awake: a CONT just before a self-STOP would be lost. A second trap
# can interrupt the first, so check what was requested again after each send.
_review_relay() {
  local signal
  while [[ ${!:-} != "$previous" && $sent != "$requested" ]]; do
    signal="$requested"
    kill -"$signal" -- "-$!" 2>/dev/null || :
    sent="$signal"
  done
}

# In the background of a script Bash ignores Ctrl-C, but Node in its place would not.
# There it is a job in a group of its own, which a Ctrl-C does not reach.
_review_take_over() {
  local previous="${!:-}" command="${1:-}" input output status requested=CONT sent=CONT
  export BERCAIL_SELF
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
    trap 'requested=TSTP; _review_relay' TSTP
    trap 'requested=CONT; _review_relay' CONT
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
    # The pass has its own group now. Don't let Bash's job control react
    # to its stop while we are handling the signal that interrupted wait.
    set +m
    _review_relay
  else
    "$@" &
  fi
  # Bash's notice of the job goes nowhere.
  exec 2>/dev/null
  while :; do
    status=0
    wait -f "$!" || status=$?
    # A signal can interrupt wait even if its trap ran before this wait.
    if (( status <= 128 )) || ! kill -0 "$!"; then return "$status"; fi
  done
}
