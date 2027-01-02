#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
check=../../../skills/statechart/scripts/statechart-bstack
out=$(mktemp -d)
printf 'Evidence: %s\n' "$out"
"$check" Pickup.tla --config replay.cfg --view view.mjs --out "$out/model"
for bug in retry mix; do
  sed "s/\"none\"/\"$bug\"/" replay.cfg >"$out/$bug.cfg"
  rc=0
  "$check" Pickup.tla --config "$out/$bug.cfg" --view view.mjs --out "$out/$bug" || rc=$?
  [[ $rc == 1 ]]
  grep -E '^## (OneTry|SameEpisode) breaks' "$out/$bug/report.md"
done
"$check" graph Pickup.tla replay.cfg graph.json
