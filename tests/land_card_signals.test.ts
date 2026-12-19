// The land card's words, and a worker that is signaled, killed or cannot lock
// before the trunk push (new with the port).
import { type Case, landCards } from "./land_card_fixture.ts";

const CASES: ReadonlyArray<Case> = [
  ["land run's words and a card it cannot claim, word for word, with no log", "lc_run_words"],
  // lib/land.sh's land ask has no --tag, so its usage differs.
  ["land ask's words and refusals, word for word, with their status and no card", "lc_ask_words", "compiled"],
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
];

landCards(import.meta.filename, CASES);
