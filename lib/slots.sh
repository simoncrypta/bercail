#!/usr/bin/env bash
# shellcheck shell=bash
# Machine-wide slots for tests/run.sh and tests/trace.sh. At most [tests]
# slots of them (2) run at once, so desks running suites side by side do not
# starve each other into failing timing tests. Desks, reads and model calls
# are never limited; only these runs wait.
#
# A slot is a file in the state dir that flock(1) holds while its run lasts,
# with a line naming the run. flock -o keeps the lock in its own process and
# out of the run's children, so a background process a test leaves cannot keep
# it, and the kernel drops it once the run ends, killed or not. Holder and
# waiter lines are for people; they are not part of the lock.
#
# Waiters get slots in arrival order: each takes the next ticket and holds a
# lock on its wait file, wait.TICKET.PID, and only the first in line tries
# for a slot.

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

# True inside this run's slot or an outer run's, or when there is no flock.
slot_held() {
  local rc=0
  [[ -n "${BERCAIL_TEST_SLOT:-}" ]] || return 1
  [[ "$BERCAIL_TEST_SLOT" != none ]] || return 0
  flock -n -s -E "$SLOT_BUSY" "$BERCAIL_TEST_SLOT" true 2>/dev/null || rc=$?
  ((rc == SLOT_BUSY))
}

# The line of each run that holds a slot now. A file nobody locks is free,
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

# The line of each run waiting for one; a dead waiter's file goes.
slot_waiters() {
  local file pid
  for file in "$(slot_dir)"/wait.*; do
    [[ -f "$file" ]] || continue
    pid="${file##*.}"
    if kill -0 "$pid" 2>/dev/null; then cat "$file"; else rm -f "$file"; fi
  done
}

# Both scans need the same ascending glob, even when a shell startup file
# disables globbing, reverses it or rejects an empty queue. local - restores
# set options but not shopt options.
_slot_tickets() {
  local -
  local LC_ALL=C GLOBSORT=name GLOBIGNORE='' failglob=0
  set +f
  shopt -q failglob && failglob=1
  shopt -u failglob
  tickets=("$1"/wait.*.*)
  if ((failglob)); then shopt -s failglob; fi
}

# Hold the directory lock through registration: nobody can take the next
# number until our file (wait) is locked (line). The queue can restart at 1
# when empty. Keep the pid last for doctor and the routine scheduler.
_slot_join() {
  local dir="$1" limit="$2" who="$3" file ticket=0
  local -a tickets
  flock -w "$limit" 9 || return 1
  _slot_tickets "$dir"
  for file in "${tickets[@]}"; do
    [[ "$file" =~ /wait\.([0-9]+)\.[0-9]+$ ]] && ticket=$((10#${BASH_REMATCH[1]}))
  done
  printf -v wait '%s/wait.%012d.%s' "$dir" "$((ticket + 1))" "$BASHPID"
  exec {line}>"$wait" || return 1
  flock -n "$line" && printf '%s, pid %s, waiting since %(%H:%M:%S)T\n' "$who" "$BASHPID" -1 >&"$line" || {
    exec {line}>&-
    rm -f "$wait"
    return 1
  }
}

# A successful probe proves a dead waiter, even if its pid was reused. Open
# read-only so a probe cannot recreate a file the slot wrapper just removed.
_slot_first() {
  local file rc
  local -a tickets
  _slot_tickets "${1%/*}"
  for file in "${tickets[@]}"; do
    [[ "$file" != "$1" ]] || return 0
    if flock -n -s -E "$SLOT_BUSY" 9 2>/dev/null 9<"$file"; then
      rm -f "$file"
    else
      rc=$?
      [[ -f "$file" ]] || continue
      IFS= read -r ahead 2>/dev/null <"$file" || ahead="$file"
      ((rc == SLOT_BUSY)) || ahead="could not check $file (flock exit $rc): $ahead"
      return 1
    fi
  done
  ahead="cannot find our ticket $1"
  return 1
}

# The words that start a run in a systemd user scope of its own, bercail-test-PID,
# into SLOT_SCOPE; status 1 where there is no user manager (CI, macOS). Left in
# the cgroup that holds every Herdr terminal, a run adds to it, and when
# systemd-oomd ends that cgroup, Shep and every desk go with it (bercail-fcaz);
# in its own scope, oomd can end the run alone. No ManagedOOMPreference: for
# swap kills oomd ignores it on a user's units, and it can only spare a unit.
# --expand-environment=no: systemd 254 and later would expand ${NAME} and $NAME
# in the run's words; one too old for the flag fails the probe, so no scope.
_slot_scope() {
  SLOT_SCOPE=()
  command -v systemd-run >/dev/null 2>&1 || return 1
  systemd-run --user --scope --quiet --collect --expand-environment=no -- true >/dev/null 2>&1 </dev/null || return 1
  SLOT_SCOPE=(systemd-run --user --scope --quiet --collect --expand-environment=no --unit "bercail-test-$$" --description "$1" --)
}

# slot_run WHAT CMD...: run CMD in a free slot, in a scope of its own where it
# can (_slot_scope), and return its status. CMD gets BERCAIL_TEST_SLOT, so
# slot_held is true in it, and the slot's line names its pid. Waits up to
# BERCAIL_TEST_SLOT_WAIT seconds (1800) and says once that it waits, for whom.
slot_run() {
  local what="$1" dir count limit deadline said=0 n file who wait line ahead rc
  local -a SLOT_SCOPE=()
  shift
  if ! command -v flock >/dev/null 2>&1; then
    BERCAIL_TEST_SLOT=none "$@"
    return
  fi
  count="$(slot_count)" || return 1
  limit="${BERCAIL_TEST_SLOT_WAIT:-1800}"
  [[ "$limit" =~ ^[0-9]+$ ]] || { printf '%s: BERCAIL_TEST_SLOT_WAIT must be whole seconds, not %s\n' "$what" "$limit" >&2; return 1; }
  limit=$((10#$limit))
  deadline=$((SECONDS + limit))
  dir="$(slot_dir)"
  who="$what in $PWD${HC_TERMINAL_ID:+, desk $HC_TERMINAL_ID}"
  _slot_scope "$who" || true
  mkdir -p "$dir" || return 1
  _slot_join "$dir" "$limit" "$who" 9<"$dir" || {
    printf '%s: could not join the test slot queue in %s (wait limit %ss); retry or check that folder\n' "$what" "$dir" "$limit" >&2
    return 1
  }
  while :; do
    ahead=
    if _slot_first "$wait"; then
      for ((n = 1; n <= count; n++)); do
        file="$dir/slot.$n"
        rc=0
        # shellcheck disable=SC2016 # expands in the wrapper
        BERCAIL_TEST_SLOT="$file" flock -n -E "$SLOT_BUSY" -o "$file" bash -c \
          'rm "$2" && printf "%s, pid %s, since %(%H:%M:%S)T\n" "$1" "$$" -1 >"$BERCAIL_TEST_SLOT" || exit 70
          shift 2
          exec "$@"' slot "$who" "$wait" "${SLOT_SCOPE[@]}" "$@" {line}>&- || rc=$?
        # Gone, CMD ran and rc is its own. Still there, it never started.
        [[ -e "$wait" ]] || { exec {line}>&-; return "$rc"; }
        if ((rc != SLOT_BUSY)); then
          rm -f "$wait"
          exec {line}>&-
          printf '%s: could not take test slot %s (flock exit %s); check that folder\n' "$what" "$file" "$rc" >&2
          return 1
        fi
      done
    fi
    if ((!said)); then
      said=1
      if [[ -n "$ahead" ]]; then
        printf '%s: waiting for a test slot; first in line:\n  %s\n' "$what" "$ahead" >&2
      else
        printf '%s: waiting for a test slot; all %s ([tests] slots) are taken by:\n' "$what" "$count" >&2
        slot_holders | sed 's/^/  /' >&2
      fi
    fi
    if ((SECONDS >= deadline)); then
      rm -f "$wait"
      exec {line}>&-
      if [[ -n "$ahead" ]]; then
        printf '%s: gave up after %ss waiting for a test slot. Check the first waiter:\n  %s\n' "$what" "$limit" "$ahead" >&2
      else
        printf '%s: gave up after %ss waiting for a test slot. Run it again once one of those ends, or raise [tests] slots in ~/.config/bercail/config.toml\n' \
          "$what" "$limit" >&2
      fi
      return 1
    fi
    sleep 1
  done
}

# doctor: who holds a slot and who waits for one, once a test run here made
# the folder; a machine that never runs bercail's suite has nothing to show.
doctor_test_slots() {
  local count holders waiters line
  [[ -d "$(slot_dir)" ]] || return 0
  log ""
  if ! count="$(slot_count 2>/dev/null)"; then
    log "Test slots:"
    log "  invalid  [tests] slots = $(toml_value "$BERCAIL_USER_CONFIG" tests slots) (a whole number above 0)"
    return 0
  fi
  log "Test slots (tests/run.sh and the verify-bercail run each take one; [tests] slots = $count):"
  if ! command -v flock >/dev/null 2>&1; then
    log "  off  no flock here, so test runs do not wait for one another"
    return 0
  fi
  # A file it cannot read fails cat; doctor goes on without its line.
  holders="$(slot_holders)" waiters="$(slot_waiters)" || true
  [[ -n "$holders$waiters" ]] || { log "  ok  all free"; return 0; }
  [[ -z "$holders" ]] || while IFS= read -r line; do log "  held  $line"; done <<<"$holders"
  [[ -z "$waiters" ]] || while IFS= read -r line; do log "  waiting  $line"; done <<<"$waiters"
}
