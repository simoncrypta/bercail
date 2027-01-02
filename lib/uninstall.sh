#!/usr/bin/env bash
# shellcheck shell=bash

# Compare the target's ancestors, not a name prefix like bercail-other.
_link_in_trees() {
  local target dir
  [[ -e "$1" ]] || return 1
  target="$(realpath "$1" && printf .)" || return 2
  target="${target%$'\n.'}"
  while [[ -n "$target" ]]; do
    for dir in "${@:2}"; do
      [[ "$target" -ef "$dir" ]] && return 0
    done
    target="${target%/*}"
  done
  return 1
}

# Write through a dotfiles link only after jq has read the whole keymap.
_remove_herdr_keys() {
  local keys="$1" tmp
  [[ -e "$keys" || -L "$keys" ]] || return 0
  [[ -f "$keys" ]] || return 1
  tmp="$(mktemp)" || return
  if ! jq -s --arg s "$HERDR_APP_KEYS_SECTION" '
    select(any(.[]; has($s))) | .[] | del(.[$s])' "$keys" >"$tmp"; then
    rm -f "$tmp"
    return 1
  fi
  if [[ -s "$tmp" ]]; then
    info "remove: $HERDR_APP_KEYS_SECTION from $keys"
    replace_config_file "$tmp" "$keys" || { rm -f "$tmp"; return 1; }
  fi
  rm -f "$tmp"
}

# These shell, launcher and hook removals do not depend on the answers.
_remove_integrations() {
  remove_marker_block "$(shell_rc_for bash)" || return
  remove_marker_block "$(shell_rc_for zsh)" || return
  remove_marker_block "$(shell_rc_for fish)" || return

  if [[ -L "$LOCAL_BIN/bercail" ]] && ! _link_in_trees "$LOCAL_BIN/bercail" "$BERCAIL_SHARE_DIR"; then
    info "keeping $LOCAL_BIN/bercail (link not known to point into $BERCAIL_SHARE_DIR)"
  elif [[ -e "$LOCAL_BIN/bercail" ]]; then
    info "remove: $LOCAL_BIN/bercail"
    run rm -f "$LOCAL_BIN/bercail" || return
  fi
  if declare -F remove_desk_restore >/dev/null; then
    remove_desk_restore || return
  fi
  if [[ -e "$LOCAL_BIN/bercail-desk-agent" ]]; then
    info "remove: $LOCAL_BIN/bercail-desk-agent"
    run rm -f "$LOCAL_BIN/bercail-desk-agent" || return
  fi
  if is_bercail_dolt "$LOCAL_BIN/dolt"; then
    info "remove: $LOCAL_BIN/dolt"
    run rm -f "$LOCAL_BIN/dolt" || return
  fi

  if [[ -e "$OMARCHY_POST_UPDATE_HOOK" ]]; then
    info "remove: $OMARCHY_POST_UPDATE_HOOK"
    run rm -f "$OMARCHY_POST_UPDATE_HOOK" || return
  fi
}

uninstall_bercail() {
  local keys="$HERDR_APP_CONFIG_DIR/keys.json" mod keyboard dir
  local herdr=0 bstack=0 skills=0 fcitx=0 keep_dirs=0
  info "uninstalling bercail..."

  # Ask first: even the last no keeps both folders and their backups.
  confirm "Remove ~/.config/bercail (includes config.toml) if you agree to all removals?" || keep_dirs=1
  if confirm "Remove the bercail Herdr layout, mods and keys?"; then
    herdr=1
  else
    keep_dirs=1
    info "keeping: $HERDR_APP_CONFIG_DIR and $WORKTRUNK_CONFIG_DIR/herdr-layout.sh"
  fi
  if declare -F remove_bstack >/dev/null; then
    if confirm "Remove bstack's Pi profile and agent templates (only files bstack manages)?"; then
      bstack=1
    else
      keep_dirs=1
      info "keeping: $BSTACK_PI_DIR and $BSTACK_PI_TEMPLATES"
    fi
  fi
  if confirm "Remove managed skills (~/.agents/skills/handoff, bstack, autopilot, how, why, unslop, desk-restore, unit-testing, describe)?"; then
    skills=1
  else
    keep_dirs=1
    info "keeping: $AGENTS_SKILLS_DIR${PI_SKILLS_DIR:+ and $PI_SKILLS_DIR}"
  fi

  # Older installs wrote this whole file. A customized input-method config is not ours.
  keyboard="$HOME/.config/fcitx5/conf/keyboard.conf"
  if [[ -f "$keyboard" ]] && cmp -s "$keyboard" - <<'EOF'
# Clear spell/hint completion toggles (Ctrl+Alt+H/J) so those chords stay free.
# See: https://github.com/basecamp/omarchy/discussions/1578
Hint Trigger=
One Time Hint Trigger=
EOF
  then
    if confirm "Remove fcitx5 keyboard.conf override?"; then
      fcitx=1
    else
      keep_dirs=1
      info "keeping: $keyboard"
    fi
  fi

  # Even a yes to Herdr removes only our section, never the keymap itself.
  if _link_in_trees "$keys" "$BERCAIL_CONFIG_DIR" "$BERCAIL_SHARE_DIR"; then
    keep_dirs=1
  elif [[ $? == 2 ]]; then
    warn "cannot resolve $keys; keeping both folders to protect the keymap"
    keep_dirs=1
  fi
  if ((keep_dirs)); then
    info "keeping $BERCAIL_CONFIG_DIR and $BERCAIL_SHARE_DIR for backups and linked files"
  fi

  _remove_integrations || return
  if ((herdr)); then
    run rm -f "$HERDR_APP_CONFIG_DIR/${HERDR_APP_LAYOUT:-layouts/bercail.json}" || return
    for mod in "${HERDR_APP_MODS[@]}"; do run rm -rf "$HERDR_APP_CONFIG_DIR/mods/$mod" || return; done
    _remove_herdr_keys "$keys" || { warn "could not remove $HERDR_APP_KEYS_SECTION from $keys"; return 1; }
    run rm -f "$WORKTRUNK_CONFIG_DIR/herdr-layout.sh" || return
    [[ ! -e "$WORKTRUNK_CONFIG_DIR/config.toml" ]] \
      || info "keeping third-party worktrunk config: $WORKTRUNK_CONFIG_DIR/config.toml"
  fi
  if ((bstack)); then remove_bstack || return; fi
  if ((skills)); then remove_managed_skills || return; fi
  if ((fcitx)); then run rm -f "$keyboard" || return; fi

  # Skill removal needs the installed libexec and, for a curl install, the release.
  if ((!keep_dirs)); then
    for dir in "$BERCAIL_CONFIG_DIR" "$BERCAIL_SHARE_DIR"; do
      [[ -d "$dir" ]] || continue
      info "remove: $dir"
      run rm -rf "$dir" || return
    done
  fi

  log "uninstall complete"
}
