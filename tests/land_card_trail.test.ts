// The land card in a trail repo (step 8), compiled only, as lib/land.sh has no
// trail profile: a card that lands, a follow-up card, a merged-in trunk, what land
// ask refuses, and what moved after the pick.
import { type Case, landCards } from "./land_card_fixture.ts";

const CASES: ReadonlyArray<Case> = [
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
];

landCards(import.meta.filename, CASES);
