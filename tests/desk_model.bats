#!/usr/bin/env bats
# bercail desk model: Shep, for the person, switches a live desk's model through
# the desk's Pi extension, never through chat. The live proof runs the installed
# Pi with a fake provider; tests/desk_model.test.ts holds the unit cases.

setup() {
  load test_helper
  isolate
  need_compiled
}

# bats test_tags=live
@test "live: the installed Pi switches a desk's model from the CLI and back, and chat text does not" {
  local pi version
  pi="$(real_pi)"
  [[ -n "$pi" ]] || skip "Pi not found; live proof not run"
  version="$("$pi" --version 2>/dev/null || true)"
  pi_at_least "$version" 1.2 || skip "Pi $version is older than 1.2.0; live proof not run"
  need script
  node "$ROOT/tests/desk_model_pi_live.ts" "$ROOT" "$pi"
}
