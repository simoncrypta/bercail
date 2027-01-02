#!/usr/bin/env bash
# shellcheck shell=bash

# Older launchers call help_commands or help_command while an update replaces
# bin/bercail and lib/ separately. The pinned lib knows its own compiled argv.
help_commands() { compiled_help; }
# The old gate rewrites a nonzero return to 1. Keep the renderer’s exit 2.
help_command() { compiled_help "$@" || exit $?; }
compiled_help() {
  local build=unknown
  case "${1:-}" in ''|-h|--help|--) build="$(bercail_build_id)" ;; esac
  # Keep just the first line of common.sh's missing-binary diagnosis, but
  # pass other stderr through (Node can warn before a usage error).
  { BERCAIL_BUILD_ID="$build" run_compiled help "$@" 2>&1 >&3 |
    awk '!missing; /^error: bercail help needs the compiled bercail,/ { missing=1 }' >&2; } 3>&1
}

# The bootstrap installer must work even in a source archive without Node.
show_help() {
  if ! declare -F parse_install_args >/dev/null; then
    compiled_help "$@"
    return
  fi
  cat <<'EOF'
Install (recommended: mise + packslip, signed release):
  mise use -g packslip:github.com/simoncrypta/bercail && bercail install
  packslip install github.com/simoncrypta/bercail && bercail install   (no mise)

Install (curl, still supported):
  Each download gets its own folder. ~/.local/share/bercail/release links to the current one.
  curl -fsSL https://bercail.dev/install.sh | bash
  curl -fsSL https://bercail.dev/install.sh | bash -s -- --yes
  curl -fsSL https://raw.githubusercontent.com/simoncrypta/bercail/master/install.sh | BERCAIL_REF=master bash
                 (unreleased trunk; BERCAIL_REF takes a tag, branch, or sha, for bercail update too)

install.sh options:
  -h, --help   Show this help
  -y, --yes    Non-interactive (existing/default config)
  --client MACHINE
               Only the Herdr app half (CLI, layout, mods, keys) and [herdr] backend =
               MACHINE, its name in hc machine ls; later updates stay client-only

Install order:
  With mise, the compiled bercail installs lib/deps.json's tools, asking first
  (--yes asks none): mise for each, herdr.dev's installer for the Herdr app
  (which brings hc), git from the system. A tool you decline stays declined.
  Without mise, or a curl install without node, bash does it:
  The Herdr app (herdr-app, with herdr-core hc): herdr.dev's installer if missing
  mise first (install and upgrade worktrunk, beads (bd), fzf, jq, tuicr)
  PATH: mise shims, then ~/.local/bin, then brew (macOS Homebrew stays reachable)
  Fish: conf.d/bercail.fish sets up PATH only. Shell helpers need Bash or Zsh.
  then omarchy pkg add on Omarchy, then brew / apt / pacman / upstream

  Linux x86-64 with glibc 2.36+: install and update require Git >=2.46.0
  and enclos 0.1.0. A missing enclos installs from a SHA-256 pinned archive.
  Move a conflicting enclos aside first. Client installs skip it.

  Herdr: deploy the layout and mods, then merge the keys. Check each mod
  with a private hc that cannot start a core. A dry run skips the checks.

  [beads] dolt = true: install a missing dolt via mise on install, update or
  reconfigure. This never switches a repo. See docs/install.md for the move.

Uninstall:
  Choose what to remove first. A no keeps that group. Any no, or a Herdr
  keys.json that points inside ~/.config/bercail/ or ~/.local/share/bercail/,
  keeps both folders. Check your own links between groups before removing files.

Ubuntu / Debian:
  Uses apt for git, fzf, jq, curl when mise is unavailable
  Downloads worktrunk, beads and tuicr from upstream when needed

macOS:
  Brings its own bash 4.4+ (/bin/bash is 3.2) in ~/.local/share/bercail/bash

bstack (Pi, bring your own Claude and ChatGPT subscriptions):
  Pi >=1.5.1 with pi-claude-bridge@0.13.4. Claude uses claude auth login; GPT
  uses /login openai in pi. Run bercail bstack setup after installation.
  [models] takes ordered lists for shep, discuss, background, lead, autopilot,
  builder, builder_small, judge and web_reader.
  Run bercail reconfigure after editing them; see bercail bstack status.
EOF
}

show_summary() {
  log ""
  log "bercail installed (v${BERCAIL_VERSION})"
  log ""
  log "bstack: log in to Claude and ChatGPT with bercail bstack setup"
  log "Desk agent: pi (handoff stages: bstack, autopilot)"
  log "Review command: $(read_layout_review 2>/dev/null || echo tuicr)"
  log "Config: ${BERCAIL_USER_CONFIG}"
  log "Skills: ${AGENTS_SKILLS_DIR}/{handoff,bstack,autopilot,how,why,unslop,desk-restore,unit-testing,describe}"
  log ""
  if [[ "$(detect_shell_name)" == fish ]]; then
    log "Fish: open a new shell to use bercail. The dev shortcut needs Bash or Zsh."
  else
    log "Try: dev"
  fi
  log "Help: bercail help"
  log ""
}

# $1: installed or updated.
show_client_summary() {
  log ""
  log "bercail client $1 (v${BERCAIL_VERSION})"
  log ""
  log "Backend: $(toml_value "$BERCAIL_USER_CONFIG" herdr backend "" 2>/dev/null || true) ([herdr] backend in ${BERCAIL_USER_CONFIG})"
  log "Herdr app: the bercail layout, its mods and keys in ${HERDR_APP_CONFIG_DIR}"
  log ""
  log "Check: bercail doctor"
  log ""
}
