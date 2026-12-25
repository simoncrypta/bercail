#!/usr/bin/env bash
# shellcheck shell=bash
# The rules routine, run = "rules" (docs/routines.md#the-rules-routine). It
# only reads: Shep's standing rules, hc's terminals, and the question ledger.
# It prints a finding a line for each rule that no longer applies, with why;
# Shep asks before it forgets any (shep/SHEP.md). It keeps no state.
#
# A source that fails fails the run: a run that left its findings out would
# drop their hashes, and the next one would send them again as new.
set -euo pipefail

lib="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=lib/common.sh
source "$lib/common.sh"
for n in "${BERCAIL_LIBS[@]}"; do
  # shellcheck source=/dev/null
  source "$lib/$n.sh"
done
# shellcheck source=lib/routine.sh
source "$lib/routine.sh"

_source_failed() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

now="$(_routine_now)"
printf -v today '%(%Y-%m-%d)T' "$now"
printf -v hour '%(%H)T' "$now"

# The desks hc has, and each card whose approval was claimed: by a push, by a
# guard card's worker, or by a land chain.
desks="$(_shep_hc ls --json | jq -ce '[.terminals[].address]' 2>/dev/null)" \
  || _source_failed "hc did not list its terminals (hc ls --json)"
claims="$(shep_question json 2>/dev/null \
  | jq -ce '[.questions[] | {id, revision, at: (.pushed.at // .guardClaim.at // .landing.claim.at)} | select(.at != null)]' 2>/dev/null)" \
  || _source_failed "the question ledger could not be read (bercail shep questions --json --all)"

# The rule lines, as _shep_rules lists them, but a file that is there and
# cannot be read fails the run: read as no rules, it would drop every finding.
prefs="$(shep_prefs_file)"
rule_lines=""
if [[ -e "$prefs" ]]; then
  rule_lines="$(grep '^- ' "$prefs" 2>/dev/null)" || (($? == 1)) || _source_failed "could not read $prefs"
fi

# Each rule as "KEY<TAB>DATE [SCOPE] RULE", in the order bercail shep list
# numbers them. The key is a hash of the rule's text, never its number: a
# number shifts when an earlier rule is forgotten.
rules=""
while IFS= read -r line; do
  [[ -n "$line" ]] || continue
  line="${line#- }"
  hash="$(printf '%s' "$line" | sha256sum)" || _source_failed "could not hash a rule (sha256sum)"
  rules+="${hash:0:12}"$'\t'"$line"$'\n'
done <<<"$rule_lines"

jq -Rnc --arg now "${today}T$hour" --slurpfile desks <(printf '%s' "$desks") --slurpfile claims <(printf '%s' "$claims") '
  def D: "[0-9]{4}-[0-9]{2}-[0-9]{2}";
  def dates($re; $flags): [match($re; $flags) | .captures[0].string];
  def listed: if length < 2 then join("") else (.[:-1] | join(", ")) + " and " + .[-1] end;
  def distinct: reduce .[] as $x ([]; if any(.[]; . == $x) then . else . + [$x] end);
  def stop: ["the", "and", "for", "that", "this", "with", "from", "when", "then", "than", "are", "was", "has",
    "have", "his", "her", "its", "not", "but", "can", "may", "any", "all", "each", "into", "also", "too", "you",
    "your", "they", "them", "what", "which", "who", "will", "would", "should", "shep", "simon"];
  def words: ascii_downcase | [scan("[a-z0-9]+") | select(length >= 3 and (test("^[0-9]+$") | not))] | unique - stop;

  # When a day, a night or a weekend is over, as "YYYY-MM-DDTHH" on the local
  # clock: a night at noon the next day, a weekend at noon on its Monday. A
  # date that is none, 2026-13-45, has no end.
  def epoch: try (. + "T00:00:00Z" | fromdateiso8601) catch empty;
  def day: {say: "for \(.)", end: (epoch + 86400 | strftime("%Y-%m-%dT00"))};
  def night: {say: "for the night of \(.)", end: (epoch + 86400 | strftime("%Y-%m-%dT12"))};
  def weekend: {say: "for the weekend from \(.)",
    end: (epoch | . + 86400 * (8 - (strftime("%u") | tonumber)) | strftime("%Y-%m-%dT12"))};

  # Each day, night and weekend the rule is for. A date the rule gives wins
  # over tonight or today, which count from the day it was remembered. A bare
  # date is no cue, and neither is a today that starts something, nor a date
  # that says when the rule was given: (Simon, 2026-12-08 night).
  def cues($repos): . as $r
    | (.rule | gsub("\\([^()]*, (?:on )?\(D)(?: night)?(?![0-9])"; "(")) as $said
    # What an overnight, until or weekend rule says of the time after it still
    # applies, and so does one that goes on: Overnight 2026-12-03 to 2026-12-30.
    | (if $said | test("\\b(?:then|after(?:wards?)?)\\b|[.;,] (?:from|starting)\\b"; "i") then "" else $said end) as $only
    | [($said | dates("\\bnight of (\(D))(?![0-9])"; "gi") + dates("(?:^|[^\\w-])(\(D))(?:/[0-9]{1,2})? night\\b"; "gi")
          | .[] | night),
       ($only | dates("^overnight (\(D))(?::| \\()"; "i") | .[] | night),
       ($said | dates("\\bon (\(D))(?![0-9])"; "gi") + dates("^(\(D))(?::| \\()"; "") | .[] | day),
       # bercail, 2026-11-25: a date after a word that is no repo is no cue.
       ($said | capture("^(?<repo>[\\w.-]+), (?<date>\(D)):") | select(.repo | IN($repos[])) | .date | day),
       ($only | dates("^until (\(D))(?:[:,]| \\()"; "i") | .[] | day | .say |= sub("^for"; "until")),
       ($only | dates("^weekend from (\(D))(?::| \\()"; "i") | .[] | weekend)]
    | if length > 0 then .
      else [($r | select(.rule | test("\\b(tonight|going to sleep|during the night|for the night)\\b"; "i")) | .date | night),
            ($r | select(.rule | test("\\b(for today|today only|just today)\\b"; "i")) | .date | day)] end;
  # Past once all of them are, unless it holds until he says otherwise.
  def past($repos): select(.rule | test("\\buntil (?:\\w+ ){1,3}says?\\b"; "i") | not)
    | cues($repos) | select(length > 0 and all(.[]; .end <= $now)) | max_by(.end) | "\(.say), now past";

  # The desks it is for: its scope, and each id beside the word desk. A rule
  # that also names a desk on another machine, vps/t1aa, is not looked up:
  # hc may not list the desks of that machine, so it may be live.
  def named: select(.rule | test("\\bdesks?\\b"; "i") and test("/t[0-9][0-9a-z]*\\b"; "i") | not)
    | [(.scope | select(test("^t[0-9][0-9a-z]*$"; "i"))),
      (.rule | select(test("\\bdesks?\\b"; "i")) | match("(?:^|[^\\w/-])(t[0-9][0-9a-z]*)\\b"; "gi") | .captures[0].string)]
    | map(ascii_downcase) | distinct;
  def gone: named | select(length > 0 and all(.[]; IN($desks[0][]) | not))
    | "for desk\(if length > 1 then "s" else "" end) \(listed), which hc no longer has";

  # A permission for one use, and a card it names was claimed. "Once Q1@1 is
  # claimed, ..." is a condition, not one use.
  def used: .rule
    | select(test("\\bonce(?:$|[[:punct:]]| (?:only|on|for|per|more|again|without|as|and|or|to|in)\\b)|\\b(?:one-time|one time|single-use|a single)\\b"; "i"))
    | first(match("\\bQ([0-9]+)(?:@([0-9]+))?\\b"; "gi") | .captures as [$id, $rev]
        | $claims[0][] | select(.id == "Q" + $id.string and ($rev.string == null or (.revision | tostring) == $rev.string))
        | "names \(.id)@\(.revision), a once-only permission used on \(.at[:10])");

  # Whether this rule says that $r, an earlier one, is over: that the capacity
  # $r waits for has reset, with no "for Shep only" after it, or that the
  # until-DATE limit is over, named in words $r has. Opus is a Claude model, so
  # a Claude reset ends its wait too.
  def ends($r):
    (.rule | capture("^(?<who>[\\w .-]+?)(?:[\u0027\u2019]s)? (?:capacity|limit|usage) has reset(?: \\([^()]*\\))?(?=[.:;]|$)"; "i").who | ascii_downcase) as $back
      | $r.rule | capture("^while (?<who>[\\w .-]+?) is out of capacity\\b"; "i").who | ascii_downcase
      | . == $back or ($back == "claude" and test("^(?:opus|sonnet|haiku|fable)\\b"));
  def ends_until($r):
    .rule | capture("(?:^|[.:;] )the until-(?<date>\(D)) (?<what>[^.:;]*?) (?:is|are) over(?=[.,;]|$)"; "i")
      | (.what | words - ["limit", "only", "rule"]) as $what
      | .date as $date | ($r.rule | test("^until \($date)(?![0-9])"; "i")) and $what != [] and ($what - $r.words) == [];

  [inputs | capture("^(?<key>[0-9a-f]{12})\t(?<line>.*)$")
    | . + (.line | capture("^(?<date>\(D)) \\[(?<scope>[^\\]]*)\\] (?<rule>.*)$"))]
  | map(.scope | split("/") | last) as $repos
  | map(. + {reasons: [past($repos), gone, used], words: (.rule | words), text: (.rule | ascii_downcase | rtrimstr("."))})
  # Maybe covered by a later rule of its scope or of all: one that says the
  # same, or shares most of its words. That only names the pair: Shep judges.
  # From the last rule back, so the later rule is one that stays, with no
  # reason of its own.
  | reduce range(length - 1; -1; -1) as $i (.; .[$i] as $r
      | [.[$i + 1:][] | select(.scope == $r.scope or .scope == "all")] as $wider
      | .[$i].reasons += [first($wider[] | select(ends($r), ends_until($r))
          | "a later rule of the same or wider scope says it is over: \(.line)")]
      | [$wider[] | select(.reasons == [])
          | . + {shared: (.words - (.words - $r.words) | length)}
          | select(.text == $r.text or (.shared >= 4 and .shared * 5 >= 3 * ($r.words | length)))] as $later
      # The one sharing the most, and the earliest of those: sort_by keeps their order.
      | .[$i].reasons += ($later | sort_by(-.shared)[:1]
          | map("may be covered by a later rule of the same or wider scope: \(.line)")))
  # A line there twice has one key, and the runner refuses a key twice.
  | reduce (.[] | select(.reasons != [])) as $r ([]; if any(.[]; .key == $r.key) then . else . + [$r] end)
  | .[] | {key: "rules:\(.key)", title: (.reasons | join("; ") | (.[:1] | ascii_upcase) + .[1:]), detail: .line}' <<<"$rules"
