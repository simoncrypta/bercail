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

# 0 if another process has DIR as TMPDIR, or a readable environment remains
# uncertain. Linux-hidden processes are skipped: the lease lock covers managed
# holders. Check ownership on the pid directory because environ's owner can
# change during exec. Skip this process, whose TMPDIR is the desk being watched.
_scratch_held() {
  local proc pending attempt
  local -a procs=()
  [[ -d /proc/self ]] || return 1
  for proc in /proc/[0-9]*; do
    [[ -O "$proc" && "$proc" != "/proc/$$" ]] && procs+=("$proc")
  done
  # An exec can deny the read or cut it short. Retry only those pids, so an
  # unrelated exec can finish. A still uncertain live pid keeps the folder.
  for ((attempt = 0; attempt < 3; attempt++)); do
    ((${#procs[@]})) || return 1
    pending="$(LC_ALL=C wanted="TMPDIR=$1" awk '
      BEGIN {
        RS = "\0"
        for (i = 1; i < ARGC; i++) {
          proc = ARGV[i]
          file = proc "/stat"
          rc = (getline < file)
          close(file)
          # Keep stat field numbers even with spaces, newlines or ) in comm.
          if (rc != 1 || !sub(/^.*\) /, "pid comm ") || NF < 51) {
            print proc
            continue
          }
          # No address space (vsize), or a process Linux hides from us
          # (startcode reads as 1, even outside exec).
          if ($23 == 0 || $26 == 1) continue
          # Linux sets startstack (28) after building the environment. Until
          # then even env_start == env_end (50, 51) need not mean empty.
          file = proc "/environ"
          bytes = 0
          while ((rc = (getline entry < file)) > 0) {
            if (entry == ENVIRON["wanted"]) exit 1
            bytes += length(entry) + 1
          }
          close(file)
          if (rc < 0 || !$28 || bytes != $51 - $50) print proc
        }
      }' "${procs[@]}")" || return 0
    procs=()
    while IFS= read -r proc; do
      [[ -d "$proc" ]] && procs+=("$proc")
    done <<<"$pending"
  done
  ((${#procs[@]}))
}

# 0 when DIR's run has ended: its pid is gone (ps sees a process kill -0 may
# not signal), and nothing holds it.
_scratch_ended() {
  ! ps -p "${1##*/}" >/dev/null 2>&1 && ! _scratch_held "$1"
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
  _scratch_held "$1" || _scratch_drop "$1" || true
  _scratch_untake
}

# Calls FN with each leased folder whose run has ended.
_scratch_each_ended() {
  local fn="$1" root lease pid
  root="$(scratch_root)"
  _scratch_root_ok "$root" || return 0
  for lease in "$root"/.[0-9]*; do
    pid="${lease##*/.}"
    [[ -f "$lease" && ! -L "$lease" && "$pid" =~ ^[0-9]+$ ]] || continue
    if _scratch_take "$root/$pid" && _scratch_ended "$root/$pid"; then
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
# one), and an entry opened between its look and its rm still goes; that
# process keeps its open file. BERCAIL_TMP_ROOT stands in for /tmp in tests.

SCRATCH_TMP_DAYS=2

scratch_tmp_root() {
  printf '%s' "${BERCAIL_TMP_ROOT:-/tmp}"
}

# What the last sweep of the temp dir did, for doctor.
_scratch_tmp_record() {
  printf '%s' "${XDG_STATE_HOME:-$HOME/.local/state}/bercail/tmp-sweep.json"
}

# Names that belong to a session or a service, whatever their age: the
# desktop's sockets and locks, tmux's and ssh's folders, a JVM's perf data.
_scratch_tmp_kept() {
  case "${1##*/}" in
    dbus-* | systemd-* | .X* | tmux-* | ssh-* | hsperfdata_*) return 0 ;;
  esac
  return 1
}

# What live processes of this user hold, one per line: as device:inode, each
# file one has open, works in, runs or has as TMPDIR, and, as an inode alone,
# each file one maps (maps names the device as mountinfo does, which differs
# from stat's on btrfs; a stray match only keeps more). Not paths: a path can be
# spelled many ways, and a hard link or a bind mount gives a file another one.
# Other users' processes cannot be read, so they are skipped. Fails when a
# lookup fails, or prints "?" for a TMPDIR it cannot place: then nothing is
# swept. A subshell, for pipefail.
_scratch_tmp_held_ids() (
  local path
  set -o pipefail
  {
    _scratch_tmp_proc_ids && {
      _scratch_tmp_tmpdirs | while IFS= read -r -d '' path; do
        if [[ "$path" == "?" ]]; then printf '?\n' >&4 || exit 1; else printf '%s\0' "$path"; fi
      done | _scratch_tmp_read stat -L -c '%d:%i' --
    } 4>&1
  } 2>/dev/null | sort -u
)

# This user's processes' /proc folders, one per line. Every listing here goes
# through ls and _scratch_tmp_read, not a glob: a glob that cannot read a
# folder (out of file descriptors) says nothing.
_scratch_tmp_procs() {
  local name
  printf '/proc\0' | _scratch_tmp_read ls -1UN -- | while IFS= read -r name; do
    [[ ! "$name" =~ ^[0-9]+$ || ! -O "/proc/$name" ]] || printf '/proc/%s\n' "$name"
  done
}

# The ids above that this user's processes' links and maps give. ls lists the
# links, not find -L: find aborts when a process exits while it reads that
# process's fd folder. Fails when there is no /proc or a read fails.
_scratch_tmp_proc_ids() {
  local list line dir=""
  local -a procs=() fds=() maps=()
  list="$(_scratch_tmp_procs)" && [[ -n "$list" ]] || return 1
  mapfile -t procs <<<"$list" || return 1
  # ls -R heads each folder's fd numbers with its path, a batch of one too.
  # Any other line is a listing this cannot read.
  list="$(printf '%s/fd\0' "${procs[@]}" | _scratch_tmp_read ls -1URN --)" || return 1
  while IFS= read -r line; do
    case "$line" in
      "") ;;
      /proc/*/fd:) dir="${line%:}" ;;
      *) [[ -n "$dir" && "$line" =~ ^[0-9]+$ ]] || return 1; fds+=("$dir/$line") ;;
    esac
  done <<<"$list" || return 1
  for dir in "${procs[@]}"; do
    fds+=("$dir/cwd" "$dir/exe")
    maps+=("$dir/maps")
  done
  printf '%s\0' "${fds[@]}" | _scratch_tmp_read stat -L -c '%d:%i' -- || return 1
  printf '%s\0' "${maps[@]}" | _scratch_tmp_read cat | awk '$5 != 0 { print $5 }'
}

# CMD on each NUL-separated path on stdin, through xargs; CMD's output goes
# out. Each run of CMD on a batch of paths must exit 0, or exit 1 to 125 having
# said why, and only that a path or its process is gone (ENOENT, ESRCH: a
# closed fd, an ended or zombie process) or not readable (EACCES: a
# non-dumpable process). Anything else fails, CMD dying or not running too.
# By errno, not by a second look: a busy process reuses a closed fd's number
# at once.
_scratch_tmp_read() {
  local err line said=0
  # The last line is xargs's status: without it, the $( ) did not run.
  { err="$(LC_ALL=C xargs -0 -r sh -c '"$@"; echo "exit $?" >&2' sh "$@" 2>&1 >&3; echo "xargs $?")"; } 3>&1 || return 1
  [[ "$err" == "xargs 0" || "$err" == *$'\n'"xargs 0" ]] || return 1
  err="${err%xargs 0}"
  while IFS= read -r line; do
    case "$line" in
      "") ;;
      "exit 0") said=0 ;;
      "exit "*)
        [[ "${line#exit }" =~ ^[0-9]+$ ]] && ((${line#exit } < 126 && said)) || return 1
        said=0
        ;;
      *": No such file or directory" | *": No such process" | *": Permission denied") said=1 ;;
      *) return 1 ;;
    esac
  done <<<"$err" || return 1
  ((!said))
}

# PATH as a process sees it, through ROOT and DIR, its /proc root and cwd: an
# absolute PATH from ROOT, a relative one from DIR. Each symlink is followed in
# that view, an absolute one from ROOT again, not from this process's /. Prints
# the path under ROOT or DIR, then a dot, so a final newline survives $( ).
# A .. stops at the process's root, as its kernel does (a chroot). Fails with 2
# past 40 links, a TMPDIR the process cannot use either, and with 1 when a link
# cannot be read.
_scratch_tmp_resolve() {
  local root="$1" base="$2" path="$3" done="" comp target links=0
  local -a rest more
  [[ "$path" != /* ]] || base="$root"
  mapfile -td / rest < <(printf '%s' "$path") || return 1
  while ((${#rest[@]})); do
    comp="${rest[0]}"
    rest=("${rest[@]:1}")
    case "$comp" in
      "" | .) ;;
      # done has no links in it, so dropping its last part is its parent.
      ..) if [[ -n "$done" ]]; then done="${done%/*}"; elif ! [[ "$base" -ef "$root" ]]; then base="$base/.."; fi ;;
      *)
        if [[ -L "$base$done/$comp" ]]; then
          ((++links <= 40)) || return 2
          target="$(readlink -- "$base$done/$comp" && printf .)" && [[ "$target" == *. ]] || return 1
          target="${target%$'\n.'}"
          mapfile -td / more < <(printf '%s' "$target") || return 1
          rest=("${more[@]}" "${rest[@]}")
          [[ "$target" != /* ]] || { base="$root" done=""; }
        else
          done="$done/$comp"
        fi
        ;;
    esac
  done
  printf '%s.' "$base$done"
}

# Each process's TMPDIR as that process sees it (its mounts, its cwd, its
# links), NUL-separated. One whose link it cannot read, of a process still
# there, prints "?": then nothing is swept. Fails when it cannot read the
# environments.
# Only the TMPDIR a process started with is in /proc; one it sets later is not.
_scratch_tmp_tmpdirs() {
  local line env value pid rc
  # grep's 1 is no TMPDIR in these environments, not a failure; any other
  # status stays, a signal's too.
  _scratch_tmp_procs | while IFS= read -r env; do printf '%s/environ\0' "$env"; done \
    | _scratch_tmp_read sh -c 'grep -zH -e "^TMPDIR=" -- "$@"; s=$?; [ "$s" -ne 1 ] || s=0; exit "$s"' sh \
    | while IFS= read -r -d '' line; do
      env="${line%%:TMPDIR=*}" value="${line#*:TMPDIR=}"
      pid="${env#/proc/}" pid="${pid%/environ}"
      [[ -n "$value" && "$pid" =~ ^[0-9]+$ ]] || continue
      rc=0
      value="$(_scratch_tmp_resolve "/proc/$pid/root" "/proc/$pid/cwd" "$value")" || rc=$?
      if ((rc == 0)) && [[ "$value" == *. ]]; then
        printf '%s\0' "${value%.}"
      elif ((rc != 2)) && [[ -e "/proc/$pid" ]]; then
        # Not a process that ended mid-lookup: one whose TMPDIR this cannot place.
        printf '?\0'
      fi
    done
}

# The top-level names under ROOT, a resolved path, that a mount shows
# somewhere else: a bind of a folder in there. One per line. A mount that shows
# all of ROOT elsewhere, besides the one it sits in, shows every name: then
# the one line is "/". A btrfs top level (root /) does not count while ROOT's
# mount is a subvolume mounted at its own root: tools mount the top level to
# manage subvolumes and snapshots, as Omarchy does at /run/omarchy-boot/top.
# Only this process's mount namespace is read (MOUNTINFO, for tests, stands in
# for it); a mount in another one (a container, a sandbox) counts only through
# what its processes hold.
_scratch_tmp_aliased() {
  local root="$1" info="${2:-/proc/self/mountinfo}" dev="" mdev mroot point rest inside="" best="" sub=0
  # The mount the root sits in, the deepest that holds it: its device as
  # mountinfo names it (stat's differs on btrfs), and the root's path in there.
  # One slash between the two: /@ mounted at / (btrfs) would give /@var/tmp,
  # and / mounted at /tmp (tmpfs) //x.
  while read -r _ _ mdev mroot point rest; do
    point="$(printf '%b' "$point")"
    if [[ ( "$root" == "$point" || "$root" == "${point%/}"/* ) && ${#point} -ge ${#best} ]]; then
      mroot="$(printf '%b' "$mroot")"
      best="$point" dev="$mdev" inside="${mroot%/}${root#"${point%/}"}" sub=0
      # A btrfs subvolume below the top level, mounted at its own root, not a
      # folder in it: the root is the subvol= of the super options, the last
      # field after " - " and the file system type.
      [[ "${rest#* - }" != "btrfs "* || "$mroot" == / || ",$(printf '%b' "${rest##* }")," != *",subvol=$mroot,"* ]] || sub=1
    fi
  done <"$info"
  [[ -n "$dev" ]] || return 0
  inside="${inside%/}"
  while read -r _ _ mdev mroot point _; do
    [[ "$mdev" == "$dev" ]] || continue
    mroot="$(printf '%b' "$mroot")"
    if [[ "$mroot" == "$inside"/?* ]]; then
      mroot="${mroot#"$inside"/}"
      printf '%s\n' "${mroot%%/*}"
    elif [[ "$(printf '%b' "$point")" != "$best" && ( "$mroot" == / || "$inside/" == "${mroot%/}"/* ) ]]; then
      [[ "$mroot" == / && "$sub" -eq 1 ]] || printf '/\n'
    fi
  done <"$info"
}

# 0 when a mount point is ENTRY or inside it. rm --one-file-system goes into a
# bind mount of the same file system, so one there would take what it shows.
# mountinfo writes a space, tab, newline or backslash in a path as \NNN.
_scratch_tmp_mounted() {
  local entry="$1" point
  while read -r _ _ _ _ point _; do
    point="$(printf '%b' "$point")"
    [[ "$point" != "$entry" && "$point" != "$entry"/* ]] || return 0
  done </proc/self/mountinfo
  return 1
}

# 0 when all of ENTRY is old and the user's: nothing in it changed in DAYS
# days, no file in it was read then, it holds no socket, no name in it has a
# newline, and everything in it is UID's. find must read all of it.
_scratch_tmp_old() {
  local entry="$1" days="$2" uid="$3" min found
  min=$((days * 1440))
  found="$(find "$entry" -xdev \( -type s -o -mmin "-$min" -o \( ! -type d -amin "-$min" \) \
    -o ! -user "$uid" -o -name $'*\n*' \) -print -quit 2>/dev/null)" || return 1
  [[ -z "$found" ]]
}

# 0 when a file in ENTRY is one HELD names, by device:inode or inode. grep's
# own status: it stops at a match, and find's SIGPIPE then must not read as none.
_scratch_tmp_holds() {
  local entry="$1" held="$2"
  [[ -n "$held" ]] || return 1
  grep -qxF -f <(printf '%s\n' "$held") < <(find "$entry" -xdev -printf '%D:%i\n%i\n' 2>/dev/null)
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

# Calls FN with each top-level entry in the temp dir that may go: the user's
# own, old all through, holding nothing a live process holds, not a mount and
# with none inside, not shown elsewhere by one, not a kept name, and with no
# newline in its name. Never a socket or another user's.
_scratch_tmp_each_old() {
  local fn="$1" days="$2" root entry name uid ids
  local -A aliased=()
  root="$(scratch_tmp_root)"
  [[ -d "$root" && ! -L "$root" ]] || return 0
  root="$(realpath -e -- "$root")" || return 0
  _scratch_tmp_fds_spare || return 0
  uid="$(id -u)"
  # Never empty: this process holds its own files.
  ids="$(_scratch_tmp_held_ids)" && [[ -n "$ids" ]] || return 0
  # A process's TMPDIR it could not place may be any entry.
  [[ $'\n'"$ids"$'\n' != *$'\n?\n'* ]] || return 0
  while IFS= read -r name; do
    [[ -z "$name" ]] || aliased["$name"]=1
  done < <(_scratch_tmp_aliased "$root")
  [[ -z "${aliased[/]:-}" ]] || return 0
  while IFS= read -r -d '' entry; do
    name="${entry##*/}"
    [[ "$name" != *$'\n'* && -z "${aliased[$name]:-}" ]] && ! _scratch_tmp_kept "$name" || continue
    _scratch_tmp_old "$entry" "$days" "$uid" && ! _scratch_tmp_mounted "$entry" || continue
    ! _scratch_tmp_holds "$entry" "$ids" || continue
    "$fn" "$entry"
  done < <(find "$root" -mindepth 1 -maxdepth 1 -user "$uid" ! -type s -print0 2>/dev/null)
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
  _scratch_tmp_each_old _scratch_tmp_remove "$days"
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
  local dry=0 days="$SCRATCH_TMP_DAYS"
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
    _scratch_each_ended _scratch_would_remove
  else
    _scratch_each_ended _scratch_remove
  fi
  _scratch_tmp_sweep "$dry" "$days"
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
      trap "_scratch_release $(printf '%q' "$dir")" EXIT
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

_scratch_name_leftover() {
  local size
  [[ -d "$1" && ! -L "$1" ]] || return 0
  # du fails on a folder it cannot read all of; what it measured still counts.
  size="$(du -sh "$1" 2>/dev/null | cut -f1)" || true
  log "  leftover  $1 (${size:-?}; bercail scratch sweep removes it)"
  SCRATCH_LEFTOVER=1
}

# doctor: name each folder a run left behind, with its size.
doctor_scratch() {
  local root
  root="$(scratch_root)"
  SCRATCH_LEFTOVER=0
  log ""
  log "Scratch (each agent's TMPDIR):"
  if [[ -e "$root" || -L "$root" ]] && ! _scratch_root_ok "$root"; then
    log "  invalid  $root is a link or not yours alone, so agents run without scratch (remove it; the next agent makes it)"
    return 0
  fi
  _scratch_each_ended _scratch_name_leftover
  [[ "$SCRATCH_LEFTOVER" -eq 1 ]] || log "  ok  no leftover scratch in $(scratch_root)"
}

_scratch_tmp_size() {
  numfmt --to=iec --from-unit=1024 "${1:-0}"
}

# doctor: the temp dir's use against its size, and the last sweep of it.
doctor_scratch_tmp() {
  local root used size record at removed days
  root="$(scratch_tmp_root)"
  log ""
  log "Temp dir ($root; each recorded desk's start and end sweeps your entries older than $SCRATCH_TMP_DAYS days):"
  # Decimal, as df writes them: a leading 0 must not read as octal.
  if read -r used size < <(df -k --output=used,size "$root" 2>/dev/null | tail -n 1) \
    && [[ "$used" =~ ^[0-9]+$ && "$size" =~ ^[0-9]+$ ]] && used=$((10#$used)) size=$((10#$size)) && ((size > 0)); then
    if ((used * 100 / size >= 80)); then
      log "  high  $(_scratch_tmp_size "$used") used of $(_scratch_tmp_size "$size") ($((used * 100 / size))%); bercail scratch sweep --dry-run --days 1 lists what a sweep would take"
    else
      log "  ok  $(_scratch_tmp_size "$used") used of $(_scratch_tmp_size "$size") ($((used * 100 / size))%)"
    fi
  fi
  record="$(_scratch_tmp_record)"
  if IFS=$'\t' read -r at removed days < <(jq -r '[.at, .removed, .days] | @tsv' "$record" 2>/dev/null); then
    log "  ok  last sweep $at: removed $removed entries older than $days days"
  else
    log "  none  no sweep yet (each desk's start runs one; so does bercail scratch sweep)"
  fi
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
