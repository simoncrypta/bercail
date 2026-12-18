#!/usr/bin/env bash
# The basecamp CLI's --json envelope, backed by this case's lists and todos.
set -e
printf 'basecamp %s\n' "$*" >>"$LOG"
db="$BC_DATA/todos.json" lists="$BC_DATA/lists.json"
fail() {
  jq -nc --arg m "$1" '{ok: false, error: {message: $m}}'
  exit 1
}
[[ ! -f "$BC_DATA/fail" ]] || fail "$(<"$BC_DATA/fail")"
list='' project='' description='' due='' prev=''
for arg; do
  case "$prev" in
    --list) list="$arg" ;;
    --in) project="$arg" ;;
  esac
  case "$arg" in
    --description=*) description="${arg#*=}" ;;
    --due=*) due="${arg#*=}" ;;
  esac
  prev="$arg"
done
[[ "$1 $2" != "todolists show" ]] || list="$3"
[[ -z "$list" || ! -f "$BC_DATA/fail-$list" ]] || fail "$(<"$BC_DATA/fail-$list")"
case "$1 $2" in
  "auth status") cat "$BC_DATA/auth.json" ;;
  "todos create")
    title="$(cat)"
    printf 'stdin %s\n' "$title" >>"$LOG"
    id=$((900 + $(jq length "$db")))
    jq --arg t "$title" --arg d "$description" --arg due "$due" --argjson id "$id" --arg l "$list" \
      '. + [{id: $id, content: $t, title: $t, description: (if $d == "" then "" else "<div>\($d | gsub("\n"; "<br>"))</div>" end),
             due_on: (if $due == "" then null else $due end), completed: false, list: $l,
             app_url: "https://3.basecamp.com/1/buckets/2/todos/\($id)"}]' "$db" >"$db.tmp"
    mv "$db.tmp" "$db"
    jq -c --argjson id "$id" '{ok: true, data: (.[] | select(.id == $id))}' "$db" ;;
  "todos list")
    [[ ! -f "$BC_DATA/list-object" ]] || { printf '{"ok":true,"data":{"todos":[]}}\n'; exit 0; }
    jq -c --arg l "$list" '{ok: true, data: map(select((.completed | not) and .status != "trashed" and .list == $l))}' "$db" ;;
  "todos show")
    jq -ce --argjson id "${3##*/}" '{ok: true, data: (.[] | select(.id == $id))}' "$db" || fail 'Todo not found' ;;
  "todos complete" | "todos trash" | "comments create")
    [[ "$2" != trash || ! -f "$BC_DATA/fail-trash" ]] || fail Forbidden
    jq --argjson id "$3" --arg op "$2" --arg c "$4" '
      map(if .id != $id then .
          elif $op == "complete" then .completed = true
          elif $op == "trash" then .status = "trashed"
          else .comments += [$c] end)' "$db" >"$db.tmp"
    mv "$db.tmp" "$db"
    if [[ "$1" == comments ]]; then
      printf '{"ok":true,"data":{"id":5}}\n'
    else
      printf '{"ok":true,"data":{}}\n'
    fi ;;
  "todolists show")
    jq -ce --argjson id "$3" --argjson p "$project" '{ok: true, data: (.[] | select(.id == $id and .bucket.id == $p))}' "$lists" \
      || fail 'Todolist not found' ;;
  "todolists list")
    jq -c --argjson p "$project" '{ok: true, data: map(select(.bucket.id == $p))}' "$lists" ;;
  "todolists create")
    id=$((700 + $(jq length "$lists")))
    jq --arg t "$3" --argjson p "$project" --argjson id "$id" \
      '. + [{id: $id, title: $t, bucket: {id: $p, name: "Show the vision"},
             app_url: "https://3.basecamp.com/1234567/buckets/\($p)/todolists/\($id)"}]' "$lists" >"$lists.tmp"
    mv "$lists.tmp" "$lists"
    jq -c --argjson id "$id" '{ok: true, data: (.[] | select(.id == $id))}' "$lists" ;;
  *) exit 2 ;;
esac
