#!/usr/bin/env bash
# Check the model and its counterexamples, then refresh the handoff-spawn replay.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
check=../../../skills/statechart/scripts/statechart-bstack
out=$(mktemp -d)
printf 'Evidence: %s\n' "$out"
"$check" StackedRetry.tla --config replay.cfg --view view.mjs --out "$out/model"
for pair in lost:Restored twice:Once 'stale:Stale NoStaleWrite'; do
  bug=${pair%%:*}
  sed "s/\"none\"/\"$bug\"/" replay.cfg >"$out/$bug.cfg"
  rc=0
  "$check" StackedRetry.tla --config "$out/$bug.cfg" --view view.mjs --out "$out/$bug" || rc=$?
  [[ $rc == 1 ]]
  for rule in ${pair#*:}; do grep -Fx "## $rule breaks" "$out/$bug/report.md"; done
done
"$check" graph StackedRetry.tla replay.cfg graph.json
"$check" StackedRetry.lean StackedRetry.safe --out "$out/proof"
