// The land card, bercail land ask and land run (src/landCard.ts), moved from
// tests/land_card.bats and tests/land_card_stops.bats under the same names: one
// pick commits, pushes a CI branch, waits for CI, pushes the trunk, cleans up
// the desk, syncs the main checkout and closes the job, and every way the chain
// stops or ask refuses. Each case is a bash function in
// tests/land_card_cases.bash, run in a temp HOME on tests/land_card.bash's
// fixture: a main checkout whose origin is a bare repo behind a stand-in ssh,
// a desk worktree with a described staged change, and stand-ins for gh, hc, bd
// and the Herdr app. land runs in the compiled bercail, as bin/bercail runs it;
// LAND_VIA_BASH=1 runs the same cases against lib/land.sh's cmd_land instead,
// as the port was checked. tests/land_card.bats keeps one chain through
// bin/bercail.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { describe, expect, it } from "@effect/vitest";

const ROOT = join(import.meta.dirname, "..");
const VIA_BASH = process.env.LAND_VIA_BASH === "1";
// A chain runs the compiled bercail and the ledger's CLI a few dozen times: a minute, not seconds.
const SLOW = 240_000;

// [name, function, and "compiled" where the port handles a damaged read or Ctrl-C differently].
const CASES: ReadonlyArray<readonly [string, string, "compiled"?]> = [
  // tests/land_card.bats
  [
    "one pick lands it: one commit on the trunk, the job closed, the desk and worktree gone, main synced, one event",
    "lc_one_pick",
  ],
  [
    "required CI that GitHub's filtered search misses lands, read from the latest runs on its CI branch's commit",
    "lc_unindexed_ci",
  ],
  ["two chains on one trunk commit: one lands and the other stops at behind", "lc_two_chains"],
  ["two workers on one pick run the chain once, and a declined card's worker runs nothing", "lc_two_workers"],
  ["a cleanup that does not hold lands with a warning, and the worktree and the job stay", "lc_cleanup_fails"],
  [
    "a CI branch that moved before its delete stays where it is, with a warning, and the job stays open",
    "lc_ci_branch_moved",
  ],
  [
    "a desk's merge of a moved trunk lands as one commit with the merge's exact tree, never a merge commit",
    "lc_merge_of_moved_trunk",
  ],
  [
    "the sweep starts a worker for a pick that has none, and records unknown only for a claimed worker that is gone",
    "lc_sweep",
  ],
  [
    "a result whose event was lost, or written but not marked, reaches Shep once, and never after its receipt is pruned",
    "lc_lost_event",
  ],
  [
    "approving a change to the policy file trusts exactly its new file once its commit is on the trunk",
    "lc_policy_trust",
  ],
  [
    "a policy changed after the pick, or a landed file of another hash, is not trusted, and the result says why",
    "lc_policy_changed",
  ],
  ["a trust that cannot be written lands with a warning, and the job stays open", "lc_trust_unwritable"],
  [
    "a push card's pick trusts the policy file its commit pushes to origin's trunk, once, and only once it is there",
    "lc_push_card_trust",
  ],
  // tests/land_card_stops.bats
  ["land ask refuses what one pick cannot land, says how to fix it, and puts up no card", "lc_ask_refusals"],
  ["a card on the main checkout cannot be made, and a forged one started by hand pushes nothing", "lc_forged_card"],
  [
    "a staged tree that moved after the pick stops the chain at changed, and nothing is committed or pushed",
    "lc_moved_tree",
  ],
  ["a desk commit after the pick stops the chain at changed, and nothing is committed or pushed", "lc_moved_head"],
  [
    "a branch switched after the pick stops the chain at changed, and nothing is committed or pushed",
    "lc_moved_branch",
  ],
  [
    "a description restamped after the pick stops the chain at changed, and nothing is committed or pushed",
    "lc_moved_description",
  ],
  [
    "a policy setting changed after the pick stops the chain at changed, and nothing is committed or pushed",
    "lc_moved_policy",
  ],
  [
    "an origin URL changed after the pick stops the chain at changed, and nothing is committed or pushed",
    "lc_moved_url",
  ],
  ["a desk that ended after the pick stops the chain at changed, and nothing is committed or pushed", "lc_moved_desk"],
  [
    "a git backend changed after the pick stops the chain at changed, and nothing is committed or pushed",
    "lc_moved_backend",
  ],
  ["a hook that changes the commit stops it at unknown, and nothing is pushed", "lc_hook_changes_commit"],
  ["required CI that is red never reaches the trunk", "lc_ci_red"],
  ["required CI that is rerun red never reaches the trunk", "lc_ci_rerun_red"],
  ["required CI that is missing never reaches the trunk", "lc_ci_missing"],
  ["required CI that passed on another branch never reaches the trunk", "lc_ci_other_branch"],
  [
    "CI runs cut short at the run limit never reach the trunk, and the result says they may be cut short",
    "lc_ci_cut_short",
  ],
  ["a trunk that moves during CI stops it at behind, and the trunk keeps the other commit", "lc_trunk_moves"],
  ["a guard that cannot pin the trunk push refuses it, and the trunk is unchanged", "lc_guard_cannot_pin"],
  // New with the port.
  ["land run's words and a card it cannot claim, word for word, with no log", "lc_run_words"],
  ["land ask's words and refusals, word for word, with their status and no card", "lc_ask_words"],
  ["a ledger that refuses the card puts the flattened merge back, word for word", "lc_ask_ledger_refuses_merge"],
  [
    "a worker SIGTERMed during its CI branch's push kills the push's process group, then records unknown once",
    "lc_term_during_push",
  ],
  [
    "a worker SIGINTed during its CI branch's push kills the push's process group, then records unknown once",
    "lc_int_during_push",
  ],
  [
    "a worker SIGHUPed during its CI branch's push kills the push's process group, then records unknown once",
    "lc_hup_during_push",
  ],
  ["a worker SIGTERMed mid-CI-wait records unknown once, and nothing reaches the trunk", "lc_term_during_ci"],
  [
    "a trunk lock the worker cannot open is its own fault: unknown once, and nothing reaches the trunk",
    "lc_lock_unopenable",
  ],
  ["a failed git common-dir read stops at unknown before locking or pushing the trunk", "lc_lock_no_dir", "compiled"],
  ["a worker SIGKILLed mid-CI-wait records nothing, and the sweep records unknown", "lc_kill_worker"],
  ["a trunk push keeps its lock and deadline after SIGKILL of the worker alone", "lc_kill_during_trunk"],
  ["an in-group push helper still holds the lock after the worker and timeout die", "lc_kill_during_trunk_child"],
  ["a detached push helper does not keep the trunk lock after a successful landing", "lc_push_helper"],
  ["a git commit that a signal ends stops at unknown, and nothing is pushed", "lc_commit_signaled"],
  [
    "a git commit a hook refuses stops at refused; one out of time, or failing after HEAD moved, at unknown",
    "lc_commit_fails",
  ],
  [
    "the trunk step waits for the repo's lock while flock(1) holds it for another landing, then stops at behind",
    "lc_trunk_lock_held",
  ],
  ["a ledger that refuses a step stops the chain at unknown before that step's effect", "lc_ledger_refuses_step"],
  ["a card read with no required workflows stops at unknown before commit or push", "lc_damaged_card", "compiled"],
  [
    "a guard that cannot decide, asks, or pins other facts refuses the push before anything is pushed",
    "lc_guard_refuses",
  ],
  ["the log holds each step and the result in order, and gh and bd are asked exactly this", "lc_log_and_argv"],
  [
    "a Ctrl-C while land ask stamps a flattened merge puts the merge back, asks nothing, and exits 130",
    "lc_ask_interrupted_stamp",
    "compiled",
  ],
  [
    "a Ctrl-C to land alone while the ledger puts the card up leaves the card up, says it, and exits 130",
    "lc_ask_interrupted_create",
    "compiled",
  ],
  // Trail repos (step 8): compiled only, as lib/land.sh has no trail profile.
  [
    "a trail card lands one commit: pushed, linked with auto-merge off, merged once at its gates, the desk gone, main synced",
    "lc_trail_plain",
    "compiled",
  ],
  [
    "a trail card that stopped leaves its commit on the branch, and the next card's one commit goes on top of it",
    "lc_trail_follow_up",
    "compiled",
  ],
  [
    "a trail card commits the desk's merge of the trunk's tip with HEAD then MERGE_HEAD as parents, and shows the hand resolution",
    "lc_trail_merged_in",
    "compiled",
  ],
  ["land ask refuses a trail change it cannot land from one card, and says why", "lc_trail_ask_refusals", "compiled"],
  [
    "HEAD, MERGE_HEAD or the trunk moved after the pick stops a trail card at changed, and nothing is committed",
    "lc_trail_moved",
    "compiled",
  ],
  [
    "a failed blocking gate stops a trail card at ci-failed, and job merge never runs",
    "lc_trail_gate_failed",
    "compiled",
  ],
  [
    "a change that conflicts with the trunk stops a trail card at behind, and job merge never runs",
    "lc_trail_gate_conflict",
    "compiled",
  ],
  [
    "a trunk that moves during the gates stops a trail card at behind, and job merge never runs",
    "lc_trail_gate_trunk_moves",
    "compiled",
  ],
  [
    "another head on the branch stops a trail card at changed, and job merge never runs",
    "lc_trail_gate_other_head",
    "compiled",
  ],
  [
    "another set of blocking gates stops a trail card at changed, and job merge never runs",
    "lc_trail_gate_other_set",
    "compiled",
  ],
  [
    "a gate with no evaluation stops a trail card at ci-timeout naming it, and job merge never runs",
    "lc_trail_gate_pending",
    "compiled",
  ],
  [
    "a gate evaluated at another commit stops a trail card at ci-timeout naming it, and job merge never runs",
    "lc_trail_gate_other_sha",
    "compiled",
  ],
  [
    "a trail whose only CI gates are disabled stops its card at refused, and job merge never runs",
    "lc_trail_gate_disabled",
    "compiled",
  ],
  [
    "a head that moves while the guard decides on the merge is seen by the last gates read: changed, and job merge never runs",
    "lc_trail_head_moves_before_merge",
    "compiled",
  ],
  [
    "a merge of another head than the chain's ends a trail card at unknown, naming both",
    "lc_trail_merge_other_head",
    "compiled",
  ],
  [
    "a merge of a newer head that holds the chain's commit ends a trail card at unknown, and nothing is cleaned up",
    "lc_trail_merge_newer_head",
    "compiled",
  ],
  [
    "a merge commit of the base and the chain's commit with another tree ends a trail card at unknown",
    "lc_trail_merge_base_tree",
    "compiled",
  ],
  [
    "a merge commit of the base and the chain's commit with its tree lands the trail card",
    "lc_trail_merge_commit",
    "compiled",
  ],
  [
    "a policy that changes after the gates pass stops a trail card at changed before job merge",
    "lc_trail_policy_drift",
    "compiled",
  ],
  [
    "a policy that changes during the last gates read before job merge stops a trail card at changed",
    "lc_trail_policy_drift_last_read",
    "compiled",
  ],
  [
    "another open change on the trail lands with a warning naming it, and the trail stays open",
    "lc_trail_other_open_change",
    "compiled",
  ],
];

// FN in tests/land_card_cases.bash, set up as bats sets up a test of NAME: its status
// (200 for a skip) and everything it printed.
const runCase = (name: string, fn: string) =>
  new Promise<{ status: number; out: string }>((resolve) => {
    const dir = mkdtempSync(join(tmpdir(), "land-card-"));
    mkdirSync(join(dir, "test"));
    const script = String.raw`set -eE -o pipefail
export BATS_TEST_TMPDIR="$1/test" BATS_RUN_TMPDIR="$1/run" BATS_TEST_DIRNAME="$2/tests"
export BATS_TEST_FILENAME="$2/tests/land_card.test.ts" BATS_TEST_DESCRIPTION="$3"
skip() { printf 'skip: %s\n' "$*"; exit 200; }
load() { source "$BATS_TEST_DIRNAME/$1.bash"; }
load test_helper
load land_card
land_tools
isolate
for tool in pi ssh gh bd; do
  if command -v "$tool"; then fail "land fixture reaches $tool without a stand-in"; fi
done
land_setup
load land_card_cases
land_mode
"$4"`;
    const child = spawn("bash", ["-c", script, "bash", dir, ROOT, name, fn], {
      cwd: dir,
      env: {
        // land_tools takes only real binaries from this path, including the Node running Vitest.
        PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}`,
        HOME: dir,
        NODE_COMPILE_CACHE: join(dir, "node-compile-cache"),
        TZ: "UTC",
        LC_ALL: "C.UTF-8",
        CI: process.env.CI,
        LAND_VIA_BASH: VIA_BASH ? "1" : "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
    child.on("error", (error) => (out += error.message));
    child.on("close", (code, signal) => {
      // A trust test leaves a folder of mode 500 if it failed in between.
      const state = join(dir, "test/home/.local/state/bercail");
      if (existsSync(state)) chmodSync(state, 0o700);
      rmSync(dir, { recursive: true, force: true });
      resolve({ status: code ?? 128, out: signal ? `${out}\nkilled by ${signal}` : out });
    });
  });

// bash, git, jq and flock build the fixture; none is on the Windows CI job.
describe.skipIf(process.platform === "win32").concurrent("land card", () => {
  for (const [name, fn, only] of CASES) {
    it.skipIf(only === "compiled" && VIA_BASH)(
      name,
      async ({ skip }) => {
        const ran = await runCase(name, fn);
        if (ran.status === 200 && ran.out.startsWith("skip: ")) {
          skip(ran.out.trim());
        }
        expect(ran.status, ran.out).toBe(0);
      },
      SLOW,
    );
  }
});
