// The land card in a trail repo (step 8), compiled only: a policy that drifts before
// job merge, and another open change on the trail. What job merge merged is in
// tests/land_card_trail_merge.test.ts.
import { type Case, landCards } from "./land_card_fixture.ts";

const CASES: ReadonlyArray<Case> = [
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

landCards(import.meta.filename, CASES);
