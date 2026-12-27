#!/usr/bin/env bash
# shellcheck shell=bash
# With no slot go straight to heavy, which diagnoses a missing runtime.
# A failed probe must stop here, not restart the script in a loop.
slot_held() {
  local rc=0
  [[ -n "${BERCAIL_TEST_SLOT:-}" ]] || return 1
  [[ "$BERCAIL_TEST_SLOT" != none ]] || return 0
  node "$(dirname "${BASH_SOURCE[0]}")/../tests/slots.ts" held || rc=$?
  ((rc != 3)) || return 1
  ((rc == 0)) || exit "$rc"
}

# Replace this process so the pid the caller can signal is the one in the slot.
slot_enter() {
  local root
  slot_held && return
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  exec bash "$root/bin/bercail" heavy --name "$1" -- bash "$root/$1" "${@:2}"
}
