#!/usr/bin/env bash
# shellcheck shell=bash
# What the issues and night routines both read before they pick ready work:
# their repo, the desks working, a test run waiting for a slot, the repo's
# review queue, and the issues a handoff record holds. Sourced by
# lib/routine/issues.sh and lib/routine/night.sh, after set -euo pipefail.
#
# Under load a routine offers nothing: one line on stderr, nothing on stdout,
# and status 75, which the runner logs as skipped (load). Only load is 75. A
# source that fails fails the run, whatever its status: a run that left its
# finding out would drop its hash, and the next one would send it again as new.

lib="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=lib/common.sh
source "$lib/common.sh"
for n in "${BERCAIL_LIBS[@]}"; do
  # shellcheck source=/dev/null
  source "$lib/$n.sh"
done
# shellcheck source=lib/routine.sh
source "$lib/routine.sh"
# shellcheck source=lib/slots.sh
source "$lib/slots.sh"
# The ledger and the queue run this checkout's bercail, not another on PATH.
[[ ! -x "$lib/../bin/bercail" ]] || export BERCAIL_SELF="$lib/../bin/bercail"

LOAD=75
# With this many desks working, the person has enough to review.
WORKING=2
# shellcheck disable=SC2034 # read by the routines that source this
NOT_NOW=$((7 * 86400))
# Nobody waits on a routine: bd and the queue get well past what a call takes
# under load (bercail-xtdl).
# shellcheck disable=SC2034 # read by _shep_bd and shep_queue
SHEP_BD_WAIT=10 SHEP_QUEUE_WAIT="${BERCAIL_SHEP_QUEUE_WAIT:-30}"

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

# Under load: why, in one line, and nothing offered.
_load() {
  printf '%s\n' "$*" >&2
  exit "$LOAD"
}

# The entry's repo, as main (its main checkout) and common (its shared git
# dir, which names it on a card).
ready_repo() {
  local name="$1" repo="$2"
  [[ "$repo" != \~/* ]] || repo="$HOME/${repo#\~/}"
  main="$(_shep_main_of "$repo")" || _source_failed "$repo is not a git checkout; fix repo in [routine.$name] of $BERCAIL_USER_CONFIG"
  # shellcheck disable=SC2034 # read by the routines that source this
  common="$(cd "$(git -C "$main" rev-parse --path-format=absolute --git-common-dir)" && pwd -P)" \
    || _source_failed "git could not name the git dir of $main"
}

# The live desks, as _shep_desks_json gives them, and how many are working;
# load once WORKING of them work. FLOOR, a repo's main checkout: no load
# while none of them works there, so one desk of that repo always can.
ready_desks() {
  local floor="${1-}" busy
  desks="$(_shep_desks_json)" || _source_failed "hc did not list the desks"
  busy="$(jq -c '[.[] | select(.state == "working" and (.bg | not))]' <<<"$desks")"
  working="$(jq length <<<"$busy")"
  ((working < WORKING)) || { [[ -n "$floor" ]] && jq -e --arg r "$floor" 'all(.repo != $r)' <<<"$busy" >/dev/null; } \
    || _load "$working desks are working ($(jq -r 'map(.address) | join(", ")' <<<"$busy"))"
}

# Load while a heavy job waits for a slot (lib/slots.sh): its file, while its pid lives.
ready_slots() {
  local file
  for file in "$(slot_dir)"/wait.*; do
    [[ -f "$file" ]] && kill -0 "${file##*.}" 2>/dev/null || continue
    _load "a heavy job waits for a slot"
  done
}

# Night can treat an overage as advisory. An unreadable queue still fails the run.
ready_queue() {
  local queue over
  queue="$(shep_queue --repo "$main" --json 2>/dev/null)" && jq -e '.repo | type == "object"' <<<"$queue" >/dev/null 2>&1 \
    || _source_failed "the review queue of $main could not be read (bercail shep queue --repo $main --json)"
  over="$(jq -r '.repo | select(.over) | "\(.lines) lines wait on review in \(.path), over its budget of \(.budget)"' <<<"$queue")"
  [[ -z "$over" || "${1:-blocking}" == advisory ]] || _load "$over"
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
