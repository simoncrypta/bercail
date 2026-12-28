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

# A failed -f test can mean no search permission, not a missing file.
_bstack_searchable() {
  local dir="$1"
  while [[ "$dir" == */* ]]; do
    dir="${dir%/*}"
    if [[ ( -L "$dir" || -e "$dir" ) && ( ! -d "$dir" || ! -x "$dir" ) ]]; then
      warn "cannot search $dir"
      return 1
    fi
  done
}

_bstack_outside_share() {
  local pending="$1/" parent='' part link
  [[ -d "$BERCAIL_SHARE_DIR" ]] || return 0
  readlink -f "$1" >/dev/null || return 1
  # A final realpath misses a link through share, including in a parent.
  while [[ -n "$pending" ]]; do
    part="${pending%%/*}"; pending="${pending#*/}"
    case "$part" in
      ''|.) continue ;;
      ..) parent="${parent%/*}"; continue ;;
    esac
    if [[ "$parent/$part" -ef "$BERCAIL_SHARE_DIR" ]]; then
      warn "move $1 outside $BERCAIL_SHARE_DIR before uninstalling"
      return 1
    elif [[ -L "$parent/$part" ]]; then
      # Keep trailing newlines: stripping one can turn a target into a cycle.
      link="$(readlink -n "$parent/$part" && printf .)" || return 1
      link="${link%.}"
      [[ "$link" != /* ]] || parent=''
      pending="$link/$pending"
    else
      parent="$parent/$part"
    fi
  done
}

# Recovery for a broken install. jq reads one object per file, never bindings
# from argv. A bad record or a file we cannot parse authorizes no edits.
_bstack_recover_keys() {
  local record="${XDG_STATE_HOME:-$HOME/.local/state}/bercail/pi-keybindings.json" file left parent names name links
  _bstack_searchable "$record" || return
  [[ ! -L "$record" && -f "$record" ]] || return 0
  # Keep names JSON-quoted through read, including embedded newlines.
  names="$(jq -Rsc 'fromjson? | select(type == "object") | keys[]
    | select(startswith("/") and endswith("/keybindings.json") and (test("\\x00") | not))' <"$record")" || return 1
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    file="$(jq -r . <<<"$name")" || return
    [[ "$file" != *$'\xef\xbf\xbd'* ]] || continue
    _bstack_searchable "$file" || return
    [[ -f "$file" ]] || continue
    _bstack_outside_share "$file" || return
    [[ ! -L "$file" ]] || continue
    links="$(stat -c %h "$file" 2>/dev/null || stat -f %l "$file")" || return 1
    [[ "$links" == 1 ]] || continue
    parent="$(stat -Lc '%d:%i' "${file%/*}/" 2>/dev/null || stat -Lf '%d:%i' "${file%/*}/")" || return 1
    left="$(jq -Rsr --arg file "$file" --arg parent "$parent" --slurpfile record "$record" '
      fromjson? | select(type == "object") as $cur
      | $record[0][$file] as $e | select($e.parent? == $parent and ($e.keys? | type) == "object")
      | reduce ($e.keys | to_entries[]) as $k ($cur;
          if .[$k.key] == $k.value then del(.[$k.key]) else . end)
      | select(. != $cur) | if . == {} and $e.created == true then "delete" else . end' <"$file")" || return 1
    [[ -n "$left" ]] || continue
    info "remove: bercail's Pi keys from $file"
    if [[ "$left" == delete ]]; then
      run rm -f "$file" || return
    elif [[ "$DRY_RUN" -ne 1 ]]; then
      printf '%s\n' "$left" >"$file" || return
    fi
  done <<<"$names"
  run rm -f "$record"
}

_bstack_recover_files() {
  local backup="$1" dir="$1/pi" receipt="$BSTACK_PI_DIR.sha256" path rel sum saved
  local inventory="${BASH_SOURCE[0]%/*}/bstack-profile.json" managed
  shift
  _bstack_recover_keys || return
  for path; do
    info "remove: $path"
    if [[ "$DRY_RUN" == 1 ]]; then
      info "[dry-run] rm -f $path"
    else
      saved="$(mktemp "$path.bak.XXXXXXXX")" || return
      mv -f "$path" "$saved" || return
      saved="$(readlink -f "$saved")" || return 1
      warn "kept old bstack template in $saved"
    fi
  done
  if [[ -z "$backup" ]]; then
    (($#)) || info "bstack: nothing to remove in $BSTACK_PI_DIR"
    return 0
  fi
  info "remove: $BSTACK_PI_DIR"
  if [[ "$DRY_RUN" == 1 ]]; then
    info "[dry-run] rm -rf $BSTACK_PI_DIR"
    return 0
  fi
  # Walk the files, not paths supplied by a possibly damaged receipt.
  if [[ ! -L "$dir" && ! -L "$receipt" && -f "$receipt" && -f "$inventory" ]]; then
    managed="$(jq -er 'flatten[]' "$inventory")" || return
    managed=$'\n'"$managed"$'\n'
    find "$dir" -depth \( -type f -o -type d \) -print0 >"$backup/files" || return
    while IFS= read -r -d '' path; do
      rel="${path#"$dir/"}"
      [[ "$rel" != *$'\n'* ]] || continue
      if [[ -d "$path" ]]; then
        [[ "$path" == "$dir" || "$managed" == *$'\n'"$rel/"* ]] || continue
        find "$path" -maxdepth 0 -empty -delete || return
        continue
      fi
      [[ "$managed" == *$'\n'"$rel"$'\n'* ]] || continue
      if command -v sha256sum >/dev/null; then sum="$(sha256sum <"$path")" || return
      else sum="$(shasum -a 256 <"$path")" || return; fi
      grep -qxF "${sum%% *}  $rel" "$receipt" || { [[ $? == 1 ]] && continue; return 1; }
      rm -f "$path" || return
    done <"$backup/files"
    rm -f "$receipt" "$backup/files" || return
    find "$backup" -maxdepth 0 -empty -delete || return
  fi
  [[ ! -d "$backup" ]] || warn "kept unverified bstack files in $dir"
}

# Probe before any writes: never replay a failed removal with another engine.
remove_bstack() {
  local backup='' status probe name path
  local -a flags=() templates=()
  if probe="$(run_compiled bstack remove-profile --probe </dev/null 2>/dev/null)" && [[ "$probe" == bstack-remove-v1 ]]; then
    [[ "$DRY_RUN" -ne 1 ]] || flags+=(--dry-run)
    run_compiled bstack remove-profile "${flags[@]}" -- "${BSTACK_PI_RETIRED[@]}"
    return
  fi
  _bstack_searchable "$BSTACK_PI_TEMPLATES/" || return
  if [[ -d "$BSTACK_PI_TEMPLATES" ]]; then
    path="$(readlink -f "$BSTACK_PI_TEMPLATES")" && _bstack_outside_share "$path" || return 1
  fi
  for name in "${BSTACK_PI_RETIRED[@]}"; do
    path="$BSTACK_PI_TEMPLATES/$name.md"
    if [[ -L "$path" ]]; then _bstack_outside_share "$path" || return; continue; fi
    [[ -f "$path" ]] || continue
    grep -qF "$BSTACK_MARKER" "$path" || { [[ $? == 1 ]] && continue; return 1; }
    templates+=("$path")
  done
  _bstack_searchable "$BSTACK_PI_DIR" || return
  if [[ -L "$BSTACK_PI_DIR" || ( -e "$BSTACK_PI_DIR" && ! -d "$BSTACK_PI_DIR" ) ]]; then
    warn "move $BSTACK_PI_DIR and its target outside bercail before uninstalling"
    return 1
  fi
  if [[ -d "$BSTACK_PI_DIR" ]]; then
    # A link alone cannot save a target that outer uninstall will delete.
    find "$BSTACK_PI_DIR" -type l -exec bash -ec '
      share=$(cd -P "$1" && pwd -P); shift
      for link; do
        target=$(readlink -f "$link")
        [[ -e "$link" && $(readlink "$link") == "$target" && "$target" != "$share" && "$target" != "$share/"* ]] || exit 1
      done' _ "$BERCAIL_SHARE_DIR" {} + || { warn "check links in $BSTACK_PI_DIR and move their targets outside bercail"; return 1; }
    backup="$BSTACK_PI_DIR"
    if [[ "$DRY_RUN" -ne 1 ]]; then
      backup="$(mktemp -d "$HOME/.local/share/bercail-pi.XXXXXXXX")" || return
      # Plain mv across filesystems could remove the guard before the lead.
      if mv --no-copy --version >/dev/null 2>&1; then
        mv --no-copy "$BSTACK_PI_DIR" "$backup/pi"
      else
        perl -e 'rename $ARGV[0], $ARGV[1] or die "cannot retire $ARGV[0]: $!\n"' "$BSTACK_PI_DIR" "$backup/pi"
      fi || { rmdir "$backup"; return 1; }
    fi
  fi
  _bstack_recover_files "$backup" "${templates[@]}" || {
    status=$?
    [[ -z "$backup" || "$DRY_RUN" == 1 ]] || warn "stopped with bstack files in $backup/pi"
    return "$status"
  }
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
