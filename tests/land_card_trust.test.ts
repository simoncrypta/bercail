// The land card's policy trust (from tests/land_card.bats): a pick that lands a
// change to the policy file trusts exactly its new file, and when it does not.
import { type Case, landCards } from "./land_card_fixture.ts";

const CASES: ReadonlyArray<Case> = [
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
];

landCards(import.meta.filename, CASES);
