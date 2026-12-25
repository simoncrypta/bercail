#!/usr/bin/env bash
# Checks GuardCard.tla in every config (on tla-ts), and writes what the repo keeps:
# chart/ (Simon's chart, from chart.cfg) and sha256sums (what it was made from;
# tests/guard_ask.bats fails when they are stale). tests/guard_ask.test.ts and
# tests/guard_ask.bats have a case for each of the model's steps on the worker
# and the ledger. Needs tla-ts:
# [bstack] statechart = true, or TLA_TS. With Lean 4 there too (LEAN_SYSROOT), it
# also proves GuardCard.lean and writes proof/, with proof/sha256sum (the spec and
# the proof it was made from). Run it
# after any change here.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
statechart=../../../skills/statechart/scripts/statechart-bstack
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# Each config, what the checker must say: holds, or the rules it must break. A planted
# bug that breaks nothing would prove nothing.
expect=(
  "chart:holds"
  "full:holds"
  "bug-NoDeadlineCheck:RunsOnlyOnAllowOrSafeDefault"
  "bug-Upgrade:RunsOnlyOnAllowOrSafeDefault WaitsNeverDefaults"
  "bug-DefaultOverAnswer:EventSaysWhoAllowed RunsOnlyOnAllowOrSafeDefault YourPickStands"
  "bug-EarlyDefault:DefaultOnlyPastDeadline DefaultOnlyWatched RunsOnlyOnAllowOrSafeDefault"
  "bug-NoLastCheck:RunsOnlyOnAllowOrSafeDefault"
  "bug-Unwatched:DefaultOnlyWatched"
  "bug-OptInPublic:NoCardOnlyOptedInPrivate RunsOnlyOnAllowOrSafeDefault"
  "bug-NoSweep:NoCardLeftPending"
  "bug-SilentSweep:SweptIsTold"
  "bug-TellFirst:OrphanedOnlySwept"
  "bug-NoLose:AllowIsTold"
  "bug-LoseClaimed:LostOnlyUnclaimed"
)
bad=0
for pair in "${expect[@]}"; do
  cfg="${pair%%:*}" want="${pair#*:}" code=0
  "$statechart" GuardCard.tla --config "$cfg.cfg" --view view.mjs --out "$tmp/$cfg" >"$tmp/$cfg.log" 2>&1 || code=$?
  broke="$(sed -n 's/^## \(.*\) breaks$/\1/p' "$tmp/$cfg/report.md" 2>/dev/null | sort | xargs)"
  if [[ "$want" == holds ]]; then
    [[ "$code" -eq 0 && -z "$broke" ]] && result=ok || result="FAIL (exit $code, breaks: ${broke:-nothing})"
  else
    [[ "$code" -eq 1 && "$broke" == "$(tr ' ' '\n' <<<"$want" | sort | xargs)" ]] \
      && result=ok || result="FAIL (exit $code, breaks: ${broke:-nothing}; want $want)"
  fi
  printf '%-22s %-72s %s\n' "$cfg" "$want" "$result"
  [[ "$result" == ok ]] || { bad=1; tail -5 "$tmp/$cfg.log" >&2; }
done
((bad == 0)) || exit 1

rm -rf chart
mkdir chart
cp "$tmp/chart/report.md" "$tmp/chart/chart.mmd" "$tmp/chart/chart.pi.md" chart/
sha256sum GuardCard.tla ./*.cfg view.mjs >sha256sums

# The proof: the same rules for any number of flips. Without Lean it is skipped,
# and proof/ stays as the last run with Lean wrote it.
code=0
"$statechart" GuardCard.lean GuardCard.safe --out "$tmp/proof" >"$tmp/proof.log" 2>&1 || code=$?
if [[ "$code" -eq 2 ]] && grep -q 'Lean 4 is not set up' "$tmp/proof.log"; then
  echo "proof                  skipped: no Lean 4 (bercail reconfigure installs it with [bstack] statechart)"
  exit 0
fi
[[ "$code" -eq 0 ]] || { cat "$tmp/proof.log" >&2; echo "proof                  FAIL (exit $code)"; exit 1; }
echo "proof                  ok"
rm -rf proof
mkdir proof
cp "$tmp/proof/report.md" "$tmp/proof/lemmas.mmd" proof/
sha256sum GuardCard.tla GuardCard.lean >proof/sha256sum
