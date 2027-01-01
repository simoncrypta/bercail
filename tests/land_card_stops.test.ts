// The land card's stops (tests/land_card_stops.bats's cases): what land ask
// refuses, what moved after the pick, a hook that changes the commit, required CI
// that is not green, a trunk that moves during CI, and a guard that cannot pin.
import { type Case, landCards } from "./land_card_fixture.ts";

const CASES: ReadonlyArray<Case> = [
  ["stack proof refuses a dropped parent still in the staged change", "lc_dropped_retained"],
  ["stack proof refuses a dropped parent even after a clean restage", "lc_dropped_clean"],
  ["stack proof follows the original cut through adoption", "lc_stack_adopted"],
  ["stack proof follows a kept branch reopened at a new path", "lc_stack_reopened"],
  ["stack proof follows the partial cut through an old tracking retry", "lc_stack_retried"],
  ["stack proof on a linked desk needs its handoff even for classic land", "lc_stack_unknown"],
  ["stack proof rejects conflicting parent identity after a pick", "lc_stack_conflict"],
  ["stack proof accepts --base HEAD recorded as trunk", "lc_stack_head_trunk"],
  ["stack proof checks the pinned parent recorded for --base HEAD", "lc_stack_head_parent"],
  ["stack proof names the branch even with a tag of the same name", "lc_stack_tag"],
  ["stack proof pins a landed parent and the child ships", "lc_stack_landed"],
  ["stack proof changed at card creation restores the desk's merge", "lc_stack_during_merge"],
  ["stack proof removed from the job after the pick stops the commit", "lc_stack_removed"],
  ["stack proof absent from a legacy direct card stops the commit", "lc_stack_legacy"],
  ["stack proof lost during CI leaves the commit and CI ref but stops the trunk push", "lc_stack_during_ci"],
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
];

landCards(import.meta.filename, CASES);
