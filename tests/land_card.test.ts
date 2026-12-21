// The land card's chains that land (tests/land_card.bats's cases, without the
// trust ones): one pick lands, CI found past GitHub's search, two chains or
// workers on one pick, a cleanup or CI branch delete that does not hold, a desk's
// merge of a moved trunk, the sweep, and a lost result event.
import { type Case, landCards } from "./land_card_fixture.ts";

const CASES: ReadonlyArray<Case> = [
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
  ["an unreadable job after cleanup lands with a warning and no close", "lc_unreadable_job", "compiled"],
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
];

landCards(import.meta.filename, CASES);
