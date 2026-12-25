#!/usr/bin/env bash
# shellcheck shell=bash
# What bash reads of the queue for heavy work (src/heavy.ts, bercail heavy): the
# scripts here that enter it, the bash doctor, and the routines' load check.

# shellcheck source=lib/toml.sh
source "$(dirname "${BASH_SOURCE[0]}")/toml.sh"

slot_dir() {
  printf '%s/bercail/test-slots' "${XDG_STATE_HOME:-$HOME/.local/state}"
}

# [tests] slots, 2 when unset.
slot_count() {
  local n
  n="$(toml_value "${BERCAIL_USER_CONFIG:-$HOME/.config/bercail/config.toml}" tests slots 2)"
  [[ "$n" =~ ^[1-9][0-9]*$ ]] && { printf '%s' "$n"; return 0; }
  printf 'bercail: [tests] slots must be a whole number above 0, not %s (~/.config/bercail/config.toml)\n' "$n" >&2
  return 1
}

# flock's status when someone else holds the file.
SLOT_BUSY=75

# True inside a job that holds a slot, or when there is no flock: the pid in the
# slot's line is one of our parents. As inside in src/heavy.ts: where that says
# yes and this no, a run starts itself again as a job without end
# (bercail-gi0v3). So parents come from /proc, or ps where there is none, and a
# run that can read neither counts as in its job.
slot_held() {
  local line="" holder stat pid=$BASHPID
  [[ "${BERCAIL_TEST_SLOT:-}" != none ]] || return 0
  [[ -n "${BERCAIL_TEST_SLOT:-}" ]] || return 1
  read -r line 2>/dev/null <"$BERCAIL_TEST_SLOT" || true
  [[ "$line" =~ ,\ pid\ ([0-9]+),\ since\ [0-9:]+$ ]] || return 1
  holder="${BASH_REMATCH[1]}"
  while ((pid > 1)); do
    [[ "$pid" != "$holder" ]] || return 0
    if { stat="$(<"${BERCAIL_PROC_DIR:-/proc}/$pid/stat")"; } 2>/dev/null; then
      # The parent is the second field after the name, which may hold ") ".
      stat="${stat##*) }"
      stat="${stat#* }"
      pid="${stat%% *}"
    else
      pid="$(ps -o ppid= -p "$pid" 2>/dev/null)" || true
      pid="${pid//[[:space:]]/}"
    fi
    [[ "$pid" =~ ^[0-9]+$ ]] || return 0
  done
  return 1
}

# slot_enter SCRIPT ARGS...: this checkout's SCRIPT (tests/run.sh) again as a job
# in the queue, in this process's place, unless it runs in one already.
slot_enter() {
  local root
  slot_held && return
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  exec bash "$root/bin/bercail" heavy --name "$1" -- bash "$root/$1" "${@:2}"
}

# The line of each job that holds a slot now. A file nobody locks is free,
# whatever it says.
slot_holders() {
  local file rc
  for file in "$(slot_dir)"/slot.*; do
    [[ -f "$file" ]] || continue
    rc=0
    flock -n -s -E "$SLOT_BUSY" "$file" true 2>/dev/null || rc=$?
    ((rc != SLOT_BUSY)) || cat "$file"
  done
}

# The line of each job waiting for one; a dead waiter's file goes.
slot_waiters() {
  local file pid
  for file in "$(slot_dir)"/wait.*; do
    [[ -f "$file" ]] || continue
    pid="${file##*.}"
    if kill -0 "$pid" 2>/dev/null; then cat "$file"; else rm -f "$file"; fi
  done
}

# doctor: who holds a slot and who waits for one, once a job here made the
# folder; a machine that never ran one has nothing to show.
doctor_test_slots() {
  local count holders waiters line
  [[ -d "$(slot_dir)" ]] || return 0
  log ""
  if ! count="$(slot_count 2>/dev/null)"; then
    log "Heavy work:"
    log "  invalid  [tests] slots = $(toml_value "$BERCAIL_USER_CONFIG" tests slots) (a whole number above 0)"
    return 0
  fi
  log "Heavy work (each bercail heavy job, test runs and lint included, takes a slot; [tests] slots = $count):"
  if ! command -v flock >/dev/null 2>&1; then
    log "  off  no flock here, so heavy jobs do not wait for one another"
    return 0
  fi
  # A file it cannot read fails cat; doctor goes on without its line.
  holders="$(slot_holders)" waiters="$(slot_waiters)" || true
  [[ -n "$holders$waiters" ]] || { log "  ok  all free"; return 0; }
  [[ -z "$holders" ]] || while IFS= read -r line; do log "  held  $line"; done <<<"$holders"
  [[ -z "$waiters" ]] || while IFS= read -r line; do log "  waiting  $line"; done <<<"$waiters"
}
