# shellcheck shell=bash

# Stub bd: knows $BD_KNOWN ids, logs comments, reports $BD_BEADS_DIR.
# $BD_BUSY counts down the reads refused by the maintenance gate.

_bd_stub() {
  mkdir -p "$BATS_TEST_TMPDIR/bdbin"
  cat >"$BATS_TEST_TMPDIR/bdbin/bd" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >>"${BD_CALLS:-/dev/null}"
if [[ -s "${BD_BUSY:-}" ]] && (( $(cat "$BD_BUSY") > 0 )); then
  [[ "$1" == comment || "${BEADS_GATE_WAIT_TIMEOUT:-}" == 500ms ]] || exit 124
  echo $(( $(cat "$BD_BUSY") - 1 )) >"$BD_BUSY"
  busy='a maintenance operation is running on this workspace; retry when it completes: workspacegate: held by another bd process: workspace gate busy'
  if [[ -n "${BD_BUSY_STDERR:-}" ]]; then echo "Error: $busy" >&2; else jq -nc --arg e "$busy" '{error:$e}'; fi
  exit 1
fi
[[ -z "${BD_FAIL:-}" ]] || { echo "$BD_FAIL" >&2; exit 1; }
case "$1" in
  show)
    [[ " ${BD_KNOWN:-} " == *" $2 "* ]] || { echo '{"error":"no issues found matching the provided IDs"}'; echo "Issue $2 not found" >&2; exit 1; }
    if [[ -n "${BD_TITLE:-}" ]]; then
      jq -nc --arg id "$2" --arg title "$BD_TITLE" '[{id:$id, title:$title}]'
    else
      jq -nc --arg id "$2" '[{id:$id}]'
    fi
    ;;
  comment)
    [[ "${3:-}" == --stdin ]] || exit 3
    printf '%s\t%s\n' "$2" "$(cat)" >>"${BD_COMMENTS:?}"
    ;;
  context)
    printf '{"beads_dir":"%s"}\n' "${BD_BEADS_DIR:-$PWD/.beads}"
    ;;
  *) exit 2 ;;
esac
STUB
  chmod +x "$BATS_TEST_TMPDIR/bdbin/bd"
  export HANDOFF_BD_BIN="$BATS_TEST_TMPDIR/bdbin/bd"
  # The handoff comment asks for the repo policy. Never run the installed bercail.
  export BERCAIL_BIN="$BATS_TEST_TMPDIR/no-bercail"
  export BD_KNOWN="$ISSUE"
  export BD_COMMENTS="$BATS_TEST_TMPDIR/bd-comments"
  : >"$BD_COMMENTS"
}

# Lead profile so a Pi stage can build argv. The binary is missing until a test overrides it.

_pi_ready() {
  local profile="$BATS_TEST_TMPDIR/pi-profile" guard="$BATS_TEST_TMPDIR/pi-profile/extensions/guard.ts"
  mkdir -p "$profile/extensions" "$profile/agents" "$BATS_TEST_TMPDIR/bin"
  cp "$ROOT/bstack/pi/extensions/provider-error.ts" "$profile/extensions/"
  printf '// guard\n' >"$guard"
  jq -n --arg guard "$guard" --arg model "claude-bridge/lead-model:high" \
    '["pi","--model",$model,"-e","npm:pi-claude-bridge@0.12.0","-e",$guard]' >"$profile/lead.json"
  export HANDOFF_PI_PROFILE="$profile"
  export HANDOFF_PI_BIN="$BATS_TEST_TMPDIR/bin/pi-missing"
}

_start_fixture() {
  local wt="$1"
  mkdir -p "$wt"
  _bd_stub
  _pi_ready
  unset BD_BEADS_DIR
}

# A headless run whose agent writes $2 as its result.

_run_with_agent_result() {
  local wt="$1" result="$2" stub="$BATS_TEST_TMPDIR/bin/pi-verify"
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  _start_fixture "$wt"
  cat >"$stub" <<STUB
#!/usr/bin/env bash
printf '%s\n' '$result' >"\$BERCAIL_RESULT_PATH"
STUB
  chmod +x "$stub"
  HANDOFF_PI_BIN="$stub" "$ROOT/skills/handoff/scripts/handoff-spawn" --stage bstack --issue "$ISSUE" --worktree "$wt" >/dev/null
}
