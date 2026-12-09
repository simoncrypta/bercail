#!/usr/bin/env bats
# bercail desk prompt / desk answer: Shep, for the person, reads the confirm a
# desk's guard is waiting on and answers it through a file the guard reads,
# never by typing into the desk. The live proof runs a real Pi desk;
# tests/desk_answer.test.ts holds the unit cases.

setup() {
  load test_helper
  isolate
  need_compiled
  need git
}

# bats test_tags=live
@test "live: a real Pi desk pushes its own branch unasked, and takes a No then a Yes from desk answer" {
  local pi
  pi="${PI_GUARD_BIN:-}"
  [[ -n "$pi" ]] || pi="$(real_pi)"
  [[ -n "$pi" ]] || skip "Pi not found; desk-answer live proof not run"
  node "$ROOT/tests/pi_desk_answer_live.ts" "$ROOT" "$pi"
}
