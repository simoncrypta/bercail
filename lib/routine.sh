#!/usr/bin/env bash
# shellcheck shell=bash
# These usage errors take precedence even when the compiled program is
# missing. Older launchers also pass enable and disable through here.
_check_routine_args() {
  case "${1:-}" in
    list | show | ask | pause | resume | enable | disable) return 0 ;;
    run) [[ $# == 2 || ($# == 3 && "$3" == --dry-run) ]] && return 0 ;;
    tick | loop | start) [[ $# == 1 ]] && return 0 ;;
  esac
  usage "error: usage: bercail routine list [--json] | show <name> [--run <id>] | run <name> [--dry-run] | pause <name> | resume <name> | enable <name> [--at <when> [--command <json>]] [--dry-run] | disable <name> [--dry-run] | ask <name> [<request>] (else on stdin) | ask --setting <row> -- <request> | tick | loop | start"
}

# An update can publish lib/ before bin/bercail, or the other way round.
# Both launchers source this file: the pinned lib owns its compiled argv.
cmd_routine() {
  local lib="${BASH_SOURCE[0]%/*}/routine"
  _check_routine_args "$@"
  # Only the loop reads Herdr's token. Neither scheduler may export it to a run.
  if [[ "${1:-}" == loop || "${1:-}" == tick ]]; then
    local +x token="${OSC7577_TOKEN:-}"
    unset OSC7577_TOKEN
  fi
  # Signals to the launcher must reach the loop or the owner of a query.
  if [[ "${1:-}" == loop ]]; then
    exec_compiled routine -- "$lib" "$@" <<<"$token"
  else
    exec_compiled routine -- "$lib" "$@"
  fi
}

# A missing compiled bercail says so, but never stops the update.
routine_restart_loop() { run_compiled routine restart || true; }
