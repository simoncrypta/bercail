#!/usr/bin/env bash
# shellcheck shell=bash
# Desks come back after a reboot. A lost hc terminal keeps its address and labels
# but gets a bare shell; bercail-desk-agent leaves a record per terminal saying
# which session ran there, and bercail desk restore (src/commands/desk.ts)
# resumes it in place. What stays here: whether the core resumes desks itself,
# desk agent, and the install part.
#
# Record: desk-sessions/<address>.json {address, session, cwd, harness, pi, issue,
# issue_title, space, role, args, pid}. Its mtime is a heartbeat while the agent lives.
# A live Pi also writes $XDG_RUNTIME_DIR/bercail/open-sessions/<pid>.json
# {pid, start_ticks, sessions} so an idle agent (hc records {}) is not started twice.

# shellcheck source=lib/git-backend.sh
source "$(dirname "${BASH_SOURCE[0]}")/git-backend.sh"
# shellcheck source=lib/deps.sh
source "$(dirname "${BASH_SOURCE[0]}")/deps.sh"

# The first herdr-core that resumes a kept program by itself, here through the
# wrapper's OSC 7577 report: with an older one, desks come back only by hand.
DESK_HERDR_RESUME_MIN=0.1.23

_desk_hc() { "${HC_BIN:-hc}" "$@"; }

# Whether the running core, here or on MACHINE, resumes kept programs itself:
# yes, no, or nothing when it cannot be told. hc server status names this
# core's version, which may be older than this hc's; hc machine ls the one
# MACHINE's core said when it connected.
_desk_core_resumes() {
  local v
  if [[ -n "${1:-}" ]]; then
    v="$(_desk_hc machine ls --json 2>/dev/null </dev/null | jq -r --arg m "$1" \
      '.machines[]? | select(.name == $m and .state == "connected") | .version // empty' 2>/dev/null)" || return 0
  else
    v="$(_desk_hc server status --json 2>/dev/null </dev/null | jq -r '.version // empty' 2>/dev/null)" || return 0
  fi
  v="$(parse_version "$v")" || return 0
  if version_at_least "$v" "$DESK_HERDR_RESUME_MIN"; then printf yes; else printf no; fi
}

# bercail desk agent: a desk's program, picked on the desk's machine, for the
# desk mod: bercail-desk-agent, else plain Pi.
_desk_agent() {
  local agent="$LOCAL_BIN/bercail-desk-agent"
  [[ -f "$agent" && -x "$agent" ]] || agent=pi
  exec "$agent"
}

cmd_desk() {
  [[ "${1:-}" == agent ]] || usage "error: usage: bercail desk restore [--dry-run] | desk agent | desk restart DESK | desk model DESK PROVIDER/MODEL[:thinking] | desk prompt DESK | desk answer DESK yes|no --prompt ID [--reason TEXT] [--dry-run]"
  (($# == 1)) || usage "error: usage: bercail desk agent"
  _desk_agent
}

# --- install ---

# The boot restore Herdr's own resume replaced (herdr-core 0.1.23): Omarchy's
# post-boot hook or the systemd user unit, and the hook's staged copy. An update
# and uninstall remove what an older bercail installed.
DESK_RESTORE_UNIT="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/bercail-desk-restore.service"

remove_desk_restore() {
  local staged="${BERCAIL_SHARE_DIR}/omarchy/bercail-desk-restore.hook"
  if [[ -e "$OMARCHY_POST_BOOT_HOOK" ]]; then
    info "remove: $OMARCHY_POST_BOOT_HOOK"
    run rm -f "$OMARCHY_POST_BOOT_HOOK"
  fi
  [[ ! -e "$staged" ]] || run rm -f "$staged"
  if [[ -e "$DESK_RESTORE_UNIT" ]]; then
    info "remove: $DESK_RESTORE_UNIT"
    run systemctl --user disable bercail-desk-restore.service || true
    run rm -f "$DESK_RESTORE_UNIT"
  fi
}
