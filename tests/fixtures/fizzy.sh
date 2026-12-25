#!/usr/bin/env bash
# The fizzy CLI's --json envelope, backed by this case's boards and cards.
set -e
printf 'fizzy %s\n' "$*" >>"$LOG"
cards="$FZ_DATA/cards.json" boards="$FZ_DATA/boards.json"
fail() {
  jq -nc --arg m "$1" '{ok: false, error: $m, code: "not_found"}'
  exit 1
}
[[ ! -f "$FZ_DATA/fail" ]] || fail "$(<"$FZ_DATA/fail")"
board='' title='' description='' body='' indexed='' card='' profile='' prev=''
for arg; do
  case "$prev" in
    --board) board="$arg" ;;
    --indexed-by) indexed="$arg" ;;
    --card) card="$arg" ;;
    --profile) profile="$arg" ;;
  esac
  case "$arg" in
    --title=*) title="${arg#*=}" ;;
    --description=*) description="${arg#*=}" ;;
    --body=*) body="${arg#*=}" ;;
  esac
  prev="$arg"
done
[[ "$1 $2" != "board show" ]] || board="$3"
[[ -z "$board" || ! -f "$FZ_DATA/fail-$board" ]] || fail "$(<"$FZ_DATA/fail-$board")"
[[ "$profile" == 6102600 || "$1 $2" == "auth status" ]] || fail "profile \"$profile\" not found"
case "$1 $2" in
  "auth status") cat "$FZ_DATA/auth.json" ;;
  "board show")
    jq -ce --arg id "$3" '{ok: true, data: (.[] | select(.id == $id))}' "$boards" || fail 'Board not found' ;;
  "card create")
    n=$((40 + $(jq length "$cards")))
    jq --arg t "$title" --arg d "$description" --arg b "$board" --argjson n "$n" --slurpfile bs "$boards" \
      '. + [{id: "c\($n)", number: $n, title: $t, description: $d, closed: false, lane: "maybe",
             board: ($bs[0][] | select(.id == $b) | {id, name}), url: "https://app.fizzy.do/6102600/cards/\($n)"}]' "$cards" >"$cards.tmp"
    mv "$cards.tmp" "$cards"
    jq -c --argjson n "$n" '{ok: true, data: (.[] | select(.number == $n))}' "$cards" ;;
  "card list")
    # Open by default, as the API's index is; --indexed-by not_now the postponed ones. Never closed.
    jq -c --arg b "$board" --arg i "${indexed:-open}" '{ok: true, data: map(select(.board.id == $b
      and (.closed | not) and (if $i == "not_now" then .lane == "not_now" else .lane != "not_now" end)))}' "$cards" ;;
  "card show")
    jq -ce --argjson n "$3" '{ok: true, data: (.[] | select(.number == $n))}' "$cards" || fail 'Card not found' ;;
  "card close")
    [[ ! -f "$FZ_DATA/fail-close" ]] || fail Forbidden
    # Closing takes a card out of Not Now.
    jq --argjson n "$3" 'map(if .number == $n then .closed = true | .lane = "closed" else . end)' "$cards" >"$cards.tmp"
    mv "$cards.tmp" "$cards"
    printf '{"ok":true,"data":{}}\n' ;;
  "comment create")
    [[ ! -f "$FZ_DATA/fail-comment" ]] || fail Forbidden
    jq --argjson n "$card" --arg c "$body" 'map(if .number == $n then .comments += [$c] else . end)' "$cards" >"$cards.tmp"
    mv "$cards.tmp" "$cards"
    printf '{"ok":true,"data":{"id":"m1"}}\n' ;;
  *) exit 2 ;;
esac
