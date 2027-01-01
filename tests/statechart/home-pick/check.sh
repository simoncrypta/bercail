#!/usr/bin/env bash
# Run the three full bounds separately: both windows AND both revisions
# with a deadline would be a much larger search. Keep only the replay graph.
set -euo pipefail
cd "$(dirname "$0")"
check=../../../skills/statechart/scripts/statechart-bstack
out=$(mktemp -d)
echo "Evidence: $out"
run() {
  "$check" HomePick.tla --config "$1" --view view.mjs --out "$out/$2"
}
run replay.cfg replay
sed 's/NEXT Replay/NEXT Next/' replay.cfg >"$out/full.cfg"
sed 's/MaxRev = 2/MaxRev = 1/' "$out/full.cfg" >"$out/windows.cfg"
sed 's/"a", "b"/"a"/' "$out/full.cfg" >"$out/revisions.cfg"
sed 's/Hard = FALSE/Hard = TRUE/' "$out/full.cfg" >"$out/hard.cfg"
for bound in windows revisions hard; do run "$out/$bound.cfg" "$bound"; done
for plant in OneClick:OnlyPressed NoRevCheck:OnlyPressed CarryPick:NothingSelected Silent:Told \
             NoLastCheck:AskedTarget AgainOnOK:OneAct HideUndo:KeptUntilUndone KeepPick:UndoNamesNone; do
  bug=${plant%:*}
  case $bug in AgainOnOK|HideUndo|KeepPick) bound=windows ;; *) bound=hard ;; esac
  sed "s/$bug = FALSE/$bug = TRUE/" "$out/$bound.cfg" >"$out/$bug.cfg"
  rc=0
  run "$out/$bug.cfg" "$bug" || rc=$?
  [[ $rc == 1 ]]
  grep -Fx "## ${plant#*:} breaks" "$out/$bug/report.md"
done
"$check" graph HomePick.tla replay.cfg graph.json
