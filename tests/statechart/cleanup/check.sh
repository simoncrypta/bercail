#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
check=../../../skills/statechart/scripts/statechart-bstack
out=$(mktemp -d)
printf 'Evidence: %s\n' "$out"
"$check" Retire.tla --config replay.cfg --view view.mjs --out "$out/model"
for pair in ignore:Protect repeat:Bounded; do
  bug=${pair%:*}
  sed "s/\"none\"/\"$bug\"/" replay.cfg >"$out/$bug.cfg"
  rc=0
  "$check" Retire.tla --config "$out/$bug.cfg" --view view.mjs --out "$out/$bug" || rc=$?
  [[ $rc == 1 ]]
  grep -Fx "## ${pair#*:} breaks" "$out/$bug/report.md"
done
"$check" graph Retire.tla replay.cfg graph.json
