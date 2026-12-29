#!/usr/bin/env bash
# Regenerate the graph for tests/todo_add_statechart.test.ts only if the rules
# hold and the same rules catch a lost marker.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
check=../../../skills/statechart/scripts/statechart-bstack
out=$(mktemp -d)
echo "Reports: $out"
"$check" TodoAdd.tla --config full.cfg --view view.mjs --out "$out/full"
code=0
"$check" TodoAdd.tla --config bug.cfg --view view.mjs --out "$out/bug" || code=$?
[[ $code == 1 ]]
for rule in OneCard Remember Explained; do grep -Fxq "## $rule breaks" "$out/bug/report.md"; done
"$check" TodoAdd.lean TodoAdd.safe --out "$out/proof"
"$check" graph TodoAdd.tla full.cfg graph.json
