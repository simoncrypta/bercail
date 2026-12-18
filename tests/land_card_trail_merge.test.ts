// The land card in a trail repo (step 8), compiled only: what job merge merged. A
// policy that drifts before it and another open change on the trail are in
// tests/land_card_trail_drift.test.ts.
import { type Case, landCards } from "./land_card_fixture.ts";

const CASES: ReadonlyArray<Case> = [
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
];

landCards(import.meta.filename, CASES);
