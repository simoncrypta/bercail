#!/usr/bin/env bash
# shellcheck shell=bash
# Desks come back after a reboot. A lost hc terminal keeps its address and labels
# but gets a bare shell; bercail-desk-agent leaves a record per terminal saying
# which session ran there, and bercail desk restore (src/commands/desk.ts)
# resumes it in place. What stays here: the resume flags and Pi the desk agent
# and the cleanup routine use, desk agent, and the install part.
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

_desk_sessions_dir() {
  printf '%s/bercail/desk-sessions' "${XDG_STATE_HOME:-$HOME/.local/state}"
}

# The transcript Pi wrote RECORD's session to, while it is there. Pi records it
# absolute; a relative one would be read from the wrong folder, so it does not count.
desk_session_file() {
  local file
  file="$(jq -r '.session_file // ""' <<<"$1")"
  [[ "$file" == /* && -f "$file" ]] && printf '%s' "$file"
}

# The flags, as a JSON array, a resume of RECORD gives Pi, its session first:
# the resume line, and bercail-desk-agent --resume when Herdr resumes the desk.
# A written transcript reopens by its path: --session-id looks only in the
# folder's sessions, and opens a new empty transcript under the same id for one
# Pi wrote elsewhere (pi --session /other/file.jsonl). A session never written
# (Pi writes it at its first message) takes --session-id, which creates it.
# Never an API key: the line goes to hc and Herdr's argv. Its twin is resumeArgs
# in src/desk/resume.ts, which desk restore and restart type.
desk_resume_args() {
  local record="$1" args lead bridge file session
  args="$(jq -c '.args // []' <<<"$record")"
  lead="$BERCAIL_SHARE_DIR/pi/lead.json"
  # Old plain-Pi records have no managed profile. Resume them on today's lead,
  # but keep a guarded lead or read-only reviewer as it was recorded, bar the bridge.
  if ! jq -e 'any(.[]; test("(^|/)(guard|review)\\.ts$"))' <<<"$args" >/dev/null; then
    [[ -r "$lead" ]] || { die "$lead is missing; run bercail update"; return 1; }
    args="$(jq -c --slurpfile lead "$lead" '
      . as $saved | $lead[0][1:] | if any($saved[]; . == "--model" or startswith("--model=")) then
        index("--model") as $i | if $i == null then . else .[:$i] + .[$i + 2:] end
      else . end | . + $saved' <<<"$args")" || return 1
  fi
  # The bridge the desk started on may be an older pin. Desks resumed together on
  # two pins reinstall it over each other in Pi's one npm prefix, and a Pi that
  # loads mid-install mixes the versions' files. Take today's.
  bridge="$(jq -r 'first(.[] | select(startswith("npm:pi-claude-bridge@"))) // empty' "$lead" 2>/dev/null)" || true
  if [[ -n "$bridge" ]]; then
    args="$(jq -c --arg bridge "$bridge" '. as $a | [range(length) as $i | $a[$i]
      | if $i > 0 and ($a[$i - 1] | IN("-e", "--extension")) and startswith("npm:pi-claude-bridge@")
        then $bridge else . end]' <<<"$args")" || return 1
  fi
  if jq -e 'any(.[]; . == "--api-key" or startswith("--api-key="))' <<<"$args" >/dev/null; then
    die "its flags hold an API key, which a resume would pass on; start it by hand"
    return 1
  fi
  session="$(jq -r .session <<<"$record")"
  if file="$(desk_session_file "$record")"; then
    # A reused path must not attach this desk's issue and role to another session.
    if ! head -n 1 -- "$file" 2>/dev/null \
      | jq -e --arg s "$session" '.type == "session" and .id == $s' >/dev/null 2>&1; then
      die "recorded transcript is not session $session: $file"
      return 1
    fi
    args="$(jq -c --arg f "$file" '["--session", $f] + .' <<<"$args")"
  else
    args="$(jq -c --arg s "$session" '["--session-id", $s] + .' <<<"$args")"
  fi
  printf '%s' "$args"
}

# Why the pi at $2 cannot run a desk's lead in folder $1, or nothing: it must be
# a file that runs and says, for --version, at least lib/deps.json's minimum. An
# older Pi lacks flags the resume line passes (--session-id) and the bridge's
# API. Asked in the desk's folder, where the resume line runs it: a shim (mise)
# picks its Pi by folder. Pi 0.75 prints its version on stderr.
_desk_pi_unfit() {
  local cwd="$1" pi="$2" out status=0
  [[ -f "$pi" && -x "$pi" ]] || { printf 'is gone'; return 0; }
  out="$(cd "$cwd" 2>/dev/null && _git_backend_bounded 10 "$pi" --version </dev/null 2>&1)" || status=$?
  _desk_pi_version_unfit "$status" "$out"
}

# Why a Pi whose --version exited $1 and printed $2 cannot run a desk's lead, or
# nothing.
_desk_pi_version_unfit() {
  local v min
  [[ "$1" == 0 ]] || { printf 'fails on --version'; return 0; }
  min="$(dep_min pi)"
  v="$(parse_version "$2")" || { printf 'gives no version for --version'; return 0; }
  version_at_least "$v" "$min" || printf 'is Pi %s, older than the %s bercail needs' "$v" "$min"
}

# Sets DESK_PI, the pi a desk in folder CWD starts on: WANT, the one it ran,
# when it can run the lead, else the first pi on bercail's own PATH, made
# absolute because the resume line runs from CWD, with DESK_PI_NOTE saying why.
# Fails, DESK_PI_NOTE saying why, when neither can. NONE: why there is no WANT.
# Its twin, piPick in src/desk/resume.ts, is held to it by tests/desk_restart.test.ts.
# shellcheck disable=SC2034 # DESK_PI and DESK_PI_NOTE are bin/bercail-desk-agent's
_desk_pi_pick() {
  local cwd="$1" want="$2" why="${3:-its record names no pi}" own own_why
  DESK_PI="$want" DESK_PI_NOTE=""
  if [[ -n "$want" ]]; then
    why="$(_desk_pi_unfit "$cwd" "$want")"
    [[ -n "$why" ]] || return 0
    why="its pi $want $why"
  fi
  own="$(type -P pi)" || own=""
  [[ -z "$own" || "$own" == /* ]] || own="$PWD/$own"
  if [[ -z "$own" ]]; then
    own_why="bercail's PATH finds no pi"
  elif [[ "$own" == "$want" ]]; then
    own_why="it is the first pi on bercail's PATH too"
  else
    own_why="$(_desk_pi_unfit "$cwd" "$own")"
    if [[ -z "$own_why" ]]; then
      DESK_PI="$own" DESK_PI_NOTE="$why; starting $own instead"
      return 0
    fi
    own_why="bercail's pi $own $own_why"
  fi
  DESK_PI_NOTE="$why, and $own_why; put Pi $(dep_min pi) or newer first on PATH (bercail bstack setup installs it)"
  return 1
}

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
