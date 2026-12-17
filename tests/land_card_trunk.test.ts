// The land card's trunk lock and push helpers, a git commit that fails, a ledger
// or guard that refuses, the log, and a Ctrl-C to land ask (new with the port).
import { type Case, landCards } from "./land_card_fixture.ts";

const CASES: ReadonlyArray<Case> = [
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
];

landCards(import.meta.filename, CASES);
