#!/usr/bin/env bash
# Checks HeavyQueue.tla in every config (on tla-ts), and writes what the repo
# keeps: chart/ (Simon's chart, from chart.cfg), the two graphs that
# tests/heavy_statechart.test.ts replays on src/heavy.ts, the pure admission
# graph for tests/heavyAdmission.test.ts and sha256sums (what
# they were made from; that test fails when they are stale). With Lean 4 it
# also proves HeavyQueue.lean and writes proof/, with proof/sha256sum. Needs
# tla-ts: [bstack] statechart = true, or TLA_TS. Run it after any change here.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
statechart=../../../skills/statechart/scripts/statechart-bstack
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# Each config, what the checker must say: holds, or the rules it must break. A
# planted bug that breaks nothing would prove nothing.
expect=(
  "chart:holds"
  "replay:holds"
  "replay-two:holds"
  "one:holds"
  "full:holds"
  "lane:holds"
  "lane-one:holds"
  "lane-two:holds"
  "bug-Second:InOrder"
  "bug-Stuck:Ready"
  "bug-NoFolderLock:InOrder KeepsPlace EveryJobEnds"
  "bug-SkipLine:InOrder"
  "bug-DeadBlocks:EveryJobEnds"
  "bug-NestedQueues:EveryJobEnds"
  "bug-TrustEnv:NoneOutside"
  "bug-Orphan:NoneOutside"
)
bad=0
for pair in "${expect[@]}"; do
  cfg="${pair%%:*}" want="${pair#*:}" code=0 view=view.mjs
  # The chart follows one job; a bug's path takes steps of others too.
  [[ "$cfg" != bug-* && "$cfg" != lane* ]] || view="view-all.mjs"
  "$statechart" HeavyQueue.tla --config "$cfg.cfg" --view "$view" --out "$tmp/$cfg" >"$tmp/$cfg.log" 2>&1 || code=$?
  broke="$(sed -n 's/^## \(.*\) breaks$/\1/p' "$tmp/$cfg/report.md" 2>/dev/null | sort | xargs)" || broke=""
  if [[ "$want" == holds ]]; then
    [[ "$code" -eq 0 && -z "$broke" ]] && result=ok || result="FAIL (exit $code, breaks: ${broke:-nothing})"
  else
    [[ "$code" -eq 1 && "$broke" == "$(tr ' ' '\n' <<<"$want" | sort | xargs)" ]] \
      && result=ok || result="FAIL (exit $code, breaks: ${broke:-nothing}; want $want)"
  fi
  printf '%-18s %-36s %s\n' "$cfg" "$want" "$result"
  [[ "$result" == ok ]] || { bad=1; tail -5 "$tmp/$cfg.log" >&2; }
done
((bad == 0)) || exit 1

rm -rf chart
mkdir chart
cp "$tmp/chart/report.md" "$tmp/chart/chart.mmd" "$tmp/chart/chart.pi.md" chart/
"$statechart" graph HeavyQueue.tla replay.cfg graph.json
"$statechart" graph HeavyQueue.tla replay-two.cfg graph-two.json
"$statechart" graph HeavyQueue.tla lane.cfg graph-lane.json
sha256sum HeavyQueue.tla ./*.cfg ./*.mjs graph.json graph-two.json graph-lane.json >sha256sums

# The proof: the same rules for any number of jobs and slots. Without Lean it is
# skipped, and proof/ stays as the last run with Lean wrote it.
code=0
"$statechart" HeavyQueue.lean HeavyQueue.safe --out "$tmp/proof" >"$tmp/proof.log" 2>&1 || code=$?
if [[ "$code" -eq 2 ]] && grep -q 'Lean 4 is not set up' "$tmp/proof.log"; then
  echo "proof              skipped: no Lean 4 (bercail reconfigure installs it with [bstack] statechart)"
  exit 0
fi
[[ "$code" -eq 0 ]] || { cat "$tmp/proof.log" >&2; echo "proof              FAIL (exit $code)"; exit 1; }
echo "proof              ok"
rm -rf proof
mkdir proof
cp "$tmp/proof/report.md" "$tmp/proof/lemmas.mmd" proof/
sha256sum HeavyQueue.tla HeavyQueue.lean >proof/sha256sum
