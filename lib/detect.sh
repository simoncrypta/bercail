#!/usr/bin/env bash
# shellcheck shell=bash

detect_os() {
  case "$(uname -s)" in
    Darwin) printf 'macos' ;;
    Linux) printf 'linux' ;;
    *) printf 'unknown' ;;
  esac
}

detect_linux_distro() {
  [[ "$(detect_os)" == "linux" ]] || return 0
  if [[ -r /etc/os-release ]]; then
    # shellcheck source=/dev/null
    . /etc/os-release
    case "${ID:-}" in
      ubuntu) printf 'ubuntu' ;;
      debian) printf 'debian' ;;
      arch) printf 'arch' ;;
      *) printf '%s' "${ID:-linux}" ;;
    esac
    return 0
  fi
  printf 'unknown'
}

detect_platform() {
  local os distro
  os="$(detect_os)"
  if [[ "$os" == "linux" ]]; then
    distro="$(detect_linux_distro)"
    printf '%s/%s/%s' "$os" "$distro" "$(detect_arch)"
    return 0
  fi
  printf '%s/%s' "$os" "$(detect_arch)"
}

is_ubuntu() {
  [[ "$(detect_linux_distro)" == "ubuntu" ]]
}

is_debian() {
  [[ "$(detect_linux_distro)" == "debian" ]]
}

has_hyprland() {
  [[ -f "${HOME}/.config/hypr/hyprland.lua" \
    || -f "${HOME}/.config/hypr/bindings.lua" \
    || -f "${HOME}/.config/hypr/hyprland.conf" \
    || -f "${HOME}/.config/hypr/bindings.conf" ]]
}

detect_arch() {
  uname -m
}

detect_shell_name() {
  basename "${SHELL:-/bin/bash}"
}

is_omarchy() {
  [[ -d "${HOME}/.local/share/omarchy" ]] && return 0
  [[ -n "${OMARCHY_PATH:-}" && -d "$OMARCHY_PATH" ]] && return 0
  command -v omarchy >/dev/null 2>&1 && return 0
  [[ -x /usr/share/omarchy/bin/omarchy ]]
}

has_mise() {
  command -v mise >/dev/null 2>&1
}

brew_executable() {
  if [[ -x /opt/homebrew/bin/brew ]]; then
    printf '%s' /opt/homebrew/bin/brew
  elif [[ -x /usr/local/bin/brew ]]; then
    printf '%s' /usr/local/bin/brew
  elif [[ -x /home/linuxbrew/.linuxbrew/bin/brew ]]; then
    printf '%s' /home/linuxbrew/.linuxbrew/bin/brew
  elif command -v brew >/dev/null 2>&1; then
    command -v brew
  fi
}

# Put Homebrew on PATH when it is installed but invisible (typical macOS
# curl|bash: brew lives in /opt/homebrew, not in non-interactive PATH).
ensure_brew_on_path() {
  command -v brew >/dev/null 2>&1 && return 0
  local brew
  brew="$(brew_executable)"
  [[ -n "$brew" ]] || return 1
  eval "$("$brew" shellenv)"
}

has_brew() {
  ensure_brew_on_path
}

brew_shellenv_snippet() {
  local brew
  brew="$(brew_executable)"
  [[ -n "$brew" ]] || return 0
  if [[ "$1" == fish ]]; then
    # In Fish single quotes only backslash and single quote need escaping.
    brew=${brew//\\/\\\\}
    printf "'%s' shellenv fish | source\n" "${brew//\'/\\\'}"
  else
    printf 'eval "$(%s shellenv)"\n' "$brew"
  fi
}

has_marker_block() {
  local file="$1"
  [[ -f "$file" ]] || return 1
  grep -qF "$BERCAIL_MARKER_START" "$file"
}

shell_rc_for() {
  local shell_name="$1"
  case "$shell_name" in
    fish) printf '%s' "${XDG_CONFIG_HOME:-$HOME/.config}/fish/conf.d/bercail.fish" ;;
    *) printf '%s' "${HOME}/.${shell_name}rc" ;;
  esac
}

detect_conflicts() {
  local rc="$1"
  [[ -f "$rc" ]] || return 0
  local conflicts=()
  if grep -q 'source.*herdr-layout\.sh' "$rc" \
    && ! grep -qF "$BERCAIL_MARKER_START" "$rc"; then
    conflicts+=("existing herdr-layout.sh source outside the bercail marker block")
  fi
  if ((${#conflicts[@]} > 0)); then
    printf '%s\n' "${conflicts[@]}"
    return 1
  fi
  return 0
}

# Whether file $1 is bercail's dolt launcher (bin/bercail-dolt), not a dolt of the user's.
is_bercail_dolt() {
  [[ -f "$1" && ! -L "$1" ]] && LC_ALL=C grep -q "^# bercail's dolt, deployed as ~/.local/bin/dolt " "$1"
}
