#!/usr/bin/env bats
# The beads actor on a live Pi: a bd comment run by Pi's bash carries the role
# that wrote it. The unit half is tests/actor_pi.test.ts (vp test).

setup() {
  load test_helper
  isolate
}

# bats test_tags=live
@test "live: a desk's, Shep's and a background Shep's bd comment carry their actor in the installed Pi" {
  local pi env want
  pi="$(HOME="$TEST_REAL_HOME" PATH="$TEST_REAL_PATH" real_pi)"
  [[ -n "$pi" ]] || skip "Pi not found; live proof not run"
  # bd: logs the author it would record.
  mkdir -p "$BATS_TEST_TMPDIR/fake"
  printf '#!/bin/sh\nprintf "%%s\\n" "$BEADS_ACTOR" >>"%s"\n' "$BATS_TEST_TMPDIR/bd.log" >"$BATS_TEST_TMPDIR/fake/bd"
  chmod +x "$BATS_TEST_TMPDIR/fake/bd"
  for env in "HC_TERMINAL_ID=t9" "BERCAIL_ROLE=shep HC_TERMINAL_ID=t1" "BERCAIL_ROLE=shep-bg HC_TERMINAL_ID=t7"; do
    # shellcheck disable=SC2086 # each env is its words
    env -u BERCAIL_ROLE -u HC_TERMINAL_ID BEADS_ACTOR=Simon $env PATH="$BATS_TEST_TMPDIR/fake:$PATH" PI_OFFLINE=1 PI_GUARD_COMMANDS='["bd comment x-1 report"]' \
      "$pi" --offline --no-extensions --no-skills --no-prompt-templates --no-context-files --no-mcp --no-session \
      -e "$ROOT/bstack/pi/extensions/actor.ts" -e "$ROOT/tests/pi_guard_provider.ts" --model fake-guard/model -p go \
      >"$BATS_TEST_TMPDIR/pi.out" 2>&1 || fail "pi with $env: $(cat "$BATS_TEST_TMPDIR/pi.out")"
  done
  want=$'desk t9\nshep\nshep-bg t7'
  [[ "$(cat "$BATS_TEST_TMPDIR/bd.log")" == "$want" ]] || fail "authors: $(cat "$BATS_TEST_TMPDIR/bd.log"); pi said: $(cat "$BATS_TEST_TMPDIR/pi.out")"
}
