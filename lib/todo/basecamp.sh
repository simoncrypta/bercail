#!/usr/bin/env bash
# shellcheck shell=bash
# bercail todo's Basecamp backend, through the basecamp CLI (0.30.0) and its
# --json envelope ({ok, data}). A target is one to-do list: its account,
# project and todolist, the numbers in its URL,
#
#   https://3.basecamp.com/<account>/buckets/<project>/todolists/<todolist>
#
# from bercail todo target add, or from [todo.basecamp] in config.toml.
#
# Sourced by lib/todo.sh, which defines the interface.

_todo_basecamp_bin() { printf '%s' "${BASECAMP_BIN:-basecamp}"; }

# The target's account, project and todolist, or a message naming them when
# one is not a number.
_todo_basecamp_conf() {
  local key value
  for key in account project todolist; do
    value="$(jq -r --arg k "$key" '.[$k] // "" | tostring' <<<"$TODO_TARGET_JSON")"
    if [[ ! "$value" =~ ^[0-9]+$ ]]; then
      _todo_err "set account, project and todolist for todo target $TODO_TARGET ($TODO_TARGET_FROM): the numbers in its to-do list's URL, https://3.basecamp.com/<account>/buckets/<project>/todolists/<todolist>"
      return 1
    fi
    printf -v "TODO_BASECAMP_${key^^}" '%s' "$value"
  done
}

# basecamp ARGS on the configured account; prints the envelope's data. Its
# error, when it fails, goes to stderr in one line.
_todo_basecamp() {
  local out errs why rc=0
  errs="$(mktemp)"
  out="$("$(_todo_basecamp_bin)" "$@" --account "$TODO_BASECAMP_ACCOUNT" --json 2>"$errs")" || rc=$?
  if ((rc == 0)) && jq -e 'type == "object" and .ok != false and has("data")' <<<"$out" >/dev/null 2>&1; then
    rm -f "$errs"
    jq -c .data <<<"$out"
    return 0
  fi
  why="$(jq -r '.error.message? // .error? // .message? // .summary? // empty | strings' <<<"$out" 2>/dev/null)" || why=""
  [[ -n "$why" ]] || why="$(cat "$errs")"
  rm -f "$errs"
  _todo_err "basecamp $1 $2 failed: $(printf '%s' "${why:-exit $rc}" | head -c 300 | tr '\n' ' ')"
  return 1
}

# A Basecamp todo as bercail's {id, title, notes, due, done, url}. Notes come
# back as HTML: tags dropped, the common entities decoded.
TODO_BASECAMP_ITEM='def item: {id: (.id | tostring), title: (.title // .content // ""),
  notes: ((.description // "") | gsub("<br\\s*/?>|</(p|div|li)>"; "\n") | gsub("<[^>]*>"; "")
    | gsub("&lt;"; "<") | gsub("&gt;"; ">") | gsub("&quot;"; "\"") | gsub("&#39;"; "'"'"'") | gsub("&nbsp;"; " ")
    | gsub("&amp;"; "&") | sub("\n+$"; "")),
  due: .due_on, done: (.completed == true), url: .app_url};'

# The to-do lists Basecamp serves, on both of its hosts.
TODO_BASECAMP_URL='^https?://(3|app)\.basecamp\.com/([0-9]+)/'

todo_basecamp_owns() {
  [[ "$1" =~ $TODO_BASECAMP_URL ]]
}

# URL: read the list to prove the login sees it, then print the target's fields.
todo_basecamp_target() {
  local url="$1" project list data
  local pattern="${TODO_BASECAMP_URL}buckets/([0-9]+)/todolists/([0-9]+)([/?#].*)?$"
  if [[ ! "$url" =~ $pattern ]]; then
    _todo_err "$url is not a Basecamp to-do list: open the list and copy its URL, https://3.basecamp.com/<account>/buckets/<project>/todolists/<todolist>"
    return 1
  fi
  TODO_BASECAMP_ACCOUNT="${BASH_REMATCH[2]}"
  project="${BASH_REMATCH[3]}" list="${BASH_REMATCH[4]}"
  data="$(_todo_basecamp todolists show "$list" --in "$project" </dev/null)" || return 1
  jq -c --arg a "$TODO_BASECAMP_ACCOUNT" --arg p "$project" --arg l "$list" --arg url "$url" '
    {account: $a, project: $p, todolist: $l, url: (.app_url // $url),
     label: "to-do list \"\(.title // .name // $l)\" in \(.bucket.name // "project \($p)")"}' <<<"$data"
}

todo_basecamp_add() {
  local title="$1" notes="$2" due="$3" data
  local -a args
  _todo_basecamp_conf || return 1
  # basecamp reads a description of - from stdin, where the title is.
  [[ "$notes" != - ]] || { _todo_err "--notes cannot be just -"; return 1; }
  args=(todos create - --in "$TODO_BASECAMP_PROJECT" --list "$TODO_BASECAMP_TODOLIST")
  # --flag=value: a value that starts with - stays a value.
  [[ -z "$notes" ]] || args+=("--description=$notes")
  [[ -z "$due" ]] || args+=("--due=$due")
  # The title on stdin, as basecamp's - asks: never read as a flag.
  data="$(printf '%s' "$title" | _todo_basecamp "${args[@]}")" || return 1
  jq -c "$TODO_BASECAMP_ITEM"'item' <<<"$data"
}

todo_basecamp_complete() {
  _todo_basecamp_conf || return 1
  _todo_basecamp todos complete "$1" </dev/null >/dev/null
}

# ID NOTE: NOTE as a comment on the todo, then the todo to the trash, where the
# person can restore it. Completing it would say the person did it. Comment
# first: Basecamp's API answers 422 to a comment on a trashed recording.
todo_basecamp_supersede() {
  _todo_basecamp_conf || return 1
  _todo_basecamp comments create "$1" "$2" </dev/null >/dev/null || return 1
  _todo_basecamp todos trash "$1" </dev/null >/dev/null
}
