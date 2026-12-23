#!/usr/bin/env bash
# shellcheck shell=bash
# Shared by handoff and the CLI. A read-only old profile can survive a failed
# reconfigure. When GPT-only is requested, require the pair deploy writes last.
pi_profile_ready() {
  local dir="$1" config="$HOME/.config/bercail/config.toml" pins pair
  [[ -f "$config" ]] || return 0
  # shellcheck source=skills/handoff/scripts/toml.sh
  declare -F toml_value >/dev/null || source "$(dirname "${BASH_SOURCE[0]}")/toml.sh" || return 1
  [[ "$(toml_value "$config" bstack gpt_only false)" == true ]] || return 0
  if [[ -f "$dir/models" ]] && pins="$(cut -d '#' -f1 "$dir/models")"; then
    pair=$'^gpt_only=true\ngpt=(openai|openai-codex)/gpt-[0-9.]+-astra\njudge=(openai|openai-codex)/gpt-[0-9.]+-sol$'
    [[ "$pins" =~ $pair && "${BASH_REMATCH[1]}" == "${BASH_REMATCH[2]}" ]] && return 0
  fi
  printf 'GPT-only profile is not ready; run bercail reconfigure\n' >&2
  return 1
}

# Pi can exit 0 after an error or aborted turn. The last assistant message_end,
# not a prior error followed by a successful retry, decides the result.
pi_turn_failed() {
  local log="$1"
  [[ -f "$log" ]] || return 1
  jq -e -s -R '
    [ split("\n")[] | fromjson? | select(type == "object" and .type == "message_end" and (.message.role == "assistant")) ]
    | last | . != null and (.message.stopReason | IN("error", "aborted"))
  ' "$log" >/dev/null 2>&1
}
