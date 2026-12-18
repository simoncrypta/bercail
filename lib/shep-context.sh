#!/usr/bin/env bash
# shellcheck shell=bash
# Adapters for Shep's launcher and the routines, todo and land still in Bash.
# The piped installer sources this file before describe and git-backend exist.
_shep_need_policy() {
  declare -F desc_change >/dev/null && return 0
  # shellcheck source=lib/describe.sh
  source "$(dirname "${BASH_SOURCE[0]}")/describe.sh"
}

_shep_context() { run_compiled shep context -- "$@"; }
shep_context_write() { _shep_context start "$1"; }
shep_settings_write() { _shep_context settings "$1" "$BSTACK_PI_BRIDGE_RESERVE"; }
shep_prefs_file() { printf '%s/preferences.md' "$(shep_state_dir)"; }
shep_mistake() { _shep_context mistake "$@"; }
# Issues and night extend the whole scan, not the trail list's deadline.
shep_queue() { _shep_context routine-queue "$SHEP_QUEUE_WAIT" "$@"; }
_shep_desks_json() { _shep_context desks; }
_shep_repo_list() { _shep_context repo-list; }
_shep_bd() { _shep_context bd "$PWD" "${SHEP_BD_WAIT:-2}" "$@"; }
_shep_bd_issue() { _shep_context bd-issue "$1" "$2" "${SHEP_BD_WAIT:-2}" "${SHEP_BD_TRIES:-1}"; }

_shep_hc() { _git_backend_bounded 2 "${HC_BIN:-hc}" "$@" 2>/dev/null </dev/null; }
_shep_job() { _shep_need_policy; _git_backend_bounded 20 run_compiled job "$@"; }
_shep_main_of() {
  local path="$1"
  _shep_need_policy
  [[ -d "$path" ]] || path="${2:-}"
  [[ -d "$path" ]] && git_backend_main "$path" 2>/dev/null
}

_shep_is_trail() { [[ "$1" =~ ^trail:[1-9][0-9]{0,8}$ ]]; }
_shep_job_id_ok() {
  [[ "$1" =~ ^[A-Za-z0-9._-]+$ ]] || _shep_is_trail "$1" && return 0
  _shep_err "issue id '$1' is neither a beads id nor a trail (trail:N)"
  return 1
}
_shep_job_unknown() {
  if _shep_is_trail "$1"; then printf 'Entire has no %s for %s (bercail job show %s --repo %s)' "$1" "$2" "$1" "$2"
  else printf 'bd does not know %s in %s' "$1" "$2"; fi
}
