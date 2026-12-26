#!/usr/bin/env bash
# shellcheck shell=bash
# Shared by handoff and the CLI. A read-only old profile can survive a failed
# reconfigure. When GPT-only is requested, require the pair deploy writes last.
# Only mixed mode may succeed without pins. Review checks the pair in TypeScript.
pi_profile_pins() {
  local dir="$1" config="$HOME/.config/bercail/config.toml" pins
  [[ -f "$config" ]] || return 0
  # shellcheck source=skills/handoff/scripts/toml.sh
  declare -F toml_value >/dev/null || source "$(dirname "${BASH_SOURCE[0]}")/toml.sh" || return 1
  [[ "$(toml_value "$config" bstack gpt_only false)" == true ]] || return 0
  if [[ -f "$dir/models" ]] && pins="$(cut -d '#' -f1 "$dir/models")" && [[ -n "$pins" ]]; then
    printf '%s' "$pins"
    return
  fi
  printf 'GPT-only profile is not ready; run bercail reconfigure\n' >&2
  return 1
}

# Desks, Shep and the standalone skill cannot depend on a working compiled CLI.
pi_profile_ready() {
  local pins pair
  pins="$(pi_profile_pins "$1")" || return 1
  [[ -n "$pins" ]] || return 0
  pair=$'^gpt_only=true\ngpt=(openai|openai-codex)/gpt-[0-9.]+-astra\njudge=(openai|openai-codex)/gpt-[0-9.]+-sol$'
  [[ "$pins" =~ $pair && "${BASH_REMATCH[1]}" == "${BASH_REMATCH[2]}" ]] && return 0
  printf 'GPT-only profile is not ready; run bercail reconfigure\n' >&2
  return 1
}
