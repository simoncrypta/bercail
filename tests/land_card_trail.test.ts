// The land card in a trail repo (step 8): a card that lands, a follow-up card, a merged-in trunk, what land
// ask refuses, and what moved after the pick.
import { type Case, landCards } from "./land_card_fixture.ts";

const CASES: ReadonlyArray<Case> = [
  [
    "a trail card lands one commit: pushed, linked with auto-merge off, merged once at its gates, the desk gone, main synced",
    "lc_trail_plain",
  ],
  [
    "a trail card that stopped leaves its commit on the branch, and the next card's one commit goes on top of it",
    "lc_trail_follow_up",
  ],
  [
    "a trail card commits the desk's merge of the trunk's tip with HEAD then MERGE_HEAD as parents, and shows the hand resolution",
    "lc_trail_merged_in",
  ],
  ["land ask refuses a trail change it cannot land from one card, and says why", "lc_trail_ask_refusals"],
  [
    "HEAD, MERGE_HEAD or the trunk moved after the pick stops a trail card at changed, and nothing is committed",
    "lc_trail_moved",
  ],
];

landCards(import.meta.filename, CASES);
