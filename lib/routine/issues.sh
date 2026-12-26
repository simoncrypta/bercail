#!/usr/bin/env bash
# shellcheck shell=bash
# The issues routine, run = "issues" (docs/routines.md#the-issues-routine). It
# only reads: its repo's ready issues with its label, from its source; hc's
# desks; the room for another; the handoff records; the review queue; and the
# question ledger. It prints at most one finding, the issue to offer next; Shep
# asks the person before a desk starts on it (shep/SHEP.md). It keeps no state:
# what the person answered is in the ledger, on the cards Shep asks with the
# topic routine:<name>, that issue and that repo.
#
# Under load it offers nothing, with status 75, and a source that fails fails
# the run: src/routineReady.ts says how.
#
# lib/routine/source/<source>.sh defines issues_source_<source> REPO LABEL
# [ARGV...], ARGV being source_command. It prints the repo's ready issues with
# the label, one JSON object a line:
#   {id, title, priority, url, created}
# id is the job's in that repo, a beads id or trail:N, as a card and a dispatch
# take it; priority a number, the lowest first, or null; url a string or null;
# created an ISO time or null. On failure, status 1 and why on stderr.
set -euo pipefail

# shellcheck source=lib/routine/ready/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/ready/common.sh"

name="${1:?usage: issues.sh <routine name>}"

context="$(run_compiled routine issues-context -- "$name")"
entry="$(jq -ce .entry <<<"$context")"
main="$(jq -er .main <<<"$context")"
now="$(jq -e .now <<<"$context")"
desks="$(jq -ce .desks <<<"$context")"
cards="$(jq -ce .cards <<<"$context")"
label="$(jq -r .label <<<"$entry")" source="$(jq -r .source <<<"$entry")"
mapfile -d '' -t argv < <(jq -j '.source_command // [] | .[] | . + "\u0000"' <<<"$entry")
[[ "${argv[0]:-}" != \~/* ]] || argv[0]="$HOME/${argv[0]#\~/}"
# shellcheck source=/dev/null
source "$lib/routine/source/$source.sh"

found="$("issues_source_$source" "$main" "$label" "${argv[@]}")" || exit 1
issues="$(jq -Rsc "$EPOCH"'
  def kind($f; $t; $n): if .[$f] == null or (.[$f] | type) == $t then . else error("line \($n): \($f) must be a \($t)") end;
  [split("\n") | to_entries[] | select(.value | test("\\S")) | (.key + 1) as $n
    | (try (.value | fromjson) catch null)
    | if type != "object" then error("line \($n) is not a JSON object")
      elif (.id | type) != "string" or (.id | test("^([A-Za-z0-9][A-Za-z0-9._-]*|trail:[1-9][0-9]{0,8})$") | not)
      then error("line \($n) has no id that is a beads id or trail:N")
      elif (.title | type) != "string" then error("line \($n) has no title")
      else kind("priority"; "number"; $n) | kind("url"; "string"; $n) | kind("created"; "string"; $n)
        | {id, title, priority, url, created,
           at: (.created | if . == null then null else (try epoch catch error("line \($n): created must be an RFC 3339 time")) end)} end]' \
  <<<"$found" 2>&1)" \
  || _source_failed "the $source source printed bad output: $(sed -n 's/^jq: error ([^)]*): //p' <<<"$issues" | head -n 1)"

ready_handed "$issues"

# The pick: none with a desk on it, a handoff record, a Skip, or a Not now
# under 7 days old; then the highest priority, then the oldest. An earlier
# card that no longer holds it back is named in its detail, so the finding
# reads as changed and is sent again: a Not now past its 7 days, a Start that
# started no desk, a card withdrawn.
jq -c --slurpfile desks <(printf '%s' "$desks") --slurpfile cards <(printf '%s' "$cards") --arg main "$main" \
  --argjson now "$now" --argjson wait "$NOT_NOW" --args '
  def held: .said == "Skip this issue" or (.said == "Not now" and .at + $wait > $now);
  [.[] | .id as $id
    | select(any($desks[0][]; .issue == $id and (.repo == $main or .repo == "")) | not)
    | select($ARGS.positional | index($id) | not)
    | . + {cards: [$cards[0][] | select(.issue == $id)]}
    | select(any(.cards[]; held) | not)]
  | sort_by([.priority // infinite, .at // infinite, .id]) | first // empty
  | (.cards | max_by(.at)) as $last
  | {key: "issue:\(.id)", title: "\(.id): \(.title | gsub("\\s+"; " "))",
     detail: ([([(.priority // empty | "P\(.)"), (.created // empty | "created \(.[:10])"), .url // empty] | join(", ")),
               ($last // empty | "asked before as \(.token): \(.said) on \(.at | todate | .[:10])")]
              | map(select(. != "")) | join("; ")),
     repo: $main, issue: .id}' "${handed[@]}" <<<"$issues"
