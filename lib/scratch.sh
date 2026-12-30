#!/usr/bin/env bash
# shellcheck shell=bash
# bercail scratch: each agent run's own TMPDIR, so the copies a judge or builder
# makes go where bercail can remove them. A run's folder is <root>/<pid>, with
# a lease <root>/.<pid> beside it, outside the agent's reach in its TMPDIR: a
# folder without one is not bercail's and stays. A managed run passes a shared
# lease lock to its descendants; a folder is removed once its pid is gone and no
# process holds that lock or has it as TMPDIR. For a legacy or non-cooperating
# holder the environment check is best effort. Nothing outside the root is removed.
# A sweep also clears what agents and their tools still leave in /tmp: this
# user's own entries there, once nothing in them changed or was read for a few
# days and no live process holds them (see the temp dir, below).
#
#   bercail scratch run -- CMD [ARGS...]   CMD with its own TMPDIR, removed when it exits
#   bercail scratch dir PID                make PID's folder and print it (the desk agent execs into PID)
#   bercail scratch sweep [--dry-run] [--days N]
#                                          remove the folders whose run has ended, and old /tmp entries

SCRATCH_USAGE='usage: bercail scratch run -- CMD [ARGS...] | dir PID | sweep [--dry-run] [--days N]'

# On disk, not in /tmp: /tmp is often a tmpfs that shares RAM, and a copy left
# there holds memory until reboot. Short, and not under HOME: a Unix socket
# path is at most 107 bytes, and a launcher nested in TMPDIR, then Chromium's
# org.chromium.Chromium.XXXXXX/SingletonSocket (45), must still fit. With uid
# 1000 and a 7-digit pid, TMPDIR is 29 bytes and leaves 78.
# BERCAIL_SCRATCH_ROOT stands in for it in tests.
scratch_root() {
  printf '%s' "${BERCAIL_SCRATCH_ROOT:-/var/tmp/bercail-$UID}"
}

# Everything in the root is bercail's only while nobody else can write there: a
# folder of this user's, not a link, with no group or other write.
_scratch_root_ok() {
  local private
  [[ -d "$1" && ! -L "$1" && -O "$1" ]] &&
    private="$(find "$1" -maxdepth 0 ! -perm /022 -print)" && [[ "$private" == "$1" ]]
}

# PID's folder, printed. One already there is reused, never emptied: it may
# still be in use.
scratch_dir() {
  local pid="$1" root dir
  [[ "$pid" =~ ^[0-9]+$ ]] || usage "error: $SCRATCH_USAGE"
  root="$(scratch_root)"
  if [[ ! -e "$root" && ! -L "$root" ]]; then
    mkdir -p "${root%/*}" || return 1
    mkdir -m 0700 "$root" 2>/dev/null || true
  fi
  _scratch_root_ok "$root" || return 1
  dir="$root/$pid"
  mkdir -m 0700 "$dir" 2>/dev/null || [[ -d "$dir" && ! -L "$dir" ]] || return 1
  : >"$root/.$pid" || return 1
  printf '%s' "$dir"
}

# Take a shared lock on DIR's lease, inherited by the command and its children.
# An exec keeps the descriptor, even when /proc hides that process's environment.
_scratch_share() {
  local lease="${1%/*}/.${1##*/}"
  command -v flock >/dev/null 2>&1 || return 1
  exec {SCRATCH_LOCK_FD}<"$lease" || return 1
  if ! flock -s "$SCRATCH_LOCK_FD" \
    || [[ ! "$lease" -ef "/dev/fd/$SCRATCH_LOCK_FD" || ! -d "$1" ]]; then
    exec {SCRATCH_LOCK_FD}<&- || true
    unset SCRATCH_LOCK_FD
    return 1
  fi
}

# Give this process, and what it execs or starts, DIR as its TMPDIR, its lease
# shared. bercail's dolt goes first on PATH: mise's shim would hand a Dolt
# server bd starts here a TMPDIR that goes with the run.
_scratch_enter() {
  _scratch_share "$1" || return 1
  export TMPDIR="$1"
  local dolt="$HOME/.local/bin/dolt"
  if [[ -x "$dolt" && ! "$(command -v dolt)" -ef "$dolt" ]] &&
    (source "$(dirname "${BASH_SOURCE[0]}")/detect.sh" && is_bercail_dolt "$dolt"); then
    export PATH="${dolt%/*}:$PATH"
  fi
}

# Release this wrapper's share. Its children keep theirs.
_scratch_unshare() {
  [[ "${SCRATCH_LOCK_FD:-}" =~ ^[0-9]+$ ]] || return 0
  exec {SCRATCH_LOCK_FD}<&- || true
  unset SCRATCH_LOCK_FD
}

# Only a run's own cleanup needs a separate session: Node resets ignored
# signals. With job control, (...) would lead a group and setsid would fork,
# so exec in $(...) to keep the waiting wrapper as the scanner's parent.
_scratch_finish() {
  local fd
  exec {fd}<"$1" || return 0
  [[ /dev/fd/$fd -ef /dev/fd/$2 ]] || return 0
  flock -n -x "$fd" 2>/dev/null || return 0
  if command -v setsid >/dev/null 2>&1; then
    set +o posix # which refuses a function named exec
    # shellcheck disable=SC2120 # exec_compiled passes them
    exec() { builtin exec setsid "$@"; }
  fi
  exec_compiled scratch ended "${1%/*}" "$$" --drop-fd "$fd" "$$"
}

# Pin the original inode before closing our share. Converting that share to
# exclusive would also convert the children's. Shep can retry on this same
# lease if a child outlives Pi; each attempt releases its lock when it exits.
_scratch_release() {
  local lease="${1%/*}/.${1##*/}" original i
  if [[ -f "$lease" && ! -L "$lease" && "$lease" -ef /dev/fd/$SCRATCH_LOCK_FD ]] &&
    exec {original}<"$lease" && [[ /dev/fd/$original -ef /dev/fd/$SCRATCH_LOCK_FD ]]; then
    _scratch_unshare
    for ((i = 0; i < ${2:-1}; i++)); do
      [[ "$lease" -ef /dev/fd/$original ]] || break
      : "$(_scratch_finish "$lease" "$original")"
      [[ -e "$1" && $# -gt 1 ]] || break
      sleep 0.1
    done
  else
    _scratch_unshare
  fi
  if [[ -n "${original:-}" ]]; then exec {original}<&-; fi
}

_scratch_each_ended() {
  local root parent="$BASHPID" child pid leases_PID results ack
  local -a flags=() leases
  root="$(scratch_root)"
  _scratch_root_ok "$root" || return 0
  [[ "$1" != 1 ]] || flags+=(--dry-run)
  # Keep the scanner in the sweep's group. Its first read keeps Bash from
  # closing the coprocess fds on a fast exit before we can read its results.
  local -
  set +m
  coproc leases {
    IFS= read -r _ || exit 1
    # Only the pid goes to the wrapper, never a helper's stdout.
    exec_compiled scratch leases "$root" "$parent" "${flags[@]}" 3>&1 >/dev/null
  } || return 1
  child=$leases_PID
  # Keep the caller's fds intact: even a PIPE trap may write to one.
  # Acknowledge a line only once the write and any trap have returned.
  exec {results}<&"${leases[0]}" || return 1
  ack=${leases[1]}
  printf '\n' >&"$ack"
  while IFS= read -ru "$results" pid; do
    if [[ "$1" == 1 ]]; then log "would remove $root/$pid"; else info "removed $root/$pid"; fi
    printf '\n' >&"$ack" || break
  done
  exec {results}<&-
  wait "$child"
}

# --- the temp dir ---
# Agents and their tools still leave files in /tmp, often a tmpfs that holds
# RAM, and systemd-tmpfiles clears it only after 10 days. Each sweep, at every
# recorded desk's start and end, also removes this user's own entries there
# that nothing changed or read for SCRATCH_TMP_DAYS days and that no live
# process holds. When it cannot tell, it keeps the entry. It cannot see into a
# process of this user's that keeps its /proc entries closed (a non-dumpable
# one), and an entry opened or changed between its look and its rm still goes;
# that process keeps its open file. BERCAIL_TMP_ROOT stands in for /tmp in tests.

SCRATCH_TMP_DAYS=2

# Skip an absent temp folder silently. Without 64 spare descriptors, Bash's
# own reads can also fail silently: a glob finds nothing, and a $( ) succeeds.
_scratch_tmp_can_scan() {
  [[ -d "$1" && ! -L "$1" ]] || return 1
  local limit
  local -a open=(/proc/self/fd/*)
  limit="$(ulimit -Sn)" || return 1
  [[ "$limit" == unlimited ]] || { [[ "$limit" =~ ^[0-9]+$ ]] && ((limit - ${#open[@]} >= 64)); }
}

# Removes the old entries and records what it did; with DRY 1, only lists them.
# With flock and XDG_RUNTIME_DIR, when several desks end together, one sweeps
# and the others skip.
_scratch_tmp_sweep() {
  local dry="$1" days="$2" root="${BERCAIL_TMP_ROOT:-/tmp}" fd gate rc=0 parent="$BASHPID" started record tmp
  local -a lock=()
  if [[ "$dry" -eq 1 ]]; then
    if _scratch_tmp_can_scan "$root"; then
      run_compiled scratch old "$root" "$days" --dry-run || rc=$?
      [[ "$rc" == 1 || "$rc" == 127 ]] || return "$rc"
    fi
    log "would remove 0 entries from $root older than $days days"
    return 0
  fi
  if [[ -n "${XDG_RUNTIME_DIR:-}" ]] && command -v flock >/dev/null 2>&1; then
    # Converting exclusive to shared is not atomic. Admit one sweep at a
    # time, and only if no writer from a previous sweep is still working.
    exec {gate}>>"$XDG_RUNTIME_DIR/bercail-tmp-sweep.gate" || return 0
    flock -n "$gate" || return 0
    exec {fd}>"$XDG_RUNTIME_DIR/bercail-tmp-sweep.lock" || return 0
    flock -n "$fd" || return 0
    flock -n -s "$fd" || return 0
    lock=(--lock "$XDG_RUNTIME_DIR/bercail-tmp-sweep.lock")
  fi
  if _scratch_tmp_can_scan "$root"; then
    # Only the startup byte goes into the substitution. Output goes straight
    # to the caller, and a stuck scanner inherits neither lock.
    {
      started="$(
        if [[ -n "${fd:-}" ]]; then exec {gate}>&- {fd}>&-; fi
        exec_compiled scratch old "$root" "$days" --parent "$parent" --started-fd 3 "${lock[@]}" 3>&1 >&4
      )" || rc=$?
    } 4>&1
    [[ -z "$started" ]] || return "$rc"
  fi
  # No scanner (missing root, too few fds, missing or broken Node): don't
  # leave the last sweep's count in doctor.
  record="${XDG_STATE_HOME:-$HOME/.local/state}/bercail/tmp-sweep.json"
  mkdir -p "${record%/*}" && tmp="$(mktemp "$record.XXXXXX")" || return 0
  jq -n --arg root "$root" --argjson days "$days" \
    '{at: (now | todate), root: $root, days: $days, removed: 0}' >"$tmp" \
    && mv "$tmp" "$record" || rm -f "$tmp"
}

# Leave the worktree before find and rm can race cleanup, but only after
# Bash startup and library lookup have run in the desk's folder. Keep that
# directory open so the temp sweep still spares a desk under /tmp by inode.
_scratch_leave_desk() {
  local desk_fd dir rc=0
  [[ ":$PATH:" != *:[!/]* ]] || return 0
  for dir in "${BERCAIL_TMP_ROOT:-}" "${BERCAIL_SCRATCH_ROOT:-}" "${TMPDIR:-}" \
    "$HOME" "${XDG_STATE_HOME:-}" "${XDG_RUNTIME_DIR:-}" "${BASH_ENV:-}"; do
    [[ -z "$dir" || "$dir" == /* ]] || return 0
  done
  # The holder scan resolves the initial TMPDIR against our cwd, even if a
  # startup hook replaced it. Move only on a definite non-match.
  LC_ALL=C grep -zq '^TMPDIR=[^/]' "/proc/$BASHPID/environ" 2>/dev/null || rc=$?
  [[ "$rc" == 1 ]] || return 0
  # shellcheck disable=SC2034 # Held until the sweep exits.
  exec {desk_fd}<. || return 0
  cd /
}

scratch_sweep() {
  local dry=0 days="$SCRATCH_TMP_DAYS" rc=0
  # Keep locks and the doctor record with the lease even if a probe moves its scan roots.
  if [[ -n "${BERCAIL_PROOF_DIR:-}" ]]; then
    export XDG_RUNTIME_DIR="$BERCAIL_PROOF_DIR" XDG_STATE_HOME="$BERCAIL_PROOF_DIR/state"
  fi
  [[ "${BERCAIL_DESK_SWEEP:-}" != 1 ]] || _scratch_leave_desk
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --dry-run) dry=1; shift ;;
      --days) days="${2:-}"; shift 2 || shift $# ;;
      --days=*) days="${1#*=}"; shift ;;
      *) usage "error: $SCRATCH_USAGE" ;;
    esac
  done
  [[ "$days" =~ ^[1-9][0-9]{0,3}$ && "$days" -le 3650 ]] || usage "error: --days takes a whole number of days, 1 to 3650: $days"
  _scratch_each_ended "$dry" || rc=1
  _scratch_tmp_sweep "$dry" "$days"
  return "$rc"
}

# Runs in the foreground, so a TUI keeps the terminal. A signal's trap waits for
# CMD to end, so the folder outlives CMD's last write. Only proof roles require
# a lease: their nested scratch commands must not use the person's roots.
scratch_run() {
  local dir="" rc=0 problem=""
  [[ "${1:-}" != -- ]] || shift
  [[ $# -gt 0 ]] || usage "error: $SCRATCH_USAGE"
  if dir="$(scratch_dir "$$")"; then
    if _scratch_enter "$dir"; then
      # shellcheck disable=SC2064 # dir is fixed now
      # A second signal must not end the release that the first one began.
      trap "trap '' HUP INT TERM; _scratch_release $(printf '%q' "$dir")" EXIT
      trap 'exit 129' HUP
      trap 'exit 130' INT
      trap 'exit 143' TERM
    else
      problem="no safely locked scratch folder under $(scratch_root)"
    fi
  else
    problem="no scratch folder under $(scratch_root)"
  fi
  if [[ "${BERCAIL_ROLE:-}" == judge || "${BERCAIL_ROLE:-}" == builder ]]; then
    [[ -z "$problem" ]] || die "$problem; check permissions and flock before starting the $BERCAIL_ROLE"
    BERCAIL_PROOF_DIR="$dir" BERCAIL_SCRATCH_ROOT="$dir" BERCAIL_TMP_ROOT="$dir/tmp" "$@" || rc=$?
  else
    [[ -z "$problem" ]] || warn "$problem; $1 runs on TMPDIR=${TMPDIR:-/tmp}"
    "$@" || rc=$?
  fi
  exit "$rc"
}

cmd_scratch() {
  local sub="${1:-}"
  shift || true
  case "$sub" in
    run) scratch_run "$@" ;;
    dir) [[ $# -eq 1 ]] || usage "error: $SCRATCH_USAGE"; scratch_dir "$1" ;;
    sweep) scratch_sweep "$@" ;;
    *) usage "error: $SCRATCH_USAGE" ;;
  esac
}
