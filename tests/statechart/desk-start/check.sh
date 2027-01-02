#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
check=../../../skills/statechart/scripts/statechart-bstack
out=$(mktemp -d)
printf 'Evidence: %s\n' "$out"
"$check" DeskStart.tla --config replay.cfg --view view.mjs --out "$out/model"
for pair in unlocked:Exclusive guess:NoGuess leak:Retryable; do
  bug=${pair%%:*}
  sed "s/\"none\"/\"$bug\"/" replay.cfg >"$out/$bug.cfg"
  rc=0
  "$check" DeskStart.tla --config "$out/$bug.cfg" --view view.mjs --out "$out/$bug" || rc=$?
  [[ $rc == 1 ]]
  grep -Fx "## ${pair#*:} breaks" "$out/$bug/report.md"
done
"$check" graph DeskStart.tla replay.cfg graph.json
