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
  [[ -d "$1" && ! -L "$1" && -O "$1" && -z "$(find "$1" -maxdepth 0 -perm /022)" ]]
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

# rm -rf needs write access to each folder, and tests leave read-only ones.
# Only folders: chmod on a file would change a hard-linked file outside too.
# find does not follow links, and rm -rf removes a link, not its target. Neither
# crosses into a file system mounted inside.
_scratch_rm() {
  find "$1" -xdev -type d ! -perm -u+w -exec chmod u+w {} + 2>/dev/null || true
  rm -rf --one-file-system "$1"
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

# Release this wrapper's share. Its children keep theirs.
_scratch_unshare() {
  [[ "${SCRATCH_LOCK_FD:-}" =~ ^[0-9]+$ ]] || return 0
  exec {SCRATCH_LOCK_FD}<&- || true
  unset SCRATCH_LOCK_FD
}

# Take an exclusive lock for a final holder check and possible removal. Keep
# its descriptor open in SCRATCH_DROP_FD until _scratch_untake, so no new run
# can share the lease in between. Without flock, no leased folder is removed.
_scratch_take() {
  local lease="${1%/*}/.${1##*/}"
  unset SCRATCH_DROP_FD
  command -v flock >/dev/null 2>&1 || return 1
  [[ -f "$lease" ]] || return 1
  exec {SCRATCH_DROP_FD}<"$lease" || return 1
  if ! flock -n -x "$SCRATCH_DROP_FD" 2>/dev/null \
    || [[ ! "$lease" -ef "/dev/fd/$SCRATCH_DROP_FD" ]]; then
    _scratch_untake
    return 1
  fi
}

_scratch_untake() {
  [[ "${SCRATCH_DROP_FD:-}" =~ ^[0-9]+$ ]] || { unset SCRATCH_DROP_FD; return 0; }
  exec {SCRATCH_DROP_FD}<&- || true
  unset SCRATCH_DROP_FD
}

# The pids under ROOT whose run has ended and whose folder no process has as
# TMPDIR, one a line: every lease's, or PID's. Only for $(...): replace its shell
# so it cannot hold the desk's TMPDIR. A run's release must survive a second
# signal to the group, even though Node resets the signal the shell ignores.
_scratch_ended() {
  if command -v setsid >/dev/null 2>&1; then
    set +o posix # which refuses a function named exec
    # shellcheck disable=SC2120 # exec_compiled passes them
    exec() { builtin exec setsid "$@"; }
  fi
  exec_compiled scratch ended "$1" "$$" "${@:2}"
}

# Removes DIR and its lease, once the root is checked again: the run could have
# swapped it for a link. A lease whose folder is gone goes too.
_scratch_drop() {
  local dir="$1" root="${1%/*}" lease="${1%/*}/.${1##*/}"
  _scratch_root_ok "$root" && [[ -f "$lease" ]] || return 1
  if [[ "${SCRATCH_DROP_FD:-}" =~ ^[0-9]+$ ]] && [[ ! "$lease" -ef "/dev/fd/$SCRATCH_DROP_FD" ]]; then
    return 1
  fi
  if [[ -d "$dir" && ! -L "$dir" ]]; then
    _scratch_rm "$dir"
  elif [[ -e "$dir" || -L "$dir" ]]; then
    return 1
  fi
  if [[ "${SCRATCH_DROP_FD:-}" =~ ^[0-9]+$ ]] && [[ ! "$lease" -ef "/dev/fd/$SCRATCH_DROP_FD" ]]; then
    return 1
  fi
  rm -f "$lease"
}

# A run's own end: its folder goes unless something still holds it, which the
# next sweep then removes once it has ended.
_scratch_release() {
  _scratch_unshare
  _scratch_take "$1" || return 0
  [[ "$(_scratch_ended "${1%/*}" "${1##*/}")" != "${1##*/}" ]] || _scratch_drop "$1" || true
  _scratch_untake
}

# Calls FN with each leased folder whose run has ended. The first look, at all of
# them, takes no lock: it only says which leases to lock and look at again.
_scratch_each_ended() {
  local fn="$1" root pids pid
  root="$(scratch_root)"
  _scratch_root_ok "$root" || return 0
  pids="$(_scratch_ended "$root")" || return 1
  for pid in $pids; do
    if _scratch_take "$root/$pid" && [[ "$(_scratch_ended "$root" "$pid")" == "$pid" ]]; then
      "$fn" "$root/$pid"
    fi
    _scratch_untake
  done
  return 0
}

_scratch_remove() {
  _scratch_drop "$1" && info "removed $1"
  return 0
}

_scratch_would_remove() {
  log "would remove $1"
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

scratch_tmp_root() {
  printf '%s' "${BERCAIL_TMP_ROOT:-/tmp}"
}

# What the last sweep of the temp dir did, for doctor.
_scratch_tmp_record() {
  printf '%s' "${XDG_STATE_HOME:-$HOME/.local/state}/bercail/tmp-sweep.json"
}

# 0 when this process has 64 file descriptors to spare. Without, bash's own
# reads fail without a word: a glob finds nothing, and a $( ) prints nothing
# and succeeds.
_scratch_tmp_fds_spare() {
  local limit
  local -a open=(/proc/self/fd/*)
  limit="$(ulimit -Sn)" || return 1
  [[ "$limit" == unlimited ]] || { [[ "$limit" =~ ^[0-9]+$ ]] && ((limit - ${#open[@]} >= 64)); }
}

# Calls FN with each top-level entry in the temp dir that may go: the compiled
# bercail decides, and says why when it cannot. An entry's NUL comes last, so one
# cut short is not read. It looks at the next entry only once FN is done with this
# one and it reads a line that says so.
_scratch_tmp_each_old() {
  local fn="$1" days="$2" lock="${3:-}" root entry found answer
  root="$(scratch_tmp_root)"
  [[ -d "$root" && ! -L "$root" ]] || return 0
  _scratch_tmp_fds_spare || return 0
  # Stay in the sweep's signal group. Even a stuck read must not hold the lock
  # once the sweep is gone.
  coproc {
    [[ -z "$lock" ]] || exec {lock}>&-
    exec_compiled scratch old "$root" "$days"
  }
  # Copies: Bash closes its own once the look ends, even before they are read.
  { exec {found}<&"${COPROC[0]:-}" {answer}>&"${COPROC[1]:-}"; } 2>/dev/null || return 0
  # LC_ALL=C: before 5.3, Bash takes the NUL for the rest of a character that a
  # name ends in the middle of, and then both sides wait.
  while LC_ALL=C IFS= read -r -d '' -u "$found" entry; do
    "$fn" "$entry"
    # In a subshell: once the look is gone, SIGPIPE ends that, not the sweep.
    (printf '\n' >&"$answer") 2>/dev/null || break
  done
  exec {found}<&- {answer}>&-
}

_scratch_tmp_size() {
  numfmt --to=iec --from-unit=1024 "${1:-0}"
}

_scratch_tmp_would_remove() {
  local kb
  kb="$(du -sk --one-file-system -- "$1" 2>/dev/null | cut -f1)"
  log "would remove $1 ($(_scratch_tmp_size "$kb"))"
  SCRATCH_TMP_COUNT=$((SCRATCH_TMP_COUNT + 1))
}

_scratch_tmp_remove() {
  _scratch_rm "$1"
  [[ ! -e "$1" && ! -L "$1" ]] || return 0
  info "removed $1"
  SCRATCH_TMP_COUNT=$((SCRATCH_TMP_COUNT + 1))
}

# Removes the old entries and records what it did; with DRY 1, only lists them.
# With flock and XDG_RUNTIME_DIR, when several desks end together, one sweeps
# and the others skip.
_scratch_tmp_sweep() {
  local dry="$1" days="$2" record tmp fd
  SCRATCH_TMP_COUNT=0
  if [[ "$dry" -eq 1 ]]; then
    _scratch_tmp_each_old _scratch_tmp_would_remove "$days"
    log "would remove $SCRATCH_TMP_COUNT entries from $(scratch_tmp_root) older than $days days"
    return 0
  fi
  if [[ -n "${XDG_RUNTIME_DIR:-}" ]] && command -v flock >/dev/null 2>&1; then
    exec {fd}>"$XDG_RUNTIME_DIR/bercail-tmp-sweep.lock" || return 0
    flock -n "$fd" || return 0
  fi
  _scratch_tmp_each_old _scratch_tmp_remove "$days" "${fd:-}"
  [[ "$SCRATCH_TMP_COUNT" -eq 0 ]] || info "removed $SCRATCH_TMP_COUNT entries from $(scratch_tmp_root) older than $days days"
  record="$(_scratch_tmp_record)"
  mkdir -p "${record%/*}" && tmp="$(mktemp "$record.XXXXXX")" || return 0
  jq -n --arg root "$(scratch_tmp_root)" --argjson days "$days" --argjson removed "$SCRATCH_TMP_COUNT" \
    '{at: (now | todate), root: $root, days: $days, removed: $removed}' >"$tmp" \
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
  if [[ "$dry" -eq 1 ]]; then
    _scratch_each_ended _scratch_would_remove || rc=1
  else
    _scratch_each_ended _scratch_remove || rc=1
  fi
  _scratch_tmp_sweep "$dry" "$days"
  return "$rc"
}

# Runs in the foreground, so a TUI keeps the terminal. A signal's trap waits for
# CMD to end, so the folder outlives CMD's last write. Without a folder CMD
# still runs, on the TMPDIR it was given.
scratch_run() {
  local dir="" rc=0
  [[ "${1:-}" != -- ]] || shift
  [[ $# -gt 0 ]] || usage "error: $SCRATCH_USAGE"
  if dir="$(scratch_dir "$$")"; then
    if _scratch_share "$dir"; then
      export TMPDIR="$dir"
      # shellcheck disable=SC2064 # dir is fixed now
      # A second signal must not end the release that the first one began.
      trap "trap '' HUP INT TERM; _scratch_release $(printf '%q' "$dir")" EXIT
      trap 'exit 129' HUP
      trap 'exit 130' INT
      trap 'exit 143' TERM
    else
      warn "no safely locked scratch folder under $(scratch_root); $1 runs on TMPDIR=${TMPDIR:-/tmp}"
    fi
  else
    warn "no scratch folder under $(scratch_root); $1 runs on TMPDIR=${TMPDIR:-/tmp}"
  fi
  "$@" || rc=$?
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
