#!/usr/bin/env bash
# shellcheck shell=bash
# Shep, bercail's orchestrator, in the Herdr app's Shep view: Pi in its own
# folder and session, on bercail's Pi models, with Shep's rules (shep/SHEP.md).
#
#   bercail shep run                       what the Shep view's terminal runs
#   bercail shep status
#   bercail shep bg --issue ID [--cwd DIR] a background Shep: waits and reports
#   bercail shep diagram [FILE]            a diagram Shep did not write, without its links
#   bercail shep discuss Qn@rev            what the Discuss modal's terminal runs
#   bercail shep repos | brief | board | queue | remember | forget | list | mistake   (lib/shep-context.sh)

# shellcheck source=lib/shep-context.sh
source "$(dirname "${BASH_SOURCE[0]}")/shep-context.sh"
# shellcheck source=lib/scratch.sh
source "$(dirname "${BASH_SOURCE[0]}")/scratch.sh"

SHEP_USAGE="usage: bercail shep run | status | chats [SESSION:ENTRY] | runtime | outcomes [--repo DIR] [--limit N] [--json] | task dispatch (JSON stdin) | bg --issue ID [--cwd DIR] | discuss Qn@rev | repos [--json] | brief ISSUE [--repo DIR] [--budget CHARS] | history ISSUE [--repo DIR] [--json | --all] | hold ISSUE --repo DIR (--reason TEXT BLOCKER... | --clear) | board [--json] | queue [--repo DIR] [--json] | remember \"RULE\" [--scope SCOPE] [--replaces \"NUMBERED LINE FROM LIST\"] | forget N | list | mistake KEY \"WHAT\" [--group ID] [--repo DIR] [--issue ID] | mistake group ID \"NAME\" --against process|tool|conduct [KEY...] | mistake list | diagram [FILE] | questions [--json [--all]] | question create|revise|advise|reply|answer|withdraw|get|proposal|check|thread|panel|expire|waiting|discuss|closed|push-approval|policy-trust"

shep_state_dir() {
  printf '%s/bercail/shep' "${XDG_STATE_HOME:-$HOME/.local/state}"
}

shep_share_dir() {
  printf '%s/shep' "${BERCAIL_SHARE_DIR:-$HOME/.local/share/bercail}"
}

_shep_err() {
  printf 'bercail shep: %s\n' "$*" >&2
}

# The follower's helpers that bash still calls, under their old names until
# their callers are ported: the routines (notify_handoffs_file) and update
# (notify_restart_follower).

# The handoff records: one JSON line a desk, its path, branch, issue and stage.
notify_handoffs_file() {
  printf '%s/bercail/handoffs.jsonl' "${XDG_STATE_HOME:-$HOME/.local/state}"
}

# The desk follower (bercail notify run, the hidden hc terminal bercail-notify)
# keeps running the bercail it started with. After an update, end it; Shep or
# the desk mod starts the new one within a minute. The follower is --rm, so `hc kill`
# exits not_found once it's gone: check, don't trust the code.
_notify_follower_live() {
  "${HC_BIN:-hc}" get bercail-notify --json 2>/dev/null </dev/null | jq -e '.state == "live"' >/dev/null 2>&1
}

notify_restart_follower() {
  local probe
  # An older CLI needs the Bash fallback. Never retry once the kill may have run.
  if [[ "$OSTYPE" == linux* && "$(detect_os)" == linux ]] &&
    probe="$(run_compiled install restart-follower probe </dev/null 2>/dev/null)" &&
    [[ "$probe" == install-restart-follower-v1 ]]; then
    HC_BIN="${HC_BIN:-hc}" run_compiled install restart-follower run </dev/null || true
    return 0
  fi
  _notify_follower_live || return 0
  "${HC_BIN:-hc}" kill bercail-notify >/dev/null 2>&1 </dev/null || true
  if _notify_follower_live; then
    printf 'could not restart the notify follower; run: hc kill bercail-notify\n' >&2
  else
    printf 'restarted the notify follower (hc terminal bercail-notify)\n'
  fi
  return 0
}

# The path of bstack's lead.json, which supplies the shared extensions.
_shep_lead() {
  local lead="${BSTACK_PI_DIR:-${BERCAIL_SHARE_DIR:-$HOME/.local/share/bercail}/pi}/lead.json" guard
  guard="$(jq -er 'select(type == "array" and .[0] == "pi" and
      (index("--model") as $i | $i == null or (.[$i + 1] | type == "string" and . != "")))
    | . as $a | first(range(1; length) | select($a[. - 1] == "-e" and ($a[.] | test("^/(.*/)?guard\\.ts$"))) | $a[.])' "$lead" 2>/dev/null)" \
    || { _shep_err "bstack's lead profile $lead is missing, or names no model or guard; run bercail update"; return 1; }
  [[ -f "$guard" && -r "$guard" ]] || { _shep_err "the guard $guard is missing; run bercail update"; return 1; }
  printf '%s' "$lead"
}

# Pi that fails leaves its message on screen until Enter.
_shep_ended() {
  local code="$1"
  [[ "$code" -eq 0 ]] && return 0
  printf '\nShep (pi) exited with code %s. Press Enter to close.\n' "$code" >&2
  read -r _ || true
  return 0
}

# Seconds a stopped Pi has to exit on SIGTERM before it is killed.
SHEP_STOP_GRACE="${BERCAIL_SHEP_STOP_GRACE:-5}"
[[ "$SHEP_STOP_GRACE" =~ ^(0|[1-9][0-9]{0,3})$ ]] || SHEP_STOP_GRACE=5

# Every live process at or under pid ROOT, one "pid start" per line. The start
# time (to the second) is what tells a pid the system reused from the process
# that had it. Fails when ps does.
_shep_tree() {
  LC_ALL=C ps -A -o pid=,ppid=,stat=,lstart= | awk -v root="$1" '
    $3 !~ /^Z/ { up[$1] = $2; start[$1] = $4 " " $5 " " $6 " " $7 " " $8 }
    END { for (p in up) { q = p; while (q != root && q in up) q = up[q]; if (q == root) print p, start[p] } }'
}

# The pids in TREE (from _shep_tree) still alive as the same process.
_shep_alive() {
  LC_ALL=C ps -A -o pid=,stat=,lstart= | awk 'NR == FNR { want[$0]; next }
    $2 !~ /^Z/ && ($1 " " $3 " " $4 " " $5 " " $6 " " $7) in want { print $1 }' <(printf '%s\n' "$1") -
}

# TERM to Pi at PID, then SIGKILL to whatever of it and its helpers still runs
# SHEP_STOP_GRACE seconds later: a Pi stuck after a provider switch ignores
# TERM. Helpers are what ps shows under Pi at the first look, taken before the
# TERM because a helper leaves Pi's tree once Pi dies, and at the last look,
# while Pi is the same process. A pid gets a signal only while ps shows it
# with the start time first seen. Prints the pids it sent SIGKILL. Without ps
# it does nothing.
_shep_pi_stop() {
  local pid="$1" tree root last left end p
  tree="$(_shep_tree "$pid")" || return 0
  root="$(grep "^$pid " <<<"$tree")" || return 0
  kill -TERM "$pid" 2>/dev/null || true
  # SECONDS counts whole seconds, so <= waits the full grace, up to a second more.
  end=$((SECONDS + SHEP_STOP_GRACE))
  while ((SECONDS <= end)); do
    left="$(_shep_alive "$tree")" || return 0
    [[ -n "$left" ]] || return 0
    sleep 0.1
  done
  last="$(_shep_tree "$pid")" || last=""
  ! grep -qxF "$root" <<<"$last" || tree+=$'\n'"$last"
  left="$(_shep_alive "$tree")" || return 0
  for p in $left; do
    kill -KILL "$p" 2>/dev/null && printf '%s\n' "$p"
  done
  return 0
}

# Runs Pi in DIR as a job, not in the foreground: bash holds a trap until its
# foreground child exits, so a stop could not reach Pi. The job keeps the
# terminal (its stdin, the foreground group) and gets INT and QUIT back, which
# bash ignores in a job. A stop (HUP, INT or TERM) runs _shep_pi_stop in a
# process group of its own: hc kill SIGKILLs the terminal's group a second
# after its hangup, wrapper included, and the stop must outlive that to kill a
# stuck Pi's helpers. Only a wrapper that survives prints the note and returns
# 128 + the signal, with SHEP_PI_STOPPED set; otherwise Pi's status.
_shep_pi_job() {
  local dir="$1" pid code=0 left end
  shift
  SHEP_PI_STOPPED=""
  trap 'SHEP_PI_STOPPED=HUP' HUP
  trap 'SHEP_PI_STOPPED=INT' INT
  trap 'SHEP_PI_STOPPED=TERM' TERM
  (cd "$dir" && trap - INT QUIT && exec "$@") <&0 &
  pid=$!
  # A trapped signal ends the wait at once. One that came before it is in the
  # flag; one in the instant between the check and the wait is missed.
  [[ -n "$SHEP_PI_STOPPED" ]] || wait "$pid" || code=$?
  if [[ -n "$SHEP_PI_STOPPED" ]]; then
    trap '' HUP INT TERM
    # Bash's job notices ("Killed") go to /dev/null; the note goes to fd 3.
    {
      left="$(exec </dev/null; set -m; _shep_pi_stop "$pid" & wait "$!")"
      left="${left//$'\n'/ }"
      # The stop could not see Pi (no ps). This shell's job table still knows
      # it, Pi being its only job: kill %+ signals Pi only while bash has not
      # reaped it.
      if [[ -n "$(jobs -rp)" ]]; then
        kill -TERM %+ 2>/dev/null || true
        end=$((SECONDS + SHEP_STOP_GRACE))
        while [[ -n "$(jobs -rp)" ]] && ((SECONDS <= end)); do sleep 0.1; done
        [[ -z "$(jobs -rp)" ]] || ! kill -KILL %+ 2>/dev/null || left="${left:+$left }$pid"
      fi
      [[ -z "$left" ]] || _shep_err "force-kill: sent SIGKILL ${SHEP_STOP_GRACE}s after Pi's SIGTERM to pids $left" 2>&3 || true
      wait "$pid" || true
    } 3>&2 2>/dev/null
    code=$((128 + $(kill -l "$SHEP_PI_STOPPED")))
  fi
  trap - HUP INT TERM
  return "$code"
}

# What the Shep view's terminal runs.
shep_run() {
  local state dir="" code=0
  local -a argv
  if ! command -v pi >/dev/null 2>&1; then
    _shep_err "Pi is not installed; install it with: mise use -g pi (or run: bercail bstack setup)"
    _shep_ended 1
    return 0
  fi
  state="$(shep_state_dir)"
  # Only argv goes through the pipe. An empty result leaves the profile error on screen.
  mapfile -d '' -t argv < <(_shep_context start "$BSTACK_PI_BRIDGE_RESERVE")
  wait "$!" || return $?
  if [[ ${#argv[@]} -eq 0 ]]; then
    _shep_ended 1
    return 0
  fi
  # Its own TMPDIR, removed when Shep exits, as a desk's is: bercail scratch
  # run's steps, here, so that Pi stays the job a stop signals.
  if dir="$(scratch_dir "$$")"; then
    if ! _scratch_enter "$dir"; then
      dir=""
      _shep_err "no safely locked scratch folder under $(scratch_root); Pi runs on TMPDIR=${TMPDIR:-/tmp}"
    fi
  else
    _shep_err "no scratch folder under $(scratch_root); Pi runs on TMPDIR=${TMPDIR:-/tmp}"
  fi
  _shep_pi_job "$state/workspace" "${argv[@]}" || code=$?
  # A child Pi started as Shep was killed may hold the folder briefly; one
  # that holds it longer leaves it to bercail scratch sweep.
  # A terminal that closes signals twice: the second must not end the release.
  if [[ -n "$dir" ]]; then
    trap '' HUP INT TERM
    _scratch_release "$dir" 10
    trap - HUP INT TERM
  fi
  # A stop closes the terminal; nobody is there to press Enter.
  [[ -n "$SHEP_PI_STOPPED" ]] && return "$code"
  _shep_ended "$code"
}

# Install Shep's package: its rules, the background Shep's brief, and Pi extensions.
deploy_shep() {
  local src share probe rel
  local -a args=() pi=(background.ts inbox.ts follower.ts compaction.ts questions.ts question-commands.ts question-target.ts question-cli.ts discuss.ts land-chain.ts guard-sweep.ts fold.ts)
  install_src_dir src
  src+=/shep
  share="$(shep_share_dir)"
  [[ "$DRY_RUN" -ne 1 ]] || args+=(--dry-run)
  args+=(-- "$src" "$share" "${pi[@]}")
  # The deploying library owns the list, even when the CLI predates it.
  if [[ "$OSTYPE" == linux* && "$(detect_os)" == linux ]] &&
    ! shopt -q nocasematch && probe="$(run_compiled install shep probe "${args[@]}" </dev/null 2>/dev/null)" &&
    [[ "$probe" == install-shep-v1 ]]; then
    run_compiled install shep copy "${args[@]}" </dev/null
    return
  fi
  # pi/ holds only what this installs, so a file a release dropped goes with it.
  prune_for_deploy "$share/pi" "${pi[@]}"
  for rel in SHEP.md BACKGROUND.md "${pi[@]/#/pi/}"; do
    copy_file "$src/$rel" "$share/$rel"
  done
}

# Use this checkout's helper, or the deployed sibling of lib/ for an installed CLI.
shep_question() {
  local script
  script="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/shep/pi/question-cli.ts"
  command -v node >/dev/null 2>&1 || { _shep_err "question commands need Node (installed with Pi)"; return 1; }
  # [shep] decision_timeout: the minutes a reversible question waits before it defaults.
  BERCAIL_SHEP_STATE="$(shep_state_dir)" BERCAIL_SHEP_BIN="${BERCAIL_SELF:-bercail}" \
    BERCAIL_SHEP_DECISION_TIMEOUT="$(toml_value "$BERCAIL_USER_CONFIG" shep decision_timeout)" node "$script" "$@"
}

cmd_shep() {
  case "${1:-status}" in
    run) shep_run ;;
    status) run_compiled shep status ;;
    # [shep] spawn_timeout: the seconds dispatch gives handoff-spawn to start a desk.
    task) shift; BERCAIL_SPAWN_TIMEOUT="$(toml_value "$BERCAIL_USER_CONFIG" shep spawn_timeout)" \
      run_compiled shep task "$@" ;;
    runtime) run_compiled shep runtime ;;
    chats) run_compiled shep "$@" ;;
    outcomes) shift; run_compiled shep outcomes "$@" ;;
    # Keep Pi a direct child of the terminal's process.
    discuss) exec_compiled shep context -- "$@" ;;
    bg | repos | brief | history | hold | board | board-snapshot | queue | queue-snapshot | remember | forget | list | mistake)
      _shep_context "$@" ;;
    lead) _shep_lead ;;
    # Read-only inputs to the compiled board, which runs each with a time limit.
    stale-code) run_compiled shep "$@" ;;
    board-routines) run_compiled routine board ;;
    diagram)
      # Open the file here: Node replaces non-UTF-8 bytes in argv and can read a different file.
      local src="${2:--}"
      [[ $# -le 2 ]] || usage "bercail shep: usage: bercail shep diagram [FILE] (stdin without one)"
      [[ "$src" == - || -r "$src" ]] || { _shep_err "cannot read $src; pass a Mermaid file, or the diagram on stdin"; return 1; }
      cat -- "$src" | (
        # Node reopens closed descriptors on writable /dev/null. Keep writes failing instead.
        { : 3>&1; } 2>/dev/null || exec 1</dev/null
        : 3>&2 || exec 2</dev/null
        exec_compiled shep diagram
      ) ;;
    # --json is what waits on the person; --json --all the whole ledger.
    questions) shift
      case "$#:${1:-}:${2:-}" in
        1:--json:) shep_question pending ;;
        2:--json:--all | 2:--all:--json) shep_question json ;;
        0::) shep_question list ;;
        *) usage "bercail shep: usage: bercail shep questions [--json [--all]]" ;;
      esac ;;
    question) shift; shep_question "$@" ;;
    *) usage "bercail shep: $SHEP_USAGE" ;;
  esac
}
