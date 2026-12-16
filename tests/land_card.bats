#!/usr/bin/env bats
# The same pick as tests/land_card.test.ts, through bin/bercail instead of
# the fixture's land command. The worker must start through bin/bercail too.

setup() {
  load test_helper
  load land_card
  land_tools
  isolate
  land_setup
  load land_card_cases
}

@test "one pick lands it: one commit on the trunk, the job closed, the desk and worktree gone, main synced, one event" {
  lc_one_pick
}

@test "land ask refuses the main checkout with its one line, and puts up no card" {
  local out rc=0
  out="$("$BERCAIL" land ask "$MAIN" 2>&1)" || rc=$?
  [[ "$rc" == 1 && "$out" == "bercail land: $MAIN is the repo's main checkout: land a desk's own worktree" ]] \
    || fail "exited $rc: $out"
  [[ "$(question json | jq '.questions | length')" == 0 ]] || fail "a refusal put up a card"
}
