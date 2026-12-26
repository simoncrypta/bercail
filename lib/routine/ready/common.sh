#!/usr/bin/env bash
# shellcheck shell=bash
# The sources and handoff check for lib/routine/issues.sh.

lib="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=lib/common.sh
source "$lib/common.sh"
for n in "${BERCAIL_LIBS[@]}"; do
  # shellcheck source=/dev/null
  source "$lib/$n.sh"
done
[[ ! -x "$lib/../bin/bercail" ]] || export BERCAIL_SELF="$lib/../bin/bercail"

# shellcheck disable=SC2034 # read by issues.sh
NOT_NOW=$((7 * 86400))
# shellcheck disable=SC2034 # read by _shep_bd
SHEP_BD_WAIT=10

# A time as RFC 3339 writes it, in epoch seconds: bd's, the ledger's, a source's.
# An offset or a fraction would misplace it in an order by its text.
# shellcheck disable=SC2034 # read by the routines that source this
EPOCH='def epoch: (capture("^(?<d>[0-9]{4}-[0-9]{2}-[0-9]{2})[Tt ](?<t>[0-9]{2}:[0-9]{2}:[0-9]{2})(?<f>\\.[0-9]+)?(?<z>[Zz]|[+-][0-9]{2}:[0-9]{2})$")
      // error("not an RFC 3339 time"))
  | ("\(.d)T\(.t)Z" | fromdateiso8601) + (.f // "0" | tonumber)
    - (if .z | test("^[Zz]$") then 0 else (.z[:1] + "1" | tonumber) * ((.z[1:3] | tonumber) * 3600 + (.z[4:] | tonumber) * 60) end);'

_source_failed() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

# The ids of ISSUES (a JSON array of {id}) with a handoff record in this repo,
# as handed: a line of handoffs.jsonl on one of the repo's checkouts, or, once
# its checkout is gone, one that names this repo or none (as dispatch reads
# them, src/dispatch/history.ts).
ready_handed() {
  local records rows issue path from of
  handed=()
  records="$(notify_handoffs_file)"
  [[ -e "$records" ]] || return 0
  rows="$(jq -nRr --slurpfile issues <(printf '%s' "$1") 'inputs | select(length > 0) | fromjson | select(type == "object" and (.path | type) == "string")
    | select(.issue as $i | any($issues[0][]; .id == $i)) | [.issue, .path, .repo // ""] | join("\u001f")' "$records")" \
    || _source_failed "could not read $records"
  while IFS=$'\x1f' read -r issue path from; do
    [[ -n "$issue" ]] || continue
    of="$(_shep_main_of "$path" "$from")" || of="$from"
    [[ -n "$of" && "$of" != "$main" ]] || handed+=("$issue")
  done <<<"$rows"
}
