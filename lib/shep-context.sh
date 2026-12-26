#!/usr/bin/env bash
# shellcheck shell=bash
# Adapters for Shep's launcher and the routines, todo and land still in Bash.
# The piped installer can source this file before git-backend exists.
_shep_need_git_backend() {
  declare -F git_backend_main >/dev/null && return 0
  # shellcheck source=lib/git-backend.sh
  source "$(dirname "${BASH_SOURCE[0]}")/git-backend.sh"
}

_shep_context() { run_compiled shep context -- "$@"; }
_shep_desks_json() { _shep_context desks; }
_shep_bd() { _shep_context bd "$PWD" "${SHEP_BD_WAIT:-10}" "$@"; }
_shep_bd_issue() { _shep_context bd-issue "$1" "$2" "${SHEP_BD_WAIT:-10}" "${SHEP_BD_TRIES:-10}"; }

_shep_hc() { _git_backend_bounded 2 "${HC_BIN:-hc}" "$@" 2>/dev/null </dev/null; }
_shep_job() { _shep_need_git_backend; _git_backend_bounded 20 run_compiled job "$@"; }
_shep_main_of() {
  local path="$1"
  _shep_need_git_backend
  [[ -d "$path" ]] || path="${2:-}"
  [[ -d "$path" ]] && git_backend_main "$path" 2>/dev/null
}

_shep_is_trail() { [[ "$1" =~ ^trail:[1-9][0-9]{0,8}$ ]]; }
