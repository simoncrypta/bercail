#!/usr/bin/env bats

setup() {
  load test_helper
  isolate
  load statechart.bash
  statechart_setup
}

# --- the Shep inbox spec, on the real tla-ts -----------------------------------

@test "check.sh on tla-ts: the Shep inbox's verdicts hold, and it writes the chart and graph the repo keeps" {
  local env="$TEST_REAL_HOME/.local/share/bercail/statechart.env" tree="$BATS_TEST_TMPDIR/tree"
  export TLA_TS="${TLA_TS:-$(sed -n 's/^TLA_TS=//p' "$env" 2>/dev/null)}"
  [[ -r "$TLA_TS" ]] || unavailable "no tla-ts: set [bstack] statechart = true, or TLA_TS (CI installs it from lib/statechart)"
  need node
  unset TLA2TOOLS JAVA
  mkdir -p "$tree/tests/statechart" "$tree/skills"
  cp -R "$ROOT/tests/statechart/shep-inbox" "$tree/tests/statechart/"
  cp -R "$ROOT/skills/statechart" "$tree/skills/"
  PATH="$BIN:$PATH" run "$tree/tests/statechart/shep-inbox/check.sh"
  [[ "$status" -eq 0 ]] || fail "$output"
  diff -r "$ROOT/tests/statechart/shep-inbox" "$tree/tests/statechart/shep-inbox" || fail "check.sh changed what the repo keeps: rerun it"
}
