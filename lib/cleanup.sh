# shellcheck shell=bash
# shellcheck disable=SC1010 # "do" is a herdr-app subcommand here, not the keyword
# bercail cleanup <worktree>: retire a finished checkout in one step. It copies
# the ignored .bercail/ evidence to the archive, ends the space's desk, its
# siblings and what they started, parents first, stops this user's processes
# still running in the worktree, removes it and closes its Herdr space. The
# branch stays. It refuses work nobody reviewed, and commits on neither trunk
# nor a remote branch, and a terminal it would end
# that is working or blocked, and a question to the person still about it, and
# stops partway when a terminal changes. The guard asks the person before it
# runs. --check makes every refusal and changes nothing: the cleanup routine
# reads it. Exit 1 is a refusal; 2, that it could not read the Herdr app, hc,
# its helpers or Shep's questions, or finish its own checks. Once the worktree
# is gone it adds a line to retired.jsonl, which tells dispatch the job's desk
# went on purpose, so the job may get a new one; --gone records one removed
# some other way.

# bercail's Herdr helpers, as the worktrunk hooks use them. False when absent.
_cleanup_herdr_helpers() {
  local helper="${BERCAIL_HERDR_LAYOUT:-$HOME/.config/worktrunk/herdr-layout.sh}"
  declare -F _wt_herdr_hc_on >/dev/null && return 0
  [[ -f "$helper" ]] || return 1
  # shellcheck source=/dev/null
  source "$helper"
}

# Runs check $1 of src/commands/cleanup.ts on the arguments after it, and exits
# when it refuses, having said why. One that did not run, crashed or was killed is no
# refusal.
_cleanup_ask() {
  local rc=0
  run_compiled cleanup "$1" -- "${@:2}" || rc=$?
  case "$rc" in
    0) ;;
    3) exit 1 ;;
    1 | 127 | 129 | 13[1-9]) _cleanup_unread "cleanup's $1 did not finish; nothing was removed" ;;
    *) exit "$rc" ;;
  esac
}

# Dies while a question Shep asked the person still waits on worktree $1, a
# folder in it, or a desk in its owner tree $2: once they are gone, its card
# shows its target as unavailable. Shep withdraws it, or asks it again, first.
# A land chain under way waits on no one; its worker runs this cleanup. With
# no ledger there is no question, and reading would make its lock. One stat
# cannot reach (a folder it may not search) is unread, not absent.
_cleanup_questions() {
  local wt="$1" tree="$2" out
  out="$(LC_ALL=C stat -L -- "$(shep_state_dir)/questions.json" 2>&1 >/dev/null)" \
    || [[ "$out" != *"No such file or directory" ]] || return 0
  out="$(shep_question pending 2>/dev/null)" && jq -e '.pending | type == "array"' <<<"$out" >/dev/null 2>&1 \
    || _cleanup_unread "could not read Shep's questions (bercail shep questions --json); nothing was removed"
  out="$(jq -r --arg wt "$wt" --argjson tree "$tree" '[.pending[]
    | select((.target.worktree // "" | . == $wt or startswith($wt + "/")) or (.target.desk // "" | IN($tree.end[], $tree.close[])))
    | "\(.id)@\(.revision) (\(.kind))"] | join(", ")' <<<"$out")"
  [[ -z "$out" ]] \
    || die "refusing to clean up $wt: Shep's question $out still waits on it; withdraw it or ask it again (bercail shep question withdraw), then clean up again; nothing was removed"
}

# The archive's folder for repo $1, ~/Work/worktree-archives/<repo>.
_cleanup_archive_root() { printf '%s/Work/worktree-archives/%s' "$HOME" "$1"; }

# Dies with status 2: what cleanup needs to read did not answer.
_cleanup_unread() {
  printf 'error: %s\n' "$*" >&2
  exit 2
}

# Copies $1/.bercail to a new dir under ~/Work/worktree-archives/<repo>/, links
# as links. Prints the dir.
_cleanup_archive() {
  local wt="$1" repo="$2" name dest
  name="$(basename "$wt")"
  name="${name#"$repo".}"
  dest="$(_cleanup_archive_root "$repo")/$(date -u +%Y%m%dT%H%M%SZ)-$name"
  (umask 077 && mkdir -p "$(dirname "$dest")") \
    || die "could not make the archive dir $(dirname "$dest"); nothing was removed"
  # A link can put the archive inside the worktree, which takes the copy with it.
  [[ "$(cd "$(dirname "$dest")" && pwd -P)/" != "$wt/"* ]] \
    || die "the archive dir $(dirname "$dest") is inside $wt; nothing was removed"
  (umask 077 && mkdir "$dest") || die "could not make the archive dir $dest; nothing was removed"
  cp -a "$wt/.bercail" "$dest/" || {
    rm -rf "$dest"
    die "could not copy $wt/.bercail to $dest; nothing was removed"
  }
  printf '%s' "$dest"
}

# Looks again at what Herdr shows of worktree $1, whose first look answered $2,
# as src/cleanupLook.ts reads it. Prints the answer, or what it could not read,
# with status 1.
_cleanup_look_again() {
  local out
  out="$(run_compiled cleanup look-again -- "$1" <<<"$2")" && printf '%s' "$out" && return
  printf '%s' "${out:-its look at what Herdr shows did not finish}"
  return 1
}

# What changed for worktree $1 since its first look $2. Prints {ended, spared,
# problems}, spared the pids of every terminal live now, which cleanup leaves
# to hc (those it ended are not live, the window's end with the space,
# another space's are not its). In problems: the
# worktree is still on that space (with no window, the space is known from
# the terminals cleanup ends, so none is fine); a member hc has as finished or no longer
# knows has ended; one still live must be the process checked, with the same
# parent, labels and place in the tree, still reporting a status if it did,
# and neither working nor blocked; and the tree, read again, holds nothing new. When hc or the
# window did not answer, it prints what failed, and status 1.
_cleanup_recheck() {
  local now
  now="$(_cleanup_look_again "$1" "$2")" || { printf '%s' "$now"; return 1; }
  jq -sc '. as [$first, $look] | $first.space as $space | $look.on as $on | $look.terminals as $now
    | $first.tree as $tree | $look.tree as $next
    | ($first.terminals | map({(.address): .}) | add // {}) as $w | ($now | map({(.address): .}) | add // {}) as $n
    | ($tree.end + $tree.close) as $m
    | {ended: [$m[] | select($n[.].live | not)], spared: [$now[] | select(.live) | .pid],
      problems: (if $space == "" then (if $on == "" then [] else ["Herdr space \($on) is on the worktree now"] end) else
        (if $on == $space or (($first.window | not) and $on == "") then [] else ["the Herdr space on the worktree is \(if $on == "" then "none" else $on end) now, not \($space)"] end)
        + [$m[] | . as $a | $n[$a] | select(.live) | $w[$a] as $o
          | (if [.pid, .start] != [$o.pid, $o.start]
              then "terminal \($a) is not the process cleanup checked (pid \($o.pid) from \($o.start), now pid \(.pid) from \(.start))" else empty end),
            (if [.parent, .bs, .hs] != [$o.parent, $o.bs, $o.hs]
              then "terminal \($a) has another parent or space now (parent \(.parent // "none"), space \(.bs // .hs // "none"))"
            elif ($a | IN($tree.end[])) != ($a | IN($next.end[])) or ($a | IN($tree.close[])) != ($a | IN($next.close[]))
              then "terminal \($a) is no longer where cleanup found it in space \($space)" else empty end),
            (if .status | IN("working", "blocked", "unknown") then "terminal \($a) is \(.status) now"
            elif .status == "none" and $o.status != "none" then "terminal \($a) no longer reports its status" else empty end)]
        + [($next.end + $next.close)[] | select(IN($m[]) | not)
          | "terminal \(.) joined the space after cleanup checked it\(if $n[.].status | IN("working", "blocked", "unknown") then ", and is \($n[.].status)" else "" end)"]
        + $next.problems end)}' <<<"$2$now"
}

# Those that die with terminal $1 (from snapshot $2) end a moment after its
# kill, and hc clears their status first. Waits up to 10 seconds for them to
# finish, so the next look does not read one on its way out as gone silent.
# One still live then is the next look's to judge.
_cleanup_wait_dying() {
  local a detail rc deadline=$((SECONDS + 10))
  while IFS= read -r a; do
    while ((SECONDS < deadline)); do
      rc=0
      detail="$("$HC" get "$a" --json 2>/dev/null)" || rc=$?
      ((rc == 0)) && jq -e '.state == "live"' <<<"$detail" >/dev/null 2>&1 || break
      sleep 0.1
    done
  done < <(jq -r --arg t "$1" '. as $all
    | def grow: . as $s | [$all[] | select(.live and .dies and (.parent | IN($s[])) and (.address | IN($s[]) | not)) | .address] as $n
      | if $n == [] then $s else $s + $n | grow end;
    [$t] | grow | .[1:][]' <<<"$2")
}

# Field $2 of process $1's stat after its name (0 its state, 1 its parent, 3
# its session, 19 its start); status 1 once it is gone, or a zombie, which has
# no folder.
_cleanup_proc_field() {
  local stat
  local -a f
  { stat="$(<"${BERCAIL_PROC_DIR:-/proc}/$1/stat")"; } 2>/dev/null || return 1
  read -ra f <<<"${stat##*) }"
  [[ "${f[0]}" != Z ]] && printf '%s' "${f[$2]}"
}

# This user's processes whose folder is worktree $1 or in it, as "<pid> <start>
# <name>" lines: a dev server a desk started detached, which no hc terminal
# holds, writes there while git removes it. It spares itself and what it runs
# under, the pids in $2 (the terminals left for the space's close; not what
# they run), and pids $3... with all they run: the terminals live at the last
# look, whatever space they claim, are hc's. The name is the kernel's, cut to
# safe characters: argv may hold a secret, or a newline that would make
# another line.
_cleanup_procs() {
  local wt="$1" dir cwd pid p start name
  local -A spared=() owns=() up
  p="$BASHPID"
  while [[ "$p" =~ ^[1-9][0-9]*$ && -z "${spared[$p]:-}" ]]; do
    spared[$p]=1
    p="$(_cleanup_proc_field "$p" 1)" || break
  done
  for p in $2; do spared[$p]=1; done
  shift 2
  for p in "$@"; do [[ -z "$p" ]] || owns[$p]=1; done
  # find runs from /, so it is not one of them.
  while IFS= read -r -d '' dir && IFS= read -r -d '' cwd; do
    pid="${dir##*/}"
    [[ "$pid" =~ ^[1-9][0-9]*$ && -z "${spared[$pid]:-}" && ("$cwd" == "$wt" || "$cwd" == "$wt/"*) ]] || continue
    p="$pid" up=()
    while [[ "$p" =~ ^[1-9][0-9]*$ && -z "${up[$p]:-}" ]]; do
      [[ -z "${owns[$p]:-}" ]] || continue 2
      up[$p]=1
      p="$(_cleanup_proc_field "$p" 1)" || break
    done
    start="$(_cleanup_proc_field "$pid" 19)" && [[ "$start" =~ ^[0-9]+$ ]] || continue
    { name="$(<"$dir/comm")"; } 2>/dev/null || continue
    printf '%s %s %s\n' "$pid" "$start" "${name//[^[:alnum:]._+:@-]/?}"
  done < <(cd / && exec find "${BERCAIL_PROC_DIR:-/proc}/" -mindepth 2 -maxdepth 2 -name cwd -uid "$(id -u)" -printf '%h\0%l\0' 2>/dev/null)
}

# "process <pid> (<name>), ..." for the _cleanup_procs lines $1, or for its
# lines that start with $2 and a space.
_cleanup_named() {
  local pid start name out="" lines="$1"
  [[ -z "${2:-}" ]] || lines="$(sed -n "s/^$2 //p" <<<"$1")"
  while read -r pid start name; do
    [[ -z "$pid" ]] || out+="${out:+, }process $pid ($name)"
  done <<<"$lines"
  printf '%s' "$out"
}

# True while a process of the _cleanup_procs lines $1 runs, the same one by its start.
_cleanup_running() {
  local pid start name
  while read -r pid start name; do
    [[ -z "$pid" || "$(_cleanup_proc_field "$pid" 19)" != "$start" ]] || return 0
  done <<<"$1"
  return 1
}

# Stops what _cleanup_procs finds in worktree $1, sparing as $2... say: TERM,
# then KILL to those still there 5 seconds on, each only while its pid has the
# start time it was found with. Prints "stopped <line>" for each it sent TERM;
# status 1, adding "left <line>" for what runs there then, when one outlives
# KILL by 2 seconds or one it did not find started there: that one is not
# signalled unseen. Each still there gets 5 seconds to end first when its
# session held only those it found, as a trap's rm on its way out does.
_cleanup_stop() {
  local list pid start name sig wait deadline sids="" sent=""
  list="$(_cleanup_procs "$@")"
  [[ -z "$list" ]] || sids=" $(_cleanup_sessions "$list")"
  for sig in TERM:5 KILL:2; do
    wait="${sig#*:}" sig="${sig%:*}"
    _cleanup_running "$list" || break
    while read -r pid start name; do
      [[ -n "$pid" && "$(_cleanup_proc_field "$pid" 19)" == "$start" ]] && kill -s "$sig" "$pid" 2>/dev/null || continue
      [[ "$sig" == KILL ]] || sent+="stopped $pid $start $name"$'\n'
    done <<<"$list"
    deadline=$((SECONDS + wait))
    while _cleanup_running "$list" && ((SECONDS < deadline)); do sleep 0.1; done
  done
  printf '%s' "$sent"
  deadline=$((SECONDS + 5))
  while list="$(_cleanup_procs "$@")" && [[ -n "$list" ]]; do
    ((SECONDS < deadline)) && _cleanup_kin "$list" "$sids" || { sed 's/^/left /' <<<"$list"; return 1; }
    sleep 0.1
  done
}

# The sessions of the _cleanup_procs lines $1 that no other process, of any
# user, was seen in: one that starts in such a session later descends from
# them, even once its parent has exited. A session that also holds a sibling
# job, a terminal, cleanup itself, or a child newer than the list is not one.
# One walk of /proc, so best effort: a member that exits during it unseen
# could leave a successor.
_cleanup_sessions() {
  local dir stat pid start name
  local -a f
  local -A found=() own=() shared=()
  while read -r pid start name; do [[ -z "$pid" ]] || found[$pid]="$start"; done <<<"$1"
  for dir in "${BERCAIL_PROC_DIR:-/proc}"/[0-9]*; do
    stat=""
    { IFS= read -r -d '' stat <"$dir/stat" || [[ -n "$stat" ]]; } 2>/dev/null || continue
    read -ra f <<<"${stat##*) }"
    [[ "${f[0]:-Z}" != Z && "${f[3]:-}" =~ ^[0-9]+$ && "${f[19]:-}" =~ ^[0-9]+$ ]] || continue
    pid="${dir##*/}"
    if [[ "${found[$pid]:-}" == "${f[19]:-}" ]]; then own[${f[3]}]=1; else shared[${f[3]}]=1; fi
  done
  for pid in "${!own[@]}"; do [[ -n "${shared[$pid]:-}" ]] || printf '%s ' "$pid"; done
}

# True when each process of the _cleanup_procs lines $1 still there is in one
# of the sessions $2 lists.
_cleanup_kin() {
  local pid start name sid
  while read -r pid start name; do
    sid="$(_cleanup_proc_field "$pid" 3)" || continue
    [[ "$2 " == *" $sid "* ]] || return 1
  done <<<"$1"
}

# What a cleanup that stops partway leaves: the terminals it ended ($2...),
# the worktree and space that stay, and the archive $1.
_cleanup_left() {
  local dest="$1"
  shift
  printf '%sthe worktree and its space stay%s' "${*:+it ended $*; }" "${dest:+, and .bercail/ is archived in $dest}"
}

# Appends that checkout $1 of repo $2 (branch $3) is retired; $4 is true when
# it was gone already. Dispatch reads it: a handoff there before it names a
# desk that went on purpose, not an unknown one.
_cleanup_retired() {
  local dir="${XDG_STATE_HOME:-$HOME/.local/state}/bercail"
  mkdir -p "$dir" && jq -nc --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg p "$1" --arg r "$2" --arg b "$3" --argjson gone "$4" \
    '{v: 1, at: $at, path: $p, repo: $r, branch: $b} + (if $gone then {gone: true} else {} end)' >>"$dir/retired.jsonl"
}

# How to finish by hand at folder $1, which a cleanup removed only partway.
_cleanup_leftover_how() {
  printf 'once git worktree list in its repo does not name it, stop what still writes there, move the folder aside, close its Herdr space by hand, then run bercail cleanup --gone %s' "$1"
}

# cleanup --gone <path>: a checkout a handoff started, removed without cleanup
# (by hand, or wt remove). The person says nothing was lost; this records it.
# An empty folder left at the path holds nothing to lose, so it goes too.
_cleanup_gone() {
  local path="$1" handoffs line="" repo branch empty=""
  handoffs="${XDG_STATE_HOME:-$HOME/.local/state}/bercail/handoffs.jsonl"
  [[ ! -d "$path" || -L "$path" || -n "$(ls -A "$path" 2>/dev/null)" ]] || empty=1
  if [[ -e "$path" && -z "$empty" ]]; then
    [[ "$(git -C "$path" rev-parse --show-toplevel 2>/dev/null)" != "$(cd "$path" && pwd -P)" ]] \
      || die "$path is still there; bercail cleanup $path retires it"
    die "$path is still there, but holds no checkout; if a cleanup removed it partway, $(_cleanup_leftover_how "$path")"
  fi
  [[ ! -f "$handoffs" ]] || line="$(jq -c --arg p "$path" 'select(.path == $p)' "$handoffs" | tail -1)"
  [[ -n "$line" ]] || die "no handoff names $path, so no job waits on it; nothing to record"
  repo="$(jq -r '.repo // empty' <<<"$line")"
  branch="$(jq -r '.branch // empty' <<<"$line")"
  if [[ -n "$repo" ]] && git -C "$repo" worktree list --porcelain | grep -qxF "worktree $path"; then
    die "git still lists $path as a worktree; run git -C $repo worktree prune, then retry"
  fi
  # rmdir removes only an empty folder, so a file written there since still stops it.
  # It runs in the parent, once that is at its own path, so a link swapped into the
  # path cannot point it at another folder.
  [[ -z "$empty" ]] || (cd -P "${path%/*}/" && [[ "$(pwd -P)" == "${path%/*}" ]] && rmdir -- "${path##*/}") \
    || die "could not remove the empty folder $path, or it is reached through a link; once it is gone, retry"
  _cleanup_retired "$path" "$repo" "$branch" true || die "could not record $path in retired.jsonl"
  info "${empty:+removed the empty folder $path; }recorded $path as retired${branch:+; a dispatch of its job starts a new desk on $branch or a new branch}"
}

cmd_cleanup() {
  local usage="usage: bercail cleanup [--check] <worktree> | bercail cleanup --gone <path>" wt main common repo branch dest="" space t out keep check=0
  local look snap tree window got procs wpids='[]'
  local -a ends=() ended=() killed=() owners=()
  [[ "${1:-}" != --check ]] || { check=1; shift; }
  if [[ "${1:-}" == --gone && "$check" -eq 0 ]]; then
    [[ $# -eq 2 && "$2" == /* ]] || die "--gone takes the checkout's absolute path, as its handoff names it; $usage"
    _cleanup_gone "$2"
    return
  fi
  [[ $# -eq 1 && "$1" != -* ]] || die "$usage"
  [[ -d "$1" ]] || die "$1 is not a directory; $usage"
  wt="$(git -C "$1" rev-parse --show-toplevel 2>/dev/null)" \
    || die "refusing to clean up $1: not a git worktree; if a cleanup removed it partway, $(_cleanup_leftover_how "$(cd "$1" && pwd -P)")"
  wt="$(cd "$wt" && pwd -P)"
  [[ "$(cd "$1" && pwd -P)" == "$wt" ]] || die "refusing to clean up $1: it is inside $wt; name the worktree itself"
  main="$(git_backend_main "$wt")"
  repo="$(basename "$main")"
  common="$(git -C "$wt" rev-parse --path-format=absolute --git-common-dir)"
  branch="$(git -C "$wt" symbolic-ref -q --short HEAD || true)"
  _cleanup_ask check-worktree "$wt" "$main" "$common"

  # Every terminal it will end or close is known, and none is this one, before
  # anything changes. What it cannot see, it does not guess at.
  _cleanup_herdr_helpers || _cleanup_unread "no Herdr helpers (herdr-layout.sh); run bercail update; nothing was removed"
  look="$(_cleanup_ask look "$wt")" || exit
  space="$(jq -r .space <<<"$look")"
  window="$(jq -r 'select(.window) | "open"' <<<"$look")"
  snap="$(jq -c .terminals <<<"$look")"
  tree="$(jq -c .tree <<<"$look")"
  if [[ -n "$space" ]]; then
    mapfile -t ends < <(jq -r '.end[]' <<<"$tree")
    while IFS= read -r t; do
      [[ "$t" != "${HC_TERMINAL_ID:-}" ]] \
        || die "refusing to clean up $wt from its own space ($t); run it from Shep or another shell"
    done < <(jq -r '.end[], .close[]' <<<"$tree")
    # A terminal still at work, waiting on the person, or not saying, is not
    # done; one another space owns is not cleanup's to end.
    out="$(jq -r --argjson tree "$tree" '[.[] | select((.address | IN($tree.end[], $tree.close[]))
      and (.status | IN("working", "blocked", "unknown"))) | "terminal \(.address) is \(.status)"] + $tree.problems | join("; ")' <<<"$snap")"
    [[ -z "$out" ]] || die "refusing to clean up $wt: $out; nothing was removed"
    wpids="$(jq -c --argjson tree "$tree" '[.[] | select(.live and (.address | IN($tree.close[]))) | .pid]' <<<"$snap")"
  fi
  _cleanup_questions "$wt" "$tree"

  [[ ! -d "$wt/.bercail" ]] || _cleanup_ask check-archive "$wt" "$(_cleanup_archive_root "$repo")"
  if ((check)); then
    # The first look reads no terminals when no space is on the worktree.
    [[ -n "$space" ]] || look="$(_cleanup_look_again "$wt" "$look")" || _cleanup_unread "$look; nothing was removed"
    snap="$(jq -c .terminals <<<"$look")"
    # The terminals it ends are spared alone too: what they run is the sweep's
    # once they have ended.
    owners=()
    out="$(jq -r --argjson w "$wpids" --argjson tree "$tree" '[.[] | select(.live and (.address | IN($tree.end[]))) | .pid] as $e
      | ($w + $e | join(" ")), (.[] | select(.live) | .pid | select(IN($w[], $e[]) | not))' <<<"$snap")" \
      || _cleanup_unread "could not read the terminals' pids; nothing was removed"
    mapfile -t owners <<<"$out"
    procs="$(_cleanup_named "$(_cleanup_procs "$wt" "${owners[@]}")")"
    info "cleanup would retire $wt: $([[ -d "$wt/.bercail" ]] && printf 'archive its .bercail/, ')${ends[*]:+end ${ends[*]}, }${procs:+stop $procs, }remove the worktree${branch:+ (branch $branch stays)}${space:+, close Herdr space $space}"
    return 0
  fi
  if [[ -d "$wt/.bercail" ]]; then
    dest="$(_cleanup_archive "$wt" "$repo")"
    info "archived .bercail/ to $dest/.bercail"
  else
    info "no .bercail/ in $wt to archive"
  fi
  # Each kill, the removal and the close wait on a fresh look at the whole
  # tree: an end wakes a parent outside it, hc brings one back, an agent
  # starts another. A member that ended with its parent is not ended again.
  for t in "${ends[@]}" ""; do
    [[ -z "$t" || " ${ended[*]} " != *" $t "* ]] || continue
    got="$(_cleanup_recheck "$wt" "$look")" \
      || _cleanup_unread "cleanup stopped: $got; $(_cleanup_left "$dest" "${killed[@]}")"
    out="$(jq -r '.problems | join("; ")' <<<"$got")"
    [[ -z "$out" ]] || die "cleanup stopped: $out; $(_cleanup_left "$dest" "${killed[@]}")"
    owners=()
    out="$(jq -r --argjson w "$wpids" '.spared[] | select(IN($w[]) | not)' <<<"$got")" \
      || _cleanup_unread "cleanup stopped: could not read the terminals' pids; $(_cleanup_left "$dest" "${killed[@]}")"
    [[ -z "$out" ]] || mapfile -t owners <<<"$out"
    while IFS= read -r out; do
      [[ " ${ended[*]} " != *" $out "* ]] || continue
      ended+=("$out")
      info "terminal $out had ended already"
    done < <(jq -r '.ended[]' <<<"$got")
    [[ -n "$t" && " ${ended[*]} " != *" $t "* ]] || continue
    "$HC" kill "$t" >/dev/null \
      || die "could not end terminal $t; $(_cleanup_left "$dest" "${killed[@]}")"
    ended+=("$t")
    killed+=("$t")
    "$HC" rm "$t" >/dev/null 2>&1 || true
    info "ended terminal $t"
    _cleanup_wait_dying "$t" "$snap"
  done
  # Off the worktree before it goes; cleanup may run from inside it.
  cd /
  # It spares what the last look saw live; one it saw at work stopped it there.
  out="$(_cleanup_stop "$wt" "$(jq -r 'join(" ")' <<<"$wpids")" "${owners[@]}")" || {
    procs="$(_cleanup_named "$out" stopped)"
    die "cleanup stopped: $(_cleanup_named "$out" left) still runs in $wt${procs:+ after it sent TERM to $procs}; $(_cleanup_left "$dest" "${killed[@]}")"
  }
  procs="$(_cleanup_named "$out" stopped)"
  [[ -z "$procs" ]] || info "stopped $procs, which ran in $wt"
  # A terminal that came since the last look, spared or not, keeps the worktree.
  got="$(_cleanup_recheck "$wt" "$look")" \
    || _cleanup_unread "cleanup stopped: $got; $(_cleanup_left "$dest" "${killed[@]}")"
  out="$(jq -r '.problems | join("; ")' <<<"$got")"
  [[ -z "$out" ]] || die "cleanup stopped: $out; $(_cleanup_left "$dest" "${killed[@]}")"
  # git drops the worktree even when a file written there meanwhile keeps its
  # folder, and a rerun finds no checkout: say how to finish.
  git --git-dir="$common" worktree remove "$wt" \
    || die "could not remove the worktree $wt${ends[*]:+ after ending ${ends[*]}}; its space stays${dest:+, and .bercail/ is archived in $dest}; if git removed it partway, $(_cleanup_leftover_how "$wt")"
  [[ ! -e "$wt" && ! -L "$wt" ]] \
    || die "git removed the worktree $wt, but something wrote its folder again; its space stays; $(_cleanup_leftover_how "$wt")"
  info "removed worktree $wt${branch:+; branch $branch stays}"
  # It is retired either way; unrecorded, its job's next dispatch asks for --gone.
  _cleanup_retired "$wt" "$main" "$branch" false \
    || warn "could not record $wt in retired.jsonl; a dispatch of its job will ask you to run bercail cleanup --gone $wt"
  if [[ -z "$space" ]]; then
    info "no Herdr space was open on $wt"
  else
    if [[ -n "$window" ]]; then
      keep="$(_wt_herdr_focused_space || true)"
      got="$(_cleanup_recheck "$wt" "$look")" \
        || _cleanup_unread "removed worktree $wt, but did not close Herdr space $space: $got; close it by hand"
      out="$(jq -r '.problems | join("; ")' <<<"$got")"
      [[ -z "$out" ]] || die "removed worktree $wt, but left Herdr space $space open: $out; close it by hand once that is done"
      "$HERDR_APP" "do" space.close --id "$space" --confirmed true >/dev/null \
        || die "herdr-app did not close space $space; close it by hand"
      [[ "$keep" == "$space" ]] || _wt_herdr_keep_user_focus "$keep"
    fi
    info "closed Herdr space $space"
  fi
  # The records of those that ended with their parent, once nothing else waits.
  for t in "${ended[@]}"; do
    [[ " ${killed[*]} " == *" $t "* ]] || "$HC" rm "$t" >/dev/null 2>&1 || true
  done
  # What the person sees, not only the space it closed.
  [[ -z "$window" ]] || "$HERDR_APP" ls 2>/dev/null \
    | jq -r '"Herdr sidebar: \(.spaces | length) open, \(.recent // [] | length) recent"' || true
}
