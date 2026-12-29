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

# Both parts of preparation answer on fd 3, leaving stdout for human notices.
# Reject NUL before command substitution drops it, and protect trailing newlines.
_cleanup_ask() {
  local -n parts="$1"
  local mode=real step="$3" failed="cleanup's $3 did not finish; nothing was removed"
  local got out checked here rc=0
  [[ "$2" == 0 ]] || mode=check
  shift 3
  [[ "$step" != prepare ]] || set -- "$1" "$mode" "${@:2}"
  {
    got="$(
      set -o pipefail
      run_compiled cleanup "$step" -- "$@" 3>&1 >&4 | (
        cd / || exit 1
        LC_ALL=C IFS= read -r -d '' out && exit 1
        printf '%s.' "$out"
      )
    )" || rc=$?
  } 4>&1
  case "$rc" in
    0) ;;
    3) exit 1 ;;
    1 | 127 | 129 | 13[1-9]) _cleanup_unread "$failed" ;;
    130) [[ "$mode" == check ]] && _cleanup_unread "$failed"; exit 130 ;;
    *) exit "$rc" ;;
  esac
  got="${got%.}"
  out="${got%$'\n'*}"
  # A damaged branch or terminal can still be a string. jq also repairs bad
  # UTF-8 and drops duplicate keys. Compare both renderings to the original.
  here="$(cd -- "$1" && pwd -P && printf .)" || _cleanup_unread "$failed"
  checked="$(jq -esj --arg here "$here" --arg mode "$mode" --arg step "$step" '
    def text: type == "string" and index("\u0000") == null;
    def path: text and startswith("/") and length > 1;
    def id: text and length > 0 and (test("[[:space:][:cntrl:]]") | not);
    def ids: type == "array" and all(.[]; id);
    def terminal: (.address | id) and (.live | type == "boolean") and (.dies | type == "boolean")
      and (.status | text) and ([.parent,.role,.bs,.hs] | all(. == null or text))
      and (has("parent") and has("role") and has("bs") and has("hs") and has("pid") and has("start"))
      and ([.pid,.start] | all(. == null or type == "number"))
      and (if .live then (.pid | type == "number" and . >= 1 and floor == .) else true end);
    select(length == 1) | .[0] | select(
      (.wt | path and . + "\n." == $here) and
      if $step == "target" then
        length == 5 and (.main | path) and (.common | path)
        and (.branch | text and (test("[\u0000-\u0020\u007f]") | not))
        and (.tip | text and test("^([a-f0-9]{40}([a-f0-9]{24})?)?\\z"))
      else
        length == 3 and (.preview | text and ((length > 0) == ($mode == "check")))
        and (.look | (.space | . == "" or id) and (.window | type == "boolean")
          and (.terminals | type == "array" and all(.[]; terminal))
          and (.tree | (.end | ids) and (.close | ids) and .problems == []))
      end)
    | tojson | ., "\n", @base64' <<<"$out")" && [[ -n "$checked" ]] && test "$checked" = "$got" || _cleanup_unread "$failed"
  # NUL-delimited paths retain even a final newline. Require jq to finish.
  mapfile -d '' -t parts < <(jq -j --arg step "$step" '
    (if $step == "target" then .wt, .main, .common, .branch, .tip
     else .preview, (.look | tojson), (.look.terminals | tojson), .look.space,
       (if .look.window then "open" else "" end), .look.tree.end[] end)
    | ., "\u0000"' <<<"$out" && printf '\0') || _cleanup_unread "$failed"
  ((${#parts[@]} >= 6)) && [[ -z "${parts[-1]}" ]] || _cleanup_unread "$failed"
}

# Dies with status 2: what cleanup needs to read did not answer.
_cleanup_unread() {
  printf 'error: %s\n' "$*" >&2
  exit 2
}

# Keep the layout's HOME, even when not exported or not UTF-8. Pass the
# destination as bytes and require an exact receipt before the first kill.
_cleanup_archive() {
  local -n saved="$3"
  local wt="$1" repo="$2" dir name stamp failed="cleanup's archive did not finish; nothing was removed"
  name="$(basename "$wt")" || _cleanup_unread "$failed"
  stamp="$(date -u +%Y%m%dT%H%M%SZ)" || _cleanup_unread "$failed"
  dir="$HOME/Work/worktree-archives/$repo"
  saved="$dir/$stamp-${name#"$repo".}"
  (
    set -o pipefail
    umask 077
    mkdir -p "$dir" || die "could not make the archive dir $dir; nothing was removed"
    # Keep the layout's match rules (including nocasematch) and $(...)'s newline stripping.
    [[ "$(cd "$dir" && pwd -P)/" != "$wt/"* ]] || die "the archive dir $dir is inside $wt; nothing was removed"
    printf '%s\0' "$saved" | run_compiled cleanup archive -- "$wt" | cmp -s - /dev/fd/3 3<<<archived || {
      case "${PIPESTATUS[1]}" in
        3) exit 1 ;;
        130) exit 130 ;;
        *) _cleanup_unread "$failed" ;;
      esac
    }
  ) || exit $?
  [[ -d "$saved/.bercail" && ! -L "$saved/.bercail" ]] || _cleanup_unread "$failed"
}

# What changed on $1 since the first look $2, or why the read failed (status 1).
# stop also stops what runs there. Compare the original bytes to compact JSON
# (src/json.ts): jq repairs invalid UTF-8 and keeps only the last duplicate key.
_cleanup_recheck() {
  local out reply step="${3:-look-again}" what="its look at what Herdr shows"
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
        (.ended | type == "array" and all(.[]; line and length > 0))
        and (.problems | type == "array" and all(.[]; type == "string" and test("[^[:cntrl:][:space:]]")))
        and ($step != "stop" or ((.stopped | line) and (.left | line))))' <<<"$out" 2>/dev/null)" && [[ -n "$reply" && "$reply" == "$out" ]] && printf '%s' "$reply" && return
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

# How to finish by hand at folder $1, which a cleanup removed only partway.
_cleanup_leftover_how() {
  printf 'once git worktree list in its repo does not name it, stop what still writes there, move the folder aside, close its Herdr space by hand, then run bercail cleanup --gone %s' "$1"
}

cmd_cleanup() {
  local usage="usage: bercail cleanup [--check] <worktree> | bercail cleanup --gone <path>" wt main common repo branch dest="" space t out keep check=0
  local look snap window got procs tip step
  local -a ends=() ended=() killed=() fields=()
  [[ "${1:-}" != --check ]] || { check=1; shift; }
  if [[ "${1:-}" == --gone && "$check" -eq 0 ]]; then
    [[ $# -eq 2 && "$2" == /* ]] || die "--gone takes the checkout's absolute path, as its handoff names it; $usage"
    run_compiled cleanup gone -- "$2"
    return
  fi
  [[ $# -eq 1 && "$1" != -* ]] || die "$usage"
  [[ -d "$1" ]] || die "$1 is not a directory; $usage"
  _cleanup_ask fields "$check" target "$1"
  wt="${fields[0]}" main="${fields[1]}" common="${fields[2]}" branch="${fields[3]}" tip="${fields[4]}"
  repo="${main##*/}"

  _cleanup_herdr_helpers || _cleanup_unread "no Herdr helpers (herdr-layout.sh); run bercail update; nothing was removed"
  # A layout can set HC_TERMINAL_ID without exporting it.
  _cleanup_ask fields "$check" prepare "$wt" "$main" "$branch" "$tip" "${HC_TERMINAL_ID:-}"
  if ((check)); then
    printf '%s\n' "${fields[0]}"
    return 0
  fi
  look="${fields[1]}" snap="${fields[2]}" space="${fields[3]}" window="${fields[4]}"
  ends=("${fields[@]:5:${#fields[@]}-6}")
  if [[ -d "$wt/.bercail" ]]; then
    _cleanup_archive "$wt" "$repo" dest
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
  run_compiled cleanup record-retired -- "$wt" "$main" "$branch" \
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
