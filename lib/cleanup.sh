# shellcheck shell=bash
# bercail cleanup <worktree>: retire a finished checkout in one step. It copies
# the ignored .bercail/ evidence to the archive, ends the space's desk, its
# siblings and what they started, parents first, stops this user's processes
# still running in the worktree, removes it and closes its Herdr space. The
# local branch goes only if landed. It refuses work nobody reviewed, commits
# on neither trunk nor a remote branch, and a terminal it would end
# that is working or blocked, and a question to the person still about it, and
# stops partway when a terminal changes. The guard asks the person before it
# runs. The cleanup routine reads --check, which stops before the archive.
# Exit 1 is a refusal; 2, that it could not read the Herdr app, hc or Shep's
# questions, or finish its own checks. Once the worktree
# is gone it adds a line to retired.jsonl, which tells dispatch the job's desk
# went on purpose, so the job may get a new one; --gone records one removed
# some other way.

# Preparation answers on fd 3, leaving stdout for human notices.
# Reject NUL before command substitution drops it, and protect trailing newlines.
_cleanup_ask() {
  local -n parts="$1"
  local mode=real failed="cleanup's prepare did not finish; nothing was removed"
  local got out checked here now rc=0
  [[ "$2" == 0 ]] || mode=check
  # CDPATH or a logical .. can take Bash somewhere other than Git. Have prepare compare before copying.
  here="$(cd -- "$3" && pwd -P && printf .)" || _cleanup_unread "cleanup's target did not finish; nothing was removed"
  {
    got="$(
      set -o pipefail
      run_compiled cleanup prepare -- "$3" "$mode" "${HC_TERMINAL_ID:-}" "${here%$'\n.'}" 3>&1 >&4 | (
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
  # A symlink in the caller's path may have changed during the copy.
  now="$(cd -- "$3" && pwd -P && printf .)" && test "$now" = "$here" || _cleanup_unread "$failed"
  # A damaged branch or terminal can still be a string. jq also repairs bad
  # UTF-8 and drops duplicate keys. Compare both renderings to the original.
  checked="$(jq -esj --arg here "$here" --arg mode "$mode" '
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
      length == 8 and (.wt | path and . + "\n." == $here) and (.main | path) and (.common | path)
      and (.branch | text and (test("[\u0000-\u0020\u007f]") | not))
      and (.tip | text and test("^([a-f0-9]{40}([a-f0-9]{24})?)?\\z"))
      and (.preview | text and ((length > 0) == ($mode == "check")))
      and (.saved | text and (. == "" or ($mode == "real" and test("^[0-9]{8}T[0-9]{6}Z-[^/]*\\z"))))
      and (.look | (.space | . == "" or id) and (.window | type == "boolean")
        and (.terminals | type == "array" and all(.[]; terminal))
        and (.tree | (.end | ids) and (.close | ids) and .problems == [])))
    | tojson | ., "\n", @base64' <<<"$out")" && [[ -n "$checked" ]] && test "$checked" = "$got" || _cleanup_unread "$failed"
  # NUL-delimited paths retain even a final newline. Require jq to finish.
  mapfile -d '' -t parts < <(jq -j '
    (.wt, .main, .preview, tojson, .saved)
    | ., "\u0000"' <<<"$out" && printf '\0') || _cleanup_unread "$failed"
  ((${#parts[@]} == 6)) && [[ -z "${parts[-1]}" ]] || _cleanup_unread "$failed"
  if [[ -n "${parts[4]}" ]]; then
    parts[4]="$HOME/Work/worktree-archives/${parts[1]##*/}/${parts[4]}"
    [[ -d "${parts[4]}/.bercail" && ! -L "${parts[4]}/.bercail" ]] || _cleanup_unread "$failed"
  elif [[ "$mode" == real && -d "${parts[0]}/.bercail" ]]; then
    _cleanup_unread "$failed"
  fi
}

# Dies with status 2: what cleanup needs to read did not answer.
_cleanup_unread() {
  printf 'error: %s\n' "$*" >&2
  exit 2
}

cmd_cleanup() {
  local usage="usage: bercail cleanup [--check] <worktree> | bercail cleanup --gone <path>" check=0
  local -a fields=()
  [[ "${1:-}" != --check ]] || { check=1; shift; }
  if [[ "${1:-}" == --gone && "$check" -eq 0 ]]; then
    [[ $# -eq 2 && "$2" == /* ]] || die "--gone takes the checkout's absolute path, as its handoff names it; $usage"
    run_compiled cleanup gone -- "$2"
    return
  fi
  [[ $# -eq 1 && "$1" != -* ]] || die "$usage"
  [[ -d "$1" ]] || die "$1 is not a directory; $usage"
  # A byte comparison in Effect can miss a match this shell would have refused.
  if ((check == 0)) && builtin shopt -q nocasematch; then
    die "refusing cleanup with nocasematch on; turn it off in Bash startup or BASHOPTS and try again"
  fi
  _cleanup_ask fields "$check" "$1"
  if ((check)); then
    printf '%s\n' "${fields[2]}"
    return 0
  fi
  # No shell in between: a stopped cleanup must not go on without its caller.
  exec_compiled cleanup remove -- "${fields[4]}" <<<"${fields[3]}"
}
