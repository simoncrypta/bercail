// One direct pick per path. Replay the worker's actual land-check calls, not
// its pushes: the land_card cases drive the full worker against a bare remote.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { isolate, json } from "./shell.ts";

const spec = join(import.meta.dirname, "statechart/land-parent");
const graph = json(join(spec, "graph.json"));
type Step = [number, string, number];
const steps: Step[] = graph.steps;

it("replays the current direct land model and config", () => {
  for (const key of ["spec", "config"]) {
    const hash = createHash("sha256")
      .update(readFileSync(join(spec, graph[key])))
      .digest("hex");
    expect(hash, "run tests/statechart/land-parent/check.sh").toBe(graph[`${key}_sha256`]);
  }
});

function paths(at: number): Step[][] {
  return steps
    .filter(([from]) => from === at)
    .flatMap((step): Step[][] => (step[1] === "Ended" ? [[step]] : paths(step[2]).map((tail) => [step, ...tail])));
}

for (const path of paths(graph.states.findIndex((s: { start: boolean }) => s.start))) {
  it.skipIf(process.platform === "win32")(
    `direct land: ${path.map(([, action]) => action).join(" -> ")}`,
    () => {
      const { dir, env, needNode, run } = isolate();
      needNode();
      env.BATS_TEST_TMPDIR = dir;
      const result = run([
        "bash",
        "-ec",
        String.raw`
        export BATS_TEST_DIRNAME="$ROOT/tests"
        source "$BATS_TEST_DIRNAME/test_helper.bash"
        source "$BATS_TEST_DIRNAME/land_card.bash"
        source "$BATS_TEST_DIRNAME/land_card_cases.bash"
        land_tools
        TEST_REAL_HOME=$HOME TEST_REAL_PATH=$PATH
        land_setup
        land_mode
        card_stack "$(trunk)" "Landed on master as $(trunk)"
        ledger="$SHEP/questions.json"
        commit=
        while (( $# )); do
          case "$1" in
            Ask|OldCard)
              token=$(ask)
              pick "$token" | jq -e .accepted
              if [[ $1 == OldCard ]]; then
                jq 'del(.questions[0].land.stackProof)' "$ledger" >"$STATE/old"
                mv "$STATE/old" "$ledger"
              fi
              phase=Picked
              proof=missing
              if jq -e '.questions[0].land.stackProof // "" | test("^[a-f0-9]{64}$")' "$ledger"; then proof=same; fi ;;
            Claim)
              question land-claim "$token" | jq -e .accepted
              phase=Claimed ;;
            Drift)
              mv "$STATE/unstacked" "$STATE/issue-app-1.json"
              proof=changed ;;
            Commit|PushCI|PushTrunk)
              check=$(question land-check "$token" $commit)
              echo "$check"
              if jq -e '.status == "fresh"' <<<"$check"; then
                case "$1" in
                  Commit)
                    git -C "$WT" commit -qm 'file: add a line'
                    commit=$(git -C "$WT" rev-parse HEAD)
                    phase=Committed ;;
                  PushCI) phase=CI ;;
                  PushTrunk) phase=Landed ;;
                esac
              else
                jq -e '.status == "stale" and (.reasons | length == 1 and (.[0] | test("stack"; "i")))' <<<"$check"
                phase=Stopped
              fi ;;
            Ended) ;;
            *) exit 1 ;;
          esac
          [[ "$phase $proof" == "$2 $3" ]] || fail "$1: got $phase $proof, expected $2 $3"
          shift 3
        done
      `,
        "replay",
        ...path.flatMap(([, action, to]) => [action, graph.states[to].vars.phase, graph.states[to].vars.proof]),
      ]);
      expect(result.status, result.output).toBe(0);
    },
    120_000,
  );
}
