#!/usr/bin/env bash
# shellcheck shell=bash
# The night routine, run = "night" (docs/routines.md#the-night-routine). In
# its hours, 22:00 to 08:00 local time unless hours says otherwise, it wakes
# Shep when its repo has ready work and room for a desk, so Shep starts desks
# under the person's standing rule (shep/SHEP.md). Outside them it reads
# nothing and prints nothing. It only reads: hc's desks, the heavy-work queue, the
# memory free, the review queue, bd ready, the handoff records and the
# question ledger. It starts no desk and keeps no state.
#
# It prints at most one finding, keyed by the day its hours began, titled
# with the hour, so each hour with work and room sends Shep one event, and a
# second run in the same hour none unless the list or the room changed. Under
# load it offers nothing, with status 75, and a source that fails fails the
# run: lib/routine/ready/common.sh says how.
set -euo pipefail

# shellcheck source=lib/routine/ready/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/ready/common.sh"

# Under this much memory free, as dispatch's Low memory warning reads it.
LOW_MEMORY=$((4 * 1024 * 1024)) # KiB
# The candidates the detail names; the title counts them all.
SHOWN=10

name="${1:?usage: night.sh <routine name>}"

entry="$(routine_entry "$name" --valid)" || exit 1
# Its hours, local: from FROM until UNTIL, the next day when UNTIL comes first.
hours="$(jq -r .hours <<<"$entry")"
if [[ "$hours" == all ]]; then from=0 until=24; else from=$((10#${hours%-*})) until=$((10#${hours#*-})); fi
now="$(_routine_now)"
printf -v hour '%(%H)T' "$now"
((from < until ? 10#$hour >= from && 10#$hour < until : 10#$hour >= from || 10#$hour < until)) || exit 0
# Named by the day its hours began: before FROM, that is yesterday, and
# noon yesterday is that whatever a change of clock did overnight.
day=$now
((10#$hour >= from)) || day=$((now - (10#$hour + 12) * 3600))
printf -v night '%(%Y-%m-%d)T' "$day"
ready_repo "$name" "$(jq -r .repo <<<"$entry")"

# The floor: with none of the repo's own desks working, room for one.
ready_desks "$main"
room=$((working < WORKING ? WORKING - working : 1))
ready_slots
# Linux's MemAvailable; with no /proc/meminfo (macOS), no memory check.
# BERCAIL_MEMINFO stands in for it in tests.
meminfo="${BERCAIL_MEMINFO:-/proc/meminfo}"
if [[ -r "$meminfo" ]]; then
  free="$(awk '$1 == "MemAvailable:" { print $2 }' "$meminfo")"
  [[ "$free" =~ ^[0-9]+$ ]] || _source_failed "no MemAvailable in $meminfo"
  ((free >= LOW_MEMORY)) \
    || _load "$(awk -v f="$free" 'BEGIN { printf "%.1f GiB of memory free, under 4 GiB", f / 1048576 }')"
fi
ready_queue "$(jq -r .review_budget_mode <<<"$entry")"

# The person's word on each issue of this repo, as {issue, held}: a card
# still pending holds it; so does a Skip, or a Not now under 7 days, on a
# routine's card.
cards="$(shep_question json 2>/dev/null | jq -ce --arg repo "$common" --argjson now "$now" --argjson wait "$NOT_NOW" "$EPOCH"'
  [.questions[] | select(.target.repo == $repo and .target.issue != null)
    | select(.status == "pending"
        or (.kind == "planning" and (.target.topic // "" | startswith("routine:")) and .status == "answered"
            and (.answer.choice == "Skip this issue" or (.answer.choice == "Not now" and (.answer.at | epoch) + $wait > $now))))
    | .target.issue] | unique' 2>/dev/null)" \
  || _source_failed "the question ledger could not be read (bercail shep questions --json --all)"

raw="$(cd "$main" && _shep_bd ready --json --limit 0 --brief 2>/dev/null </dev/null)" \
  || _source_failed "bd could not list the ready issues of $main (bd ready --json)"
# Open and never dispatched, and no epic or plan: those are the person's to split.
issues="$(jq -c "$EPOCH"'if type == "array" then . else error("not an array") end
  | map(select(.status == "open" and .metadata.bercail_task == null and .issue_type != "epic"
               and (.title | test("^\\s*plan\\b"; "i") | not))
        | {id, title, priority, at: (.created_at | try epoch catch null)})' <<<"$raw" 2>/dev/null)" \
  || _source_failed "bd listed the ready issues of $main as something other than a JSON array of issues"
ready_handed "$issues"

# None with a desk on it, a handoff record, or the person's word holding it;
# the highest priority first, then the oldest.
jq -c --slurpfile desks <(printf '%s' "$desks") --argjson cards "$cards" --arg main "$main" \
  --arg night "$night" --arg hour "$hour" --argjson room "$room" --argjson shown "$SHOWN" --args '
  [.[] | .id as $id
    | select(any($desks[0][]; .issue == $id and (.repo == $main or .repo == "")) | not)
    | select($ARGS.positional + $cards | index($id) | not)]
  | sort_by([.priority // infinite, .at // infinite, .id])
  | select(length > 0)
  | {key: "night:\($night)",
     title: "\(length) ready issue\(if length == 1 then "" else "s" end) at \($hour):00, room for \($room) desk\(if $room == 1 then "" else "s" end)",
     detail: ((.[:$shown] | map("\(.id) (\(.priority // "no priority" | if type == "number" then "P\(.)" else . end)): \(.title | gsub("\\s+"; " "))"))
              + (if length > $shown then ["and \(length - $shown) more"] else [] end) | join("; ")),
     repo: $main}' "${handed[@]}" <<<"$issues"
