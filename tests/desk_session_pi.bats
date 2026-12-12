#!/usr/bin/env bats
# The desk's Pi extension: which session is running, so a reboot can resume it.
# The unit half is tests/desk_session_pi.test.ts (vp test). The live half needs the installed Pi.

setup() {
  load test_helper
  isolate
  need node
}

# bats test_tags=live
@test "live: the desk extension records the session in the installed Pi" {
  local pi version
  pi="$(real_pi)"
  [[ -n "$pi" ]] || skip "Pi not found; live proof not run"
  version="$("$pi" --version 2>/dev/null || true)"
  pi_at_least "$version" 1.2 || skip "Pi $version is older than 1.2.0; live proof not run"
  command -v script >/dev/null 2>&1 || fail "script (util-linux) is required for the live proof"
  node "$ROOT/tests/desk_session_pi_live.ts" "$ROOT" "$pi"
}

# Runs PI with ARGS as a headless desk (bercail-desk-agent), with the desk
# extension and the guard where bercail update deploys them, on a scratch agent
# dir that holds personal AGENTS.md and APPEND_SYSTEM.md, in a project with its
# own AGENTS.md.
desk_pi_run() {
  local pi="$1" share="$HOME/.local/share/bercail" profile="$TMPDIR/personal pi" project="$TMPDIR/project"
  shift
  mkdir -p "$profile/extensions" "$project" "$share/pi-extensions" "$share/pi/extensions"
  cp "$ROOT/config/pi/extensions/bercail-desk.ts" "$share/pi-extensions/"
  cp "$ROOT/bstack/pi/extensions/guard.ts" "$share/pi/extensions/"
  cp "$ROOT/tests/desk_session_pi_provider.ts" "$profile/extensions/"
  printf '%s\n' '{"defaultProvider":"fake","defaultModel":"model"}' >"$profile/settings.json"
  printf '%s\n' 'PERSONAL_AGENTS_SENTINEL' >"$profile/AGENTS.md"
  printf '%s\n' 'PERSONAL_APPEND_SENTINEL' >"$profile/APPEND_SYSTEM.md"
  printf '%s\n' 'PROJECT_AGENTS_SENTINEL' >"$project/AGENTS.md"

  cd "$project" || fail "no project folder"
  run env -u HC_TERMINAL_ID -u PI_CODING_AGENT_SESSION_DIR PI_CODING_AGENT_DIR="$profile" \
    "$ROOT/bin/bercail-desk-agent" "$pi" --offline --no-tools --no-mcp \
    --session-dir "$TMPDIR/sessions" -p "$@" </dev/null
}

# The live half's desk gets past the desk agent's gate, which refuses a Pi
# without the guard: CI has no Pi to run that proof.
@test "the first-prompt proof's desk starts Pi with the guard" {
  printf '#!/bin/sh\nprintf "%%s\\n" "$@" >"%s"\necho OK\n' "$BATS_TEST_TMPDIR/argv" >"$BATS_TEST_TMPDIR/bin/pi"
  chmod +x "$BATS_TEST_TMPDIR/bin/pi"
  desk_pi_run "$BATS_TEST_TMPDIR/bin/pi" ping
  [[ "$status" == 0 && "$output" == OK ]] || fail "the desk did not start Pi: $output"
  grep -qx "$HOME/.local/share/bercail/pi/extensions/guard.ts" "$BATS_TEST_TMPDIR/argv" || fail "Pi without the guard: $(cat "$BATS_TEST_TMPDIR/argv")"
}

# The first system prompt of the desk_pi_run of the installed Pi with ARGS. Sets $prompt.
desk_first_prompt() {
  local pi version
  pi="$(real_pi)"
  [[ -n "$pi" ]] || skip "Pi not found; live proof not run"
  version="$("$pi" --version 2>/dev/null || true)"
  pi_at_least "$version" 1.5 || skip "Pi $version is older than 1.5.0; live proof not run"
  desk_pi_run "$pi" "$@"
  [[ "$status" == 0 && "$output" == OK ]] || fail "Pi with its configured model: $output"
  prompt="$(jq -c 'first(select(.message.role == "system") | .message)' "$TMPDIR/sessions/"*.jsonl)"
  [[ "$prompt" == *PROJECT_AGENTS_SENTINEL* ]] || fail "the first prompt lost the project's AGENTS.md"
  [[ "$prompt" != *PERSONAL_AGENTS_SENTINEL* && "$prompt" != *PERSONAL_APPEND_SENTINEL* ]] ||
    fail "the first prompt contains personal instructions"
}

# bats test_tags=live
@test "live: the desk's first Pi prompt keeps project instructions but not personal ones" {
  local prompt
  desk_first_prompt -- 'What does --append-system-prompt do?'
}

# bats test_tags=live
@test "live: the desk's first Pi prompt keeps the command's own --append-system-prompt" {
  local prompt
  printf '%s\n' 'COMMAND_APPEND_SENTINEL' >"$TMPDIR/append.md"
  desk_first_prompt --append-system-prompt "$TMPDIR/append.md" ping
  [[ "$prompt" == *COMMAND_APPEND_SENTINEL* ]] || fail "the first prompt lost the command's --append-system-prompt"
}
