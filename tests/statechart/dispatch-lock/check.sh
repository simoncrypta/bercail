#!/usr/bin/env bash
# Check writer exclusion and delivery, then refresh the graph the dispatch test replays.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
check=../../../skills/statechart/scripts/statechart-bstack
out=$(mktemp -d)
printf 'Evidence: %s\n' "$out"
"$check" DispatchLock.tla --config replay.cfg --view view.mjs --out "$out/model"
for pair in steal:Exclusive replace:Once repeat:Once stuck:Recovered guess:NoGuess; do
  bug=${pair%%:*}
  sed "s/\"none\"/\"$bug\"/" replay.cfg >"$out/$bug.cfg"
  rc=0
  "$check" DispatchLock.tla --config "$out/$bug.cfg" --view view.mjs --out "$out/$bug" || rc=$?
  [[ $rc == 1 ]]
  grep -Fx "## ${pair#*:} breaks" "$out/$bug/report.md"
done
"$check" graph DispatchLock.tla replay.cfg graph.json
