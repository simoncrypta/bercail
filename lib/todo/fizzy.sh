#!/usr/bin/env bash
# shellcheck shell=bash
# bercail todo's Fizzy backend, through the fizzy CLI (4.1) and its --json
# envelope ({ok, data}, or {ok: false, error}). A target is one board: its
# account and board, from its URL,
#
#   https://app.fizzy.do/<account>/boards/<board>
#
# A todo is a card, its id the card's number. Done is closed. Fizzy has no due
# date, so a due date is the description's first line, "Due YYYY-MM-DD".
# Every call names the account as --profile: fizzy setup names a profile after
# its account, and a flag outranks a .fizzy.yaml in the folder bercail runs in.
#
# Sourced by lib/todo.sh, which defines the interface.

_todo_fizzy_bin() { printf '%s' "${FIZZY_BIN:-fizzy}"; }

# The target's account and board, or a message naming them when one is not
# the shape Fizzy gives them.
_todo_fizzy_conf() {
  TODO_FIZZY_ACCOUNT="$(jq -r '.account // "" | tostring' <<<"$TODO_TARGET_JSON")"
  TODO_FIZZY_BOARD="$(jq -r '.board // "" | tostring' <<<"$TODO_TARGET_JSON")"
  if [[ ! "$TODO_FIZZY_ACCOUNT" =~ ^[A-Za-z0-9][A-Za-z0-9._~-]*$ || ! "$TODO_FIZZY_BOARD" =~ ^[A-Za-z0-9]+$ ]]; then
    _todo_err "set account and board for todo target $TODO_TARGET ($TODO_TARGET_FROM): the two ids in its board's URL, https://app.fizzy.do/<account>/boards/<board>"
    return 1
  fi
}

# fizzy ARGS on the target's account; prints the envelope's data. Its error,
# when it fails, goes to stderr in one line.
_todo_fizzy() {
  local out errs why rc=0
  errs="$(mktemp)"
  out="$("$(_todo_fizzy_bin)" "$@" --profile "$TODO_FIZZY_ACCOUNT" --json 2>"$errs")" || rc=$?
  if ((rc == 0)) && jq -e 'type == "object" and .ok != false and has("data")' <<<"$out" >/dev/null 2>&1; then
    rm -f "$errs"
    jq -c .data <<<"$out"
    return 0
  fi
  why="$(jq -r '[.error.message? // .error?, .hint?] | map(strings | select(. != "")) | join(". ")' <<<"$out" 2>/dev/null)" || why=""
  [[ -n "$why" ]] || why="$(cat "$errs")"
  rm -f "$errs"
  _todo_err "fizzy $1 $2 failed: $(printf '%s' "${why:-exit $rc}" | head -c 300 | tr '\n' ' ')"
  return 1
}

# A Fizzy card as bercail's {id, title, notes, due, done, url}, the due date
# taken off the description's first line when that line is the date alone.
TODO_FIZZY_ITEM='def item: (.description // "") as $text
  | ($text | capture("^Due (?<due>[0-9]{4}-[0-9]{2}-[0-9]{2})(\\n\\s*|$)(?<rest>[\\s\\S]*)$") // {due: null, rest: $text}) as $d
  | {id: (.number | tostring), title: (.title // ""), notes: ($d.rest | sub("\\s+$"; "")), due: $d.due,
     done: (.closed == true), url: .url};'

TODO_FIZZY_URL='^https?://app\.fizzy\.do/([A-Za-z0-9][A-Za-z0-9._~-]*)/boards/([A-Za-z0-9]+)([/?#].*)?$'

todo_fizzy_owns() {
  [[ "$1" =~ ^https?://app\.fizzy\.do/ ]]
}

# URL [CREATE]: the board the URL names, read to prove the login sees it, as
# the target's fields.
todo_fizzy_target() {
  local url="$1" data
  [[ -z "${2:-}" ]] || { _todo_err "--create is Basecamp's: make the board in Fizzy, then pass its URL"; return 1; }
  if [[ ! "$url" =~ $TODO_FIZZY_URL ]]; then
    _todo_err "$url is not a Fizzy board: open the board and copy its URL, https://app.fizzy.do/<account>/boards/<board>"
    return 1
  fi
  TODO_FIZZY_ACCOUNT="${BASH_REMATCH[1]}" TODO_FIZZY_BOARD="${BASH_REMATCH[2]}"
  data="$(_todo_fizzy board show "$TODO_FIZZY_BOARD" </dev/null)" || return 1
  jq -c --arg a "$TODO_FIZZY_ACCOUNT" --arg b "$TODO_FIZZY_BOARD" --arg url "$url" '
    {account: $a, board: $b, url: (.url // $url), label: "board \"\(.name // $b)\""}' <<<"$data"
}

# Whether the target's board answers: installed, a token for its account
# (local), then a read of the board itself.
todo_fizzy_check() {
  local out data errs
  if ! command -v "$(_todo_fizzy_bin)" >/dev/null 2>&1; then
    printf 'missing\tthe fizzy CLI is not installed (https://github.com/basecamp/fizzy-cli)\n'
    return 0
  fi
  if ! _todo_fizzy_conf 2>/dev/null; then
    printf 'incomplete\taccount and board are not the ids in a board URL (%s; docs/config.md#todos)\n' "$TODO_TARGET_FROM"
    return 0
  fi
  out="$("$(_todo_fizzy_bin)" auth status --profile "$TODO_FIZZY_ACCOUNT" --json 2>/dev/null </dev/null)" || out=""
  if ! jq -e '.data.authenticated == true' <<<"$out" >/dev/null 2>&1; then
    printf -- '--\tnot logged in to account %s (you run: fizzy setup)\n' "$TODO_FIZZY_ACCOUNT"
    return 0
  fi
  errs="$(mktemp)"
  if data="$(_todo_fizzy board show "$TODO_FIZZY_BOARD" </dev/null 2>"$errs")"; then
    jq -r --arg b "$TODO_FIZZY_BOARD" '"ok\tlogged in; board \"\(.name // $b)\""' <<<"$data"
  else
    printf 'unreachable\tlogged in, but board %s does not answer: %s\n' "$TODO_FIZZY_BOARD" "$(sed 's/^bercail todo: //' "$errs" | tr '\n' ' ' | sed 's/ *$//')"
  fi
  rm -f "$errs"
}

todo_fizzy_add() {
  local title="$1" notes="$2" due="$3" data
  local -a args
  _todo_fizzy_conf || return 1
  [[ -z "$due" ]] || notes="Due $due${notes:+$'\n\n'$notes}"
  # --flag=value: a value that starts with - stays a value.
  args=(card create --board "$TODO_FIZZY_BOARD" "--title=$title")
  [[ -z "$notes" ]] || args+=("--description=$notes")
  data="$(_todo_fizzy "${args[@]}" </dev/null)" || return 1
  jq -c "$TODO_FIZZY_ITEM"'item' <<<"$data"
}

# The board's cards that are not closed: the open ones, and the ones Fizzy put
# in Not Now when nobody touched them for a while. Those are not done.
todo_fizzy_list() {
  local open later
  _todo_fizzy_conf || return 1
  open="$(_todo_fizzy card list --board "$TODO_FIZZY_BOARD" --all </dev/null)" || return 1
  later="$(_todo_fizzy card list --board "$TODO_FIZZY_BOARD" --indexed-by not_now --all </dev/null)" || return 1
  # Not a list: an empty one would make the board call every todo done.
  jq -se 'all(type == "array")' <<<"$open$later" >/dev/null 2>&1 \
    || { _todo_err "fizzy card list did not return a list"; return 1; }
  jq -sc "$TODO_FIZZY_ITEM"'add | unique_by(.number) | [.[] | select(.closed != true) | item]' <<<"$open$later"
}

# ID: a card number, or its Fizzy URL in the target's account. A number names
# a card in the whole account, so one on another board is refused: done there
# would close it.
todo_fizzy_show() {
  local id="${1%/}" data
  _todo_fizzy_conf || return 1
  if [[ "$id" =~ ^https?://app\.fizzy\.do/([^/]+)/cards/([0-9]+)([?#].*)?$ ]]; then
    [[ "${BASH_REMATCH[1]}" == "$TODO_FIZZY_ACCOUNT" ]] \
      || { _todo_err "$1 is a card in account ${BASH_REMATCH[1]}, not in $TODO_TARGET's ($TODO_FIZZY_ACCOUNT); pass --target with the target of its board"; return 1; }
    id="${BASH_REMATCH[2]}"
  fi
  [[ "$id" =~ ^[0-9]+$ ]] || { _todo_err "$1 is not a Fizzy card: pass its number or its URL"; return 1; }
  data="$(_todo_fizzy card show "$id" </dev/null)" || return 1
  if ! jq -e --arg b "$TODO_FIZZY_BOARD" '.board.id == $b' <<<"$data" >/dev/null; then
    _todo_err "card $id is on board \"$(jq -r '.board.name // "?"' <<<"$data")\", not $TODO_TARGET's; pass --target with the target of its board"
    return 1
  fi
  jq -c "$TODO_FIZZY_ITEM"'item' <<<"$data"
}

todo_fizzy_complete() {
  _todo_fizzy_conf || return 1
  _todo_fizzy card close "$1" </dev/null >/dev/null
}

# ID NOTE: NOTE as a comment on the card, then the card closed, off the board.
# Fizzy has no trash to restore from; the comment says it was not done.
todo_fizzy_supersede() {
  _todo_fizzy_conf || return 1
  _todo_fizzy comment create --card "$1" "--body=$2" </dev/null >/dev/null || return 1
  _todo_fizzy card close "$1" </dev/null >/dev/null
}
