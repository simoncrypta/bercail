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

# Pi's trust decision for DIR, a physical path: the closest true or false in
# trust.json, else defaultProjectTrust (always, ask, never). A trust.json that
# cannot be read is unknown.
pi_project_trust() {
  local dir="$1" agent="${2:-${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}}" saved=""
  if [[ -e "$agent/trust.json" ]]; then
    saved="$(jq -r --arg d "$dir" '[to_entries[] | select(.value | type == "boolean")
      | .key |= sub("/+$"; "") | select(.key as $k | ($d + "/") | startswith($k + "/"))]
      | max_by(.key | length) // empty | .value' "$agent/trust.json" 2>/dev/null)" || saved=unknown
  fi
  if [[ -n "$saved" ]]; then
    printf '%s' "$saved"
  else
    jq -r '.defaultProjectTrust // "ask"' "$agent/settings.json" 2>/dev/null || printf 'ask'
  fi
}

# Entire's Pi extension for a role started in DIR, or nothing. Roles run Pi with
# --no-extensions, and this is the one project extension they load anyway, with
# -e: without it Entire records no session. -e skips Pi's trust check, so the
# check is here: Entire is on, HEAD has the file, Pi trusts the folder, and it is
# no review worktree (<repo>.review-<n>), whose .pi/ is a PR author's code.
pi_entire_extension() {
  local dir rel=.pi/extensions/entire/index.ts
  dir="$(cd -P -- "$1" 2>/dev/null && pwd)" || return 0
  [[ -f "$dir/$rel" && ! "$1/$dir/" =~ \.review-[0-9]+/ ]] || return 0
  # shellcheck source=skills/handoff/scripts/git-backend.sh
  declare -F git_backend_entire_capture >/dev/null || source "$(dirname "${BASH_SOURCE[0]}")/git-backend.sh" || return 1
  git_backend_entire_capture "$dir" || return 0
  git -C "$dir" cat-file -e "HEAD:./$rel" 2>/dev/null || return 0
  case "$(pi_project_trust "$dir" "${2:-}")" in
    true | always) printf '%s' "$dir/$rel" ;;
  esac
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
