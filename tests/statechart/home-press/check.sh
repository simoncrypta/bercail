#!/usr/bin/env bash
# Check the wider eligibility matrix too, then regenerate the planning replay.
set -euo pipefail
cd "$(dirname "$0")"
check=../../../skills/statechart/scripts/statechart-bstack
out=$(mktemp -d)
echo "Evidence: $out"
run() {
  "$check" HomePress.tla --config "$1" --view view.mjs --out "$out/$2"
}
sed 's/INIT Plans/INIT Init/;s/NEXT Replay/NEXT Next/' replay.cfg >"$out/full.cfg"
run "$out/full.cfg" full
run replay.cfg replay
for pair in doorOnly:Intent markOnly:Intent arrow:Intent changed:Stable revised:Stable moved:Stable blur:Stable \
            hidden:Stable held:Stable repeat:Stable due:Stable tail:Once slide:Once slip:Once \
            revision:Told deadline:Told refusal:Told lostDoor:Told; do
  bug=${pair%:*}
  sed "s/\"none\"/\"$bug\"/" "$out/full.cfg" >"$out/$bug.cfg"
  rc=0
  run "$out/$bug.cfg" "$bug" || rc=$?
  [[ $rc == 1 ]]
  grep -Fx "## ${pair#*:} breaks" "$out/$bug/report.md"
done
"$check" graph HomePress.tla replay.cfg graph.json
