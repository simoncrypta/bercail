#!/usr/bin/env bats
# What the user-facing docs offer a new user.

setup() {
  load test_helper
  isolate
}

@test "the docs, site, skills and help offer no retired way to set up Shep" {
  # Shep was once a Grok Bot template (x.ai/bot) with optional OpenClaw
  # onboarding; both are gone. docs/plans/ keeps that history.
  run grep -rniE --exclude-dir=plans 'x\.ai/bot|grok bot|openclaw' \
    "$ROOT"/README.md "$ROOT"/docs "$ROOT"/site/src "$ROOT"/skills "$ROOT"/shep \
    "$ROOT"/config "$ROOT"/bercail "$ROOT"/bstack "$ROOT"/install.sh "$ROOT"/lib/help.sh
  # 1 is no match; 2 is a path that moved, which would hide a match.
  [[ "$status" -eq 1 ]] || fail "status $status: $output"
}
