#!/usr/bin/env bash
# Check direct land and both stale-card bugs, then refresh the replay.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
check=../../../skills/statechart/scripts/statechart-bstack
out=$(mktemp -d)
printf 'Evidence: %s\n' "$out"
"$check" LandParent.tla --config replay.cfg --view view.mjs --out "$out/model"
for bug in missing changed; do
  sed "s/\"none\"/\"$bug\"/" replay.cfg >"$out/$bug.cfg"
  rc=0
  "$check" LandParent.tla --config "$out/$bug.cfg" --view view.mjs --out "$out/$bug" || rc=$?
  [[ $rc == 1 ]]
  grep -Fx '## FreshOnly breaks' "$out/$bug/report.md"
done
"$check" graph LandParent.tla replay.cfg graph.json
