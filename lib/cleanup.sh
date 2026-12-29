# shellcheck shell=bash
# shellcheck disable=SC1010 # "do" is a herdr-app subcommand here, not the keyword
# bercail cleanup <worktree>: retire a finished checkout in one step. It copies
# the ignored .bercail/ evidence to the archive, ends the space's desk, its
# siblings and what they started, parents first, stops this user's processes
# still running in the worktree, removes it and closes its Herdr space. The
# local branch goes only if landed. It refuses work nobody reviewed, commits
# on neither trunk nor a remote branch, and a terminal it would end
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

# What changed on $1 since the first look $2, or why the read failed (status 1).
# stop also stops what runs there. Compare the original bytes to compact JSON
# (src/json.ts): jq repairs invalid UTF-8 and keeps only the last duplicate key.
_cleanup_recheck() {
  local out reply step="${3:-look-again}" what="its look at what Herdr shows"
  # would-stop reads Herdr again only if the first look found no space.
  [[ -z "${4:-}" ]] || what="cleanup's would-stop"
  [[ "$step" != stop ]] || what="its last look, and its stop of what runs in $1,"
  # Keep the reader outside the worktree. Reject NUL before Bash drops it
  # in command substitution. bin/bercail sets pipefail for the helper's status.
  if out="$(run_compiled cleanup "$step" -- "$1" <<<"$2" | (
    cd / || exit 1
    LC_ALL=C IFS= read -r -d '' reply && exit 1
    printf '%s' "$reply"
  ))"; then
    reply="$(jq -ces --arg step "$step" '
      def line: type == "string" and (test("[[:cntrl:]]") | not);
      select(length == 1) | .[0] | select(
        if $step == "would-stop" then (.found | line)
        else (.ended | type == "array" and all(.[]; line and length > 0))
          and (.problems | type == "array" and all(.[]; type == "string" and test("[^[:cntrl:][:space:]]")))
          and ($step != "stop" or ((.stopped | line) and (.left | line)))
        end)' <<<"$out" 2>/dev/null)" && [[ -n "$reply" && "$reply" == "$out" ]] && printf '%s' "$reply" && return
    out=""
  fi
  printf '%s' "${out:-$what did not finish}"
  return 1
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
  local path="$1" handoffs line="" repo branch empty="" contents status
  handoffs="${XDG_STATE_HOME:-$HOME/.local/state}/bercail/handoffs.jsonl"
  [[ ! -L "$path" ]] || die "$path is a link; check it by hand before recording it as gone"
  if [[ -d "$path" ]]; then
    contents="$(ls -A "$path")" || _cleanup_unread "could not read $path; nothing was removed"
    [[ -n "$contents" ]] || empty=1
  fi
  if [[ -e "$path" && -z "$empty" ]]; then
    [[ "$(git -C "$path" rev-parse --show-toplevel 2>/dev/null)" != "$(cd "$path" && pwd -P)" ]] \
      || die "$path is still there; bercail cleanup $path retires it"
    die "$path is still there, but holds no checkout; if a cleanup removed it partway, $(_cleanup_leftover_how "$path")"
  fi
  [[ ! -f "$handoffs" ]] || line="$(jq -c --arg p "$path" 'select(.path == $p)' "$handoffs" | tail -1)"
  [[ -n "$line" ]] || die "no handoff names $path, so no job waits on it; nothing to record"
  repo="$(jq -r '.repo // empty' <<<"$line")"
  branch="$(jq -r '.branch // empty' <<<"$line")"
  if [[ -n "$repo" ]]; then
    status="$(run_compiled cleanup check-gone -- "$repo" "$path")" || status=""
    case "$status" in
      listed) die "git still lists $path as a worktree; run git -C $repo worktree prune, then retry" ;;
      present) [[ -n "$empty" && ! -L "$path" ]] || die "$path is still there; check it by hand before recording it as gone" ;;
      absent) ;;
      *) _cleanup_unread "could not check $path against the full list of worktrees in $repo; check the repo and retry" ;;
    esac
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
  local look snap tree window got procs tip step
  local -a ends=() ended=() killed=()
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
  branch="$(git -C "$wt" branch --show-current)" || { branch=""; warn "branch stays: cannot read its name"; }
  tip="$(git -C "$wt" rev-parse --verify HEAD)" || tip=""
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
  fi
  _cleanup_ask check-questions "$wt" <<<"$look"

  [[ ! -d "$wt/.bercail" ]] || _cleanup_ask check-archive "$wt" "$(_cleanup_archive_root "$repo")"
  if ((check)); then
    got="$(_cleanup_recheck "$wt" "$look" would-stop "$space")" || _cleanup_unread "$got; nothing was removed"
    procs="$(jq -er .found <<<"$got")" || _cleanup_unread "cleanup's would-stop did not finish; nothing was removed"
    info "cleanup would retire $wt: $([[ -d "$wt/.bercail" ]] && printf 'archive its .bercail/, ')${ends[*]:+end ${ends[*]}, }${procs:+stop $procs, }remove the worktree${space:+, close Herdr space $space}"
    [[ -z "$branch" ]] || run_compiled cleanup branch --preview "$wt" -- "$main" "$branch" "$tip" || warn "branch $branch stays: cannot check it"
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
  # The final look and the signals run in the same process.
  for t in "${ends[@]}" ""; do
    [[ -z "$t" || " ${ended[*]} " != *" $t "* ]] || continue
    step="look-again"
    [[ -n "$t" ]] || step=stop
    got="$(_cleanup_recheck "$wt" "$look" "$step")" \
      || _cleanup_unread "cleanup stopped: $got; $(_cleanup_left "$dest" "${killed[@]}")"
    out="$(jq -r '.problems | join("; ")' <<<"$got")"
    [[ -z "$out" ]] || die "cleanup stopped: $out; $(_cleanup_left "$dest" "${killed[@]}")"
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
  procs="$(jq -er .stopped <<<"$got")" && out="$(jq -er .left <<<"$got")" \
    || _cleanup_unread "cleanup stopped: could not read what runs in $wt; $(_cleanup_left "$dest" "${killed[@]}")"
  [[ -z "$out" ]] \
    || die "cleanup stopped: $out still runs in $wt${procs:+ after it sent TERM to $procs}; $(_cleanup_left "$dest" "${killed[@]}")"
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
  info "removed worktree $wt"
  [[ -z "$branch" ]] || run_compiled cleanup branch -- "$main" "$branch" "$tip" || warn "branch $branch stays: cannot check it"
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
