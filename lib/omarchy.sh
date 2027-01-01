#!/usr/bin/env bash
# shellcheck shell=bash

# An older CLI can answer version and --help without knowing this install step.
_omarchy_ready() {
  run_compiled install omarchy probe </dev/null >/dev/null 2>&1 && return 0
  warn "skipping $1: the compiled bercail is unavailable; run bercail update from a built clone or release"
  return 1
}

_omarchy_install() {
  [[ "$DRY_RUN" -ne 1 ]] || set -- "$@" --dry-run
  run_compiled install omarchy "$@"
}

sync_omarchy_default_agent() {
  is_omarchy || return 0
  _omarchy_ready 'omarchy default agent' || return 0
  local -a args=()
  [[ "$RECONFIGURE" -ne 1 ]] || args+=(--reconfigure)
  _omarchy_install agent "${args[@]}"
}

# confirm reads the controlling terminal even when the installer comes from a pipe.
patch_hypr_herdr_binding() {
  local kind file
  local -a args=()
  kind="$(_omarchy_install bindings)" || return
  if [[ "$kind" == missing ]]; then
    warn "skipping the Herdr shortcut: no ~/.config/hypr/bindings.lua or bindings.conf; run 'bercail update' once one exists"
    return 0
  fi
  if [[ -z "$kind" ]]; then
    info "hypr already launches the Herdr app — skipping"
    return 0
  fi
  file="$HOME/.config/hypr/bindings.$kind"
  if ! confirm "Patch ${file/#$HOME/~} to launch the Herdr app on SUPER+ALT+RETURN?"; then
    info "skipping hypr binding patch"
    return 0
  fi
  if is_omarchy; then args+=(--launch-or-focus); fi
  _omarchy_install "$kind" "${args[@]}"
}

deploy_omarchy_post_update_hook() {
  is_omarchy || return 0
  deploy_install_file "config/omarchy/bercail.hook" "$BERCAIL_SHARE_DIR/omarchy/bercail.hook" || return
  _omarchy_install hook
}

deploy_omarchy_integration() {
  is_omarchy || has_hyprland || return 0
  _omarchy_ready 'desktop integration' || return 0
  patch_hypr_herdr_binding || return
  deploy_omarchy_post_update_hook
}
