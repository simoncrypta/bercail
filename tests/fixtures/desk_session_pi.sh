#!/usr/bin/env bash
# The same headless desk for the first-prompt proof and its offline argv check.
set -euo pipefail
pi="$1" share="$HOME/.local/share/bercail" profile="$TMPDIR/personal pi" project="$TMPDIR/project"
shift
mkdir -p "$profile/extensions" "$project" "$share/pi-extensions" "$share/pi/extensions"
cp "$ROOT/config/pi/extensions/bercail-desk.ts" "$share/pi-extensions/"
cp "$ROOT/bstack/pi/extensions/guard.ts" "$share/pi/extensions/"
cp "$ROOT/tests/desk_session_pi_provider.ts" "$profile/extensions/"
printf '%s\n' '{"defaultProvider":"fake","defaultModel":"model"}' >"$profile/settings.json"
printf '%s\n' 'PERSONAL_AGENTS_SENTINEL' >"$profile/AGENTS.md"
printf '%s\n' 'PERSONAL_APPEND_SENTINEL' >"$profile/APPEND_SYSTEM.md"
printf '%s\n' 'PROJECT_AGENTS_SENTINEL' >"$project/AGENTS.md"

cd "$project"
exec env -u HC_TERMINAL_ID -u PI_CODING_AGENT_SESSION_DIR PI_CODING_AGENT_DIR="$profile" \
  "$ROOT/bin/bercail-desk-agent" "$pi" --offline --no-tools --no-mcp \
  --session-dir "$TMPDIR/sessions" -p "$@" </dev/null
