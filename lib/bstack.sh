#!/usr/bin/env bash
# shellcheck shell=bash
# bstack: bercail's agent setup on Pi. Your own Claude and ChatGPT logins sit
# behind it, and bercail's workflow on top. [bstack] in config.toml maps roles to
# models.

BSTACK_MARKER="managed by bercail (bstack)"
# Paths below expand at source time. Same default as lib/common.sh: an unset
# share dir would otherwise become /pi/...
: "${BERCAIL_SHARE_DIR:=${HOME}/.local/share/bercail}"
BSTACK_ROLES=(lead build judge)
# The Pi profile lives in bercail's share dir: Pi's own files stay the person's,
# and every launch names this dir with flags.
BSTACK_PI_DIR="${BERCAIL_SHARE_DIR}/pi"
BSTACK_PI_TEMPLATES="${XDG_CONFIG_HOME:-$HOME/.config}/herdr-core/templates"
# Claude Code refuses a prompt within min(max output, 20k) + 3k tokens of the
# window, so Pi's default 16384 reserve compacts too late on the bridge. 40k
# compacts first, with room for the tool results Pi only estimates.
BSTACK_PI_BRIDGE_RESERVE=40000
# herdr-core templates older releases rendered, which herdr-core ran through sh:
# the roles, now in roles.json, and the council's seats, removed in v0.18.
BSTACK_PI_RETIRED=(bstack-builder bstack-judge bstack-autopilot bstack-builder-fable bstack-builder-gpt bstack-judge-fable
  bstack-council-claude bstack-council-gpt bstack-council-grok)

# --- config.toml --------------------------------------------------------------

# shellcheck source=lib/toml.sh
source "$(dirname "${BASH_SOURCE[0]}")/toml.sh"

_bstack_gpt_only() {
  [[ "$(toml_value "$BERCAIL_USER_CONFIG" bstack gpt_only false)" == true ]]
}

# Keys and values from before v0.18, when Grok and a fallback list existed:
# each one is ignored, and said so, rather than refused.
bstack_warn_old_config() {
  local role
  [[ -z "$(toml_value "$BERCAIL_USER_CONFIG" bstack grok)" ]] \
    || warn '[bstack] grok is ignored: bstack no longer uses xAI; remove it from config.toml'
  [[ -z "$(toml_value "$BERCAIL_USER_CONFIG" bstack fallback)" ]] \
    || warn '[bstack] fallback is ignored: a limited role now pauses without a stand-in; remove it from config.toml'
  for role in "${BSTACK_ROLES[@]}"; do
    [[ "$(toml_value "$BERCAIL_USER_CONFIG" bstack "$role")" != grok ]] \
      || warn "[bstack] $role = \"grok\" is ignored: $role uses gpt; set it to claude or gpt"
  done
}

# The guard's worker (guard-ask.ts): this checkout's, or the one deployed beside the
# guard Pi loads.
bstack_guard_worker() {
  local own
  own="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/bstack/pi/guard-ask.ts"
  if [[ -f "$own" ]]; then printf '%s' "$own"; else printf '%s' "$BSTACK_PI_DIR/guard-ask.ts"; fi
}

_bstack_pi_template_paths() {
  local name
  for name in "${BSTACK_PI_RETIRED[@]}"; do
    printf '%s\n' "$BSTACK_PI_TEMPLATES/$name.md"
  done
}

_bstack_pi_rendered_any() {
  local path
  [[ ! -d "$BSTACK_PI_DIR" ]] || return 0
  while IFS= read -r path; do
    _bstack_ours "$path" && return 0
  done < <(_bstack_pi_template_paths)
  return 1
}

_bstack_remove_pi() {
  local path
  while IFS= read -r path; do
    _bstack_remove_ours "$path"
  done < <(_bstack_pi_template_paths)
  [[ ! -d "$BSTACK_PI_DIR" ]] || { info "remove: $BSTACK_PI_DIR"; run rm -rf "$BSTACK_PI_DIR"; }
}

# What bercail added to each Pi keybindings.json it wrote, by path: whether it
# created the file, and the keys, so uninstall takes back only those.
_bstack_pi_keys_record() {
  printf '%s/bercail/pi-keybindings.json' "${XDG_STATE_HOME:-$HOME/.local/state}"
}

# FILE as one JSON object, compact, or fail: a file that is not one, such as
# two values in a row, is not one bercail edits.
_bstack_json_object() {
  jq -e -c -s 'select(length == 1 and (.[0] | type) == "object") | .[0]' "$1" 2>/dev/null
}

# Take back, from each file in the record, the keys bercail added there that the
# person has not changed since. A file bercail created and left empty goes.
_bstack_remove_pi_keys() {
  local record entries file entry left
  record="$(_bstack_pi_keys_record)"
  [[ -f "$record" ]] || return 0
  entries="$(_bstack_json_object "$record")" || entries='{}'
  while IFS= read -r -d '' file; do
    entry="$(jq -c --arg f "$file" '.[$f]' <<<"$entries")"
    [[ -f "$file" ]] && left="$(_bstack_json_object "$file")" || continue
    left="$(jq -c --argjson e "$entry" '
      reduce ($e.keys // {} | to_entries[]) as $k (.; if .[$k.key] == $k.value then del(.[$k.key]) else . end)' <<<"$left")" \
      || continue
    [[ "$left" != "$(_bstack_json_object "$file")" ]] || continue
    info "remove: bercail's Pi keys from $file"
    if [[ "$left" == '{}' && "$(jq -r '.created? // false' <<<"$entry")" == true ]]; then
      run rm -f "$file"
    elif [[ "$DRY_RUN" -ne 1 ]]; then
      jq . <<<"$left" >"$file"
    fi
  done < <(jq -j 'keys[] | . + "\u0000"' <<<"$entries")
  run rm -f "$record"
}

# mise must update PATH in this shell: the rest of deploy calls Pi too.
_bstack_install_pi() {
  local -a flags=("$@")
  dep_present pi || { ! deps_asked && maybe_mise_install pi pi; } || return 1
  _bstack_gpt_only && flags+=(--gpt-only)
  run_compiled bstack prepare-pi "$(dep_min pi)" "${flags[@]}"
}

bstack_status() { run_compiled bstack status; }

# Guided: install Pi and the bridge, then render the agents. Models are picked
# automatically (auto); a model set in config.toml stays.
bstack_setup() {
  deploy_bstack || return 1
  # A failed status report does not undo a successful deploy.
  bstack_status || true
  [[ $BSTACK_GPT_ONLY == 0 ]] || return 0
  log ""
  log "next: run claude auth login for Claude; type the /login lines above in pi for other missing logins, then run: bercail update"
}

# --- deploy -------------------------------------------------------------------

_bstack_ours() {
  [[ -f "$1" ]] && grep -qF "$BSTACK_MARKER" "$1"
}

_bstack_remove_ours() {
  local dest="$1"
  _bstack_ours "$dest" || return 0
  info "remove: $dest"
  run rm -f "$dest"
}

deploy_bstack() {
  local work result=0
  local -a flags=()
  [[ "$DRY_RUN" -ne 1 ]] || flags+=(--dry-run)
  work="$(mktemp -d)" || return 1
  if _bstack_gpt_only; then
    run_compiled bstack disable-profile "$work" "${flags[@]}" || { rm -rf "$work"; return 1; }
  else
    bstack_warn_old_config
  fi
  _bstack_install_pi "${flags[@]}" || { rm -rf "$work"; return 1; }
  if ! cp -R "$(install_src_dir)/bstack" "$work/src"; then
    warn "could not read bstack/ from $(install_src_dir)"
    rm -rf "$work"
    return 1
  fi
  # Before the catalog is read, so the families see these models. TMPDIR: without
  # one, Node looks for a scratch folder in places mktemp does not.
  TMPDIR="$work" run_compiled bstack pi-models "$work/src/pi-models.json" "${flags[@]}" || true
  if ! run_compiled bstack resolve-models >"$work/resolved.json" ||
      ! BSTACK_GPT_ONLY="$(jq -er 'if .gptOnly then 1 else 0 end' "$work/resolved.json")"; then
    rm -rf "$work"
    return 1
  fi
  if ! run_compiled bstack publish-profile "$work" "$(install_src_dir)" "${BSTACK_PI_RETIRED[@]}" "${flags[@]}"; then
    result=1
    warn "could not deploy the bstack profile; fix the error above and run bercail reconfigure"
  fi
  [[ $BSTACK_GPT_ONLY == 1 ]] || TMPDIR="$work" run_compiled bstack bridge-reserve "$BSTACK_PI_BRIDGE_RESERVE" "${flags[@]}" || true
  TMPDIR="$work" run_compiled bstack pi-keys "${flags[@]}" || true
  rm -rf "$work"
  return "$result"
}

# Remove what deploy_bstack wrote: files that still carry the marker, and the
# Pi keys it added that are still as it set them.
remove_bstack() {
  _bstack_remove_pi_keys
  if ! _bstack_pi_rendered_any; then
    info "bstack: nothing to remove in $BSTACK_PI_DIR"
    return 0
  fi
  _bstack_remove_pi
}

# --- bercail bstack -----------------------------------------------------------

cmd_bstack() {
  local sub="${1:-status}"
  shift || true
  [[ $# -eq 0 ]] || usage "error: unknown option: $1"
  case "$sub" in
    status) bstack_status ;;
    setup) bstack_setup ;;
    *) usage "error: usage: bercail bstack status|setup" ;;
  esac
}
