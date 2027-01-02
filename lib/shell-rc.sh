#!/usr/bin/env bash
# shellcheck shell=bash

# A source archive has no compiled CLI. It still needs PATH on first install
# and must remove the source lines before uninstall deletes their targets.
marker_block_content() {
  local suffix=sh
  printf '%s v%s\n' "$BERCAIL_MARKER_START" "$BERCAIL_VERSION"
  brew_shellenv_snippet "$1" || return
  if [[ "$1" == fish ]]; then
    printf '%s\n' 'fish_add_path --path --move ~/.local/share/mise/shims ~/.local/bin'
  else
    [[ "$1" != zsh ]] || suffix=zsh
    printf 'export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:$PATH"\n'
    printf 'source "$HOME/.config/bercail/shell/bercail.%s"\n' "$suffix"
  fi
  printf '%s\n' "$BERCAIL_MARKER_END"
}

_bootstrap_marker() {
  local action="$1" rc="$2" tmp content
  if [[ "$action" == upsert ]]; then
    content="$(marker_block_content "$3")" || return
    ensure_dir "$(dirname "$rc")" || return
    if ! has_marker_block "$rc"; then
      info "adding marker block to $rc"
      [[ "$DRY_RUN" -ne 1 ]] || return 0
      printf '\n%s\n' "$content" >>"$rc"
      return
    fi
    info "amending marker block in $rc"
  else
    # grep returns 1 for no marker, but a read error must stop uninstall.
    has_marker_block "$rc" || { [[ $? == 1 ]]; return; }
    info "removing marker block from $rc"
  fi
  [[ "$DRY_RUN" -ne 1 ]] || return 0
  tmp="$(mktemp)" || return
  # Only an amendment supplies a fresh separator: drop trailing blanks there.
  awk -v start="$BERCAIL_MARKER_START" -v end="$BERCAIL_MARKER_END" -v action="$action" '
    action == "remove" && $0 ~ start { skip=1; next }
    action == "remove" && $0 ~ end { skip=0; next }
    $0 ~ start { skip=1 }
    !skip && action == "upsert" && $0 == "" { blank++; next }
    !skip { for (; blank > 0; blank--) print ""; print }
    $0 ~ end { skip=0 }
  ' "$rc" >"$tmp" || { rm -f "$tmp"; return 1; }
  if [[ "$action" == upsert ]]; then
    printf '\n%s\n' "$content" >>"$tmp" || { rm -f "$tmp"; return 1; }
  fi
  mv "$tmp" "$rc"
}

_edit_marker() {
  # Probe with the actual paths: Node can lose bytes in either of them.
  local -x BERCAIL_RC="$2" BERCAIL_RC_BREW=""
  if [[ "$1" == upsert ]]; then BERCAIL_RC_BREW="$(brew_shellenv_snippet "$3")" || return; fi
  if ! run_compiled install shell-rc probe </dev/null >/dev/null 2>&1; then
    _bootstrap_marker "$@"
    return
  fi
  local -a args=()
  [[ "$DRY_RUN" -ne 1 ]] || args+=(--dry-run)
  BERCAIL_RC_SHELL="${3:-}" BERCAIL_RC_VERSION="$BERCAIL_VERSION" \
    run_compiled install shell-rc "$1" "${args[@]}"
}

upsert_marker_block() { _edit_marker upsert "$@"; }

remove_marker_block() {
  # A missing rc is fine, but an inaccessible one may still source our files.
  if [[ ! -f "$1" ]]; then
    local dir="$1"
    while [[ "$dir" == */* && ! -e "$dir" && ! -L "$dir" ]]; do dir="${dir%/*}"; done
    [[ -d "$dir" && -x "$dir" ]] && return 0
    warn "cannot check the shell marker in $1; check the path and its permissions"
    return 1
  fi
  _edit_marker remove "$1"
}

install_shell_integration() {
  local primary
  primary="$(detect_shell_name)"
  local rc conflicts
  rc="$(shell_rc_for "$primary")"

  if ! conflicts="$(detect_conflicts "$rc")"; then
    warn "conflicts in $rc:"
    while IFS= read -r line; do
      [[ -n "$line" ]] && warn "  - $line"
    done <<< "$conflicts"
    if [[ "$FORCE" -ne 1 ]]; then
      warn "skipping shell integration (use: bercail update --force)"
      return 1
    fi
  fi

  upsert_marker_block "$rc" "$primary" || return

  [[ "$DRY_RUN" -ne 1 && "$YES" -ne 1 ]] || return 0
  local shell
  for shell in bash zsh; do
    rc="$(shell_rc_for "$shell")"
    if [[ "$primary" != "$shell" && -f "$rc" ]] && confirm "Also install $shell integration (~/.${shell}rc)?"; then
      upsert_marker_block "$rc" "$shell" || return
    fi
  done
}
