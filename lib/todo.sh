#!/usr/bin/env bash
# shellcheck shell=bash
# bercail todo: what only the person can do (a login, a vault, a device), in
# the todo tool they already read. A target is one list there, by name; routes
# send a repo's todos to a target, and the default takes the rest. Targets and
# routes live in todo.json beside config.toml, written only by `bercail todo
# target` and `route`; an old [todo] backend in config.toml is the target
# "config". lib/todo/fizzy.sh adds cards. src/todoBackends.ts checks board
# URLs, reads and closes cards, and src/todoStep.ts reads a runbook's step.
#
#   bercail todo add "TITLE" [--notes TEXT] [--from-doc FILE#STEP] [--due YYYY-MM-DD] [--issue ID] [--repo DIR] [--target NAME]
#   bercail todo step FILE#STEP [--repo DIR]
#   bercail todo list [--target NAME] [--json]
#   bercail todo show ID [--target NAME]
#   bercail todo done ID [--target NAME]
#   bercail todo supersede ID (--by ID | --reason TEXT | both) [--target NAME]
#   bercail todo target add NAME URL [--backend NAME] [--json] | list [--json] | show NAME [--json] | rm NAME
#   bercail todo route REPO TARGET | --default TARGET | --rm REPO | --rm --default
#
# A backend prints the todo it adds as JSON, as src/todoBackends.ts does those it reads:
#   {id, title, notes, due, done, url}   (id a string, due YYYY-MM-DD or null)

# shellcheck source=lib/git-backend.sh
source "$(dirname "${BASH_SOURCE[0]}")/git-backend.sh"

TODO_USAGE='usage: bercail todo add "TITLE" [--notes TEXT] [--from-doc FILE#STEP] [--due YYYY-MM-DD] [--issue ID] [--repo DIR] [--target NAME] | step FILE#STEP [--repo DIR] | list [--target NAME] [--json] | show ID [--target NAME] | done ID [--target NAME] | supersede ID (--by ID | --reason TEXT | both) [--target NAME] | target add|list|show|rm | route REPO TARGET'
# Seconds a backend call may take.
TODO_TIMEOUT=30

_todo_err() {
  printf 'bercail todo: %s\n' "$*" >&2
}

# One JSON line per todo bercail added ({at, target, backend, id, url, title,
# issue, repo}), one per todo Shep marked done ({at, target, backend, id,
# done: true}), and one per todo the plan dropped ({at, target, backend, id,
# title, superseded: true, by, reason}). Lines from before targets have no target:
# they are "config"'s.
todo_ledger_file() {
  printf '%s/bercail/todos.jsonl' "${XDG_STATE_HOME:-$HOME/.local/state}"
}

# {default, targets: {NAME: {backend, ...}}, routes: {MAIN_CHECKOUT: NAME}}.
todo_targets_file() {
  printf '%s/todo.json' "$(dirname "$BERCAIL_USER_CONFIG")"
}

# The backends this bercail has, space-separated.
_todo_backends() {
  local f names=()
  for f in "$(dirname "${BASH_SOURCE[0]}")"/todo/*.sh; do
    [[ -f "$f" ]] && names+=("$(basename "$f" .sh)")
  done
  printf '%s' "${names[*]}"
}

# Sources backend NAME; fails when bercail has none of that name.
_todo_source() {
  local file
  file="$(dirname "${BASH_SOURCE[0]}")/todo/$1.sh"
  [[ "$1" =~ ^[a-z0-9_]+$ && -f "$file" ]] || return 1
  # shellcheck source=/dev/null
  source "$file"
}

_todo_names() {
  jq -r '.targets | keys | if length == 0 then "none" else join(", ") end' <<<"$1"
}

# Loads target NAME from STATE: TODO_TARGET, TODO_BACKEND, TODO_TARGET_JSON,
# TODO_TARGET_FROM, and its backend's functions.
_todo_use() {
  local state="$1" name="$2" target backend from
  target="$(jq -c --arg n "$name" '.targets[$n] // empty' <<<"$state")"
  if [[ -z "$target" ]]; then
    _todo_err "no todo target \"$name\"; the targets are: $(_todo_names "$state") (bercail todo target list)"
    return 1
  fi
  backend="$(jq -r '.backend // ""' <<<"$target")"
  if [[ "$(jq -r '.from // ""' <<<"$target")" == config.toml ]]; then
    from="[todo.$backend] in $BERCAIL_USER_CONFIG"
    _todo_source "$backend" || { _todo_err "unknown [todo] backend \"$backend\" in $BERCAIL_USER_CONFIG; bercail has: $(_todo_backends)"; return 1; }
  else
    from="$(todo_targets_file)"
    _todo_source "$backend" || { _todo_err "todo target \"$name\" names backend \"$backend\", which bercail does not have (it has: $(_todo_backends))"; return 1; }
  fi
  # shellcheck disable=SC2034 # read by lib/todo/<backend>.sh
  TODO_TARGET="$name" TODO_BACKEND="$backend" TODO_TARGET_JSON="$target" TODO_TARGET_FROM="$from"
}

# The backend's OP, given at most SECONDS.
_todo_call() {
  local seconds="$1" op="$2" rc=0
  shift 2
  _git_backend_bounded "$seconds" "todo_${TODO_BACKEND}_$op" "$@" || rc=$?
  [[ "$rc" -ne 124 ]] || _todo_err "$TODO_BACKEND did not answer within ${seconds}s"
  return "$rc"
}

# The named target for a new todo, else the repo's route or the default.
_todo_resolve() {
  local -a found
  command -v jq >/dev/null || { _todo_err 'jq: command not found'; return 1; }
  jq -n empty || return 1
  mapfile -d '' -t found < <(run_compiled todo resolve -- "$@")
  wait "$!" || return 1
  _todo_use "${found[1]}" "${found[0]}"
}

_todo_ledger_add() {
  local file
  file="$(todo_ledger_file)"
  mkdir -p "$(dirname "$file")"
  jq -c "$@" >>"$file"
}

# bercail job (src/jobs/), for a todo linked to a trail, trail:N.
_todo_job() {
  run_compiled job "$@"
}

todo_add() {
  local title="" notes="" doc="" from_doc=0 due="" issue="" repo="" target="" main="" item line rc
  # bd as Shep runs it, with the brief's time and retries (lib/shep-context.sh).
  # shellcheck disable=SC2034 # read by _shep_bd and _shep_bd_issue
  local SHEP_BD_WAIT=10 SHEP_BD_TRIES=10
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --notes) notes="${2:-}"; shift 2 || shift $# ;;
      --notes=*) notes="${1#*=}"; shift ;;
      --from-doc) from_doc=1 doc="${2:-}"; shift 2 || shift $# ;;
      --from-doc=*) from_doc=1 doc="${1#*=}"; shift ;;
      --due) due="${2:-}"; shift 2 || shift $# ;;
      --due=*) due="${1#*=}"; shift ;;
      --issue) issue="${2:-}"; shift 2 || shift $# ;;
      --issue=*) issue="${1#*=}"; shift ;;
      --repo) repo="${2:-}"; shift 2 || shift $# ;;
      --repo=*) repo="${1#*=}"; shift ;;
      --target) target="${2:-}"; shift 2 || shift $# ;;
      --target=*) target="${1#*=}"; shift ;;
      --) [[ $# -eq 2 && -z "$title" ]] || usage "bercail todo: $TODO_USAGE (-- goes last, before the title)"; title="$2"; shift 2 ;;
      -*) usage "bercail todo: $TODO_USAGE" ;;
      *) [[ -z "$title" ]] || usage "bercail todo: $TODO_USAGE (quote the title)"; title="$1"; shift ;;
    esac
  done
  title="$(printf '%s' "$title" | tr '\n\t\r' '   ' | sed 's/  */ /g; s/^ //; s/ $//')"
  [[ -n "$title" ]] || usage "bercail todo: $TODO_USAGE"
  [[ -z "$due" || "$due" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || usage "bercail todo: --due takes a date as YYYY-MM-DD"
  # The issue's or doc's repo is the one it was asked from when --repo does not name it.
  [[ -z "$issue" && "$from_doc" -eq 0 ]] || repo="${repo:-$PWD}"
  if [[ -n "$repo" ]]; then
    main="$(run_compiled todo repo -- "$repo")" || return 1
  fi
  if [[ "$issue" =~ ^trail:[1-9][0-9]{0,8}$ ]]; then
    # Before the backend: a todo must not point at a trail that is not there.
    _todo_job show "$issue" --repo "$main" --json </dev/null >/dev/null 2>&1 \
      || { _todo_err "Entire has no $issue for $main (bercail job show $issue --repo $main); pass its checkout with --repo"; return 1; }
  elif [[ -n "$issue" ]]; then
    [[ "$issue" =~ ^[A-Za-z0-9._-]+$ ]] || usage "bercail todo: issue id '$issue' is neither a beads id nor a trail (trail:N)"
    # Before the backend: a todo must not point at an issue that is not there.
    # A bd that fails has printed its error.
    rc=0
    _shep_bd_issue "$main" "$issue" >/dev/null || rc=$?
    ((rc != 1)) || { _todo_err "bd does not know $issue in $main; pass its checkout with --repo"; return 1; }
    ((rc == 0)) || return 1
  fi
  if ((from_doc)); then
    doc="$(run_compiled todo quote -- "$main" "$doc")" || return
    notes="${notes:+$notes$'\n\n'}$doc"
  fi
  # The job is local to the person's machine: the backend's reader gets the id only as a last line.
  [[ -z "$issue" ]] || notes="${notes:+$notes$'\n\n'}bercail: $issue in $(basename "$main")"
  _todo_resolve "$target" "$main" || return 1
  item="$(_todo_call "$TODO_TIMEOUT" add "$title" "$notes" "$due")" || return 1
  jq -e '(.id | type) == "string" and .id != ""' <<<"$item" >/dev/null 2>&1 \
    || { _todo_err "$TODO_BACKEND did not return the todo it made: $item"; return 1; }
  _todo_ledger_add -n --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg t "$TODO_TARGET" --arg b "$TODO_BACKEND" --argjson item "$item" \
    --arg issue "$issue" --arg repo "$main" \
    '{at: $at, target: $t, backend: $b, id: $item.id, url: $item.url, title: $item.title}
     + (if $issue == "" then {} else {issue: $issue, repo: $repo} end)'
  printf 'added to %s: %s\n' "$TODO_TARGET" "$(_todo_line "$item")"
  [[ -n "$issue" ]] || return 0
  line="bercail todo: \"$(jq -r .title <<<"$item")\" waits on the person in $TODO_BACKEND ($TODO_TARGET): $(jq -r '.url // "(no link)"' <<<"$item")"
  if [[ "$issue" == trail:* ]]; then
    if printf '%s' "$line" | _todo_job comment "$issue" --repo "$main" >/dev/null 2>&1; then
      printf 'linked on %s\n' "$issue"
    else
      _todo_err "added, but bercail could not comment on $issue in $main; add the link by hand: bercail job comment $issue --repo $main"
      return 1
    fi
  elif (cd "$main" && _shep_bd comment "$issue" "$line" </dev/null >/dev/null 2>&1); then
    printf 'linked on %s\n' "$issue"
  else
    _todo_err "added, but bd could not comment on $issue in $main; add the link by hand: bd comment $issue \"$line\""
    return 1
  fi
}

# One todo as a line: title, due date, link.
_todo_line() {
  jq -r '[.title, (if .due then "due \(.due)" else empty end), (.url // empty)] | join(" · ")' <<<"$1"
}

cmd_todo() {
  local op="${1:-}"
  shift || true
  case "$op" in
    add) todo_add "$@" ;;
    step) run_compiled todo step -- "$@" ;;
    list | show) run_compiled todo "$op" -- "$TODO_TIMEOUT" "$@" ;;
    done | supersede | target | route) exec_compiled todo "$op" -- "$TODO_TIMEOUT" "$@" ;;
    *) usage "bercail todo: $TODO_USAGE" ;;
  esac
}
