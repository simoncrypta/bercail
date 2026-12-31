// Replay every path to Ended, including both ways to reach the same linked desk.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { isolate, json } from "./shell.ts";

const spec = join(import.meta.dirname, "statechart/stacked-retry");
type Step = [number, string, number];
const graph = json(join(spec, "graph.json"));
const steps: Step[] = graph.steps;

it("replays the current model and config", () => {
  for (const key of ["spec", "config"]) {
    const hash = createHash("sha256")
      .update(readFileSync(join(spec, graph[key])))
      .digest("hex");
    expect(hash, "run tests/statechart/stacked-retry/check.sh").toBe(graph[`${key}_sha256`]);
  }
});

function paths(at: number): Step[][] {
  return steps
    .filter(([from]) => from === at)
    .flatMap((step): Step[][] => (step[1] === "Ended" ? [[step]] : paths(step[2]).map((tail) => [step, ...tail])));
}

for (const path of paths(graph.states.findIndex((s: { start: boolean }) => s.start))) {
  it(`stacked retry: ${path.map(([, action]) => action).join(" -> ")}`, () => {
    const { dir, env, run } = isolate();
    env.BATS_TEST_TMPDIR = dir;
    const result = run([
      "bash",
      "-ec",
      String.raw`
      export BATS_TEST_DIRNAME="$ROOT/tests" BERCAIL_TASK_RESERVED=1
      source "$BATS_TEST_DIRNAME/test_helper.bash"
      source "$BATS_TEST_DIRNAME/handoff_spawn.bash"
      ISSUE=app-2 BD_COMMENTS="$TMPDIR/comments"
      _desk_fixture retry
      export FAKE_BD_KNOWN="$ISSUE app-1"
      for tool in gt origin pi; do _fake_logger "$DESK_BIN" "$tool" "$TMPDIR/$tool"; done
      export STACK_CALLS="$TMPDIR/calls" STACK_CATALOG="$(git_dir "$DESK_REPO")/gh-stack"
      : >"$STACK_CALLS"
      cat >"$DESK_BIN/gh" <<'GH'
#!/bin/sh
printf '%s\n' "$*" >>"$STACK_CALLS"
[ "$1 $2" = 'stack init' ] && [ "$5 $6" = 'parent feat' ] || exit 1
echo '{"stacks":[{"branches":[{"branch":"parent"},{"branch":"feat"}]}]}' >"$STACK_CATALOG"
GH
      chmod +x "$DESK_BIN/gh"
      git -C "$DESK_REPO" worktree add -qb parent "$DESK_REPO.parent"
      echo change >>"$DESK_REPO.parent/file.txt"
      git -C "$DESK_REPO.parent" commit -qam parent
      pin=$(git -C "$DESK_REPO" rev-parse parent)
      result=none phase=retry
      while (( $# )); do
        case "$1" in
          Before) DESK_WT_FAIL=copy _desk_spawn --base parent && exit 1 ;;
          After) DESK_HC_RUN_FAIL=1 _desk_spawn --base parent && exit 1 ;;
          Move) git -C "$DESK_REPO.parent" commit -qm advance --allow-empty ;;
          Retry)
            _desk_spawn --reuse-worktree --base parent --base-head "$pin" --base-task app-1
            phase=done
            result=$(tail -1 "$DESK_STATE/bercail/handoffs.jsonl" | jq -er --arg pin "$pin" '
              if .ok and .base=="parent" and .parent=="parent" and .cut==$pin then "base"
              elif .ok and .warning and (.base or .parent or .cut | not) then "warning" else error end') ;;
          Ended) ;;
          *) exit 1 ;;
        esac
        [[ $(git -C "$DESK_REPO.feat" rev-parse HEAD) == "$pin" ]]
        current=false
        if [[ $(git -C "$DESK_REPO" rev-parse parent) == "$pin" ]]; then current=true; fi
        jq -en --arg result "$result" --arg phase "$phase" --argjson current "$current" \
          --argjson writes "$(wc -l <"$STACK_CALLS")" --argjson want "$2" '{ $phase, $result, $current, $writes } == $want'
        [[ ! -s "$STACK_CALLS" || -s "$STACK_CATALOG" ]]
        shift 2
      done
    `,
      "replay",
      ...path.flatMap(([, action, to]) => [action, JSON.stringify(graph.states[to].vars)]),
    ]);
    expect(result.status, result.output).toBe(0);
  });
}
