// The land card in a trail repo (step 8), compiled only: each way the trail's
// gates stop a card before job merge.
import { type Case, landCards } from "./land_card_fixture.ts";

const CASES: ReadonlyArray<Case> = [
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
];

landCards(import.meta.filename, CASES);
