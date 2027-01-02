#!/usr/bin/env bash
# shellcheck shell=bash

# An update that replaces the CLI running it is the old release's code copying
# the new release's files: old steps, and old lists that do not name what the
# new release added. Start again on the new CLI, whose update runs the source
# tree's own bercail (update_from_tree in bin/bercail). Once per update. Only a
# tree whose bin/bercail links to the installed one gets here: update_from_tree
# does not exec it, and the installed CLI copies that tree's libs.
restart_update() {
  [[ -z "${BERCAIL_UPDATE_RESTARTED:-}" ]] || return 0
  local -a args=(update)
  local lib rel
  # The libs v0.14.0's list leaves out, which the new ones load. Fetched with its
  # own deploy_install_file, so a restart whose download fails still runs.
  # A lib/ that is a link names a folder no deploy changes, and it has them all.
  lib="$(dirname "${BASH_SOURCE[0]}")"
  if [[ ! -L "$lib" ]]; then
    for rel in skills/handoff/scripts/toml.sh lib/shep-context.sh lib/deps.json; do
      deploy_install_file "$rel" "$lib/${rel##*/}" || warn "could not fetch $rel; run bercail update again"
    done
  fi
  [[ "${FORCE:-0}" -ne 1 ]] || args+=(--force)
  # The release v0.14.0 already resolved, so both halves read the same one.
  if [[ -z "${BERCAIL_REF:-}" && "${GITHUB_RAW_BASE:-}" == https://raw.githubusercontent.com/simoncrypta/bercail/?* ]]; then
    export BERCAIL_REF="${GITHUB_RAW_BASE#https://raw.githubusercontent.com/simoncrypta/bercail/}"
  fi
  info "restarting the update on the new bercail"
  BERCAIL_UPDATE_RESTARTED=1 exec bash "$LOCAL_BIN/bercail" "${args[@]}"
}

# deploy_configs loads this file again once the lib/ on disk is no longer the
# one it runs from. v0.14.0 does it on every update, right after copying lib/.
# Nothing below this line may run in that process: its names are the old release's.
if [[ "${FUNCNAME[1]:-}" == deploy_configs ]]; then
  restart_update
fi

default_user_config() {
  cat <<'EOF'
[layout]
review = "tuicr"
# Show the overview when a desk finishes with changes. False keeps the job view.
# Press r in either view to open Review, or Ctrl+Shift+R anywhere.
auto_review = true

[bstack]
# Pi with your own logins. `bercail bstack setup` shows what's missing.
# A model per provider. Empty: auto, the newest model of each connected plan
# (re-picked on bercail update). Set a provider/model id to pin one; :high sets its level.
claude = ""
gpt = ""
# Reasoning effort of auto models: low, medium, high, xhigh, max, or none (the
# provider's default). A model without that level gets the next one down.
effort = "high"
# Which model each role uses: claude, fable, gpt, or a full model id.
# Without a GPT model, lead and build use Pi's default; judge tries Fable then Opus.
lead = "gpt"
build = "gpt"
judge = "gpt"
# true: the statechart skill, with the tla-ts (npm) and Lean 4 (mise, about 3 GB) it
# needs, installed on the next bercail reconfigure or update. It checks TLA+ models
# of stateful changes, and proves them in Lean.
statechart = false
EOF
}

# [layout] review, or tuicr. toml.sh is sourced here, not at the top: a v0.14.0
# updater sources this file before lib/toml.sh is on disk.
read_layout_review() {
  local review="tuicr"
  if [[ -r "$BERCAIL_USER_CONFIG" ]]; then
    # shellcheck source=lib/toml.sh
    source "$(dirname "${BASH_SOURCE[0]}")/toml.sh"
    review="$(toml_value "$BERCAIL_USER_CONFIG" layout review tuicr)"
  fi
  [[ "$review" == hunk ]] && review="hunk diff"
  printf '%s' "$review"
}

# [bstack] statechart = true: the statechart skill, its tla-ts and Lean.
statechart_enabled() {
  [[ -r "$BERCAIL_USER_CONFIG" ]] || return 1
  # shellcheck source=lib/toml.sh
  source "$(dirname "${BASH_SOURCE[0]}")/toml.sh"
  [[ "$(toml_value "$BERCAIL_USER_CONFIG" bstack statechart false)" == true ]]
}

# bercail config get, set and unset, and routine enable and disable, are
# compiled (src/commands/config.ts, src/commands/routine.ts); bin/bercail sends
# them there.

# shellcheck disable=SC2034 # Read by the installer that sources this library.
RECONFIGURE=0

# The Herdr app half of bercail: the bercail layout, its mods (the desk, Shep's
# view, the spaces list that switches to a space, the agents list, which also
# lists each desk and opens agents in a dialog, and the pane header that can make
# focus follow the mouse), and its keys.
# Paths are relative to bercail/ (the shared layout folder) in the source and to the app's home.
HERDR_APP_LAYOUT="layouts/bercail.json"
HERDR_APP_MODS=(bercail-desk bercail-shep bercail-spaces bercail-agents bercail-review bercail-pane)
HERDR_APP_KEYS_SECTION="layout:bercail"

deploy_herdr_app_layout() { _deploy_herdr_file layout "$HERDR_APP_LAYOUT"; }
deploy_herdr_app_keys() { _deploy_herdr_file keys keys.json; }

# Let Bash and the host's cp handle dangling links and access errors.
_herdr_copy_path() {
  local dir="${1%/*}"
  [[ ( ! -L "$1" || -e "$1" ) && ( ! -f "$1" || -r "$1" ) &&
     ( ! -e "$dir" || ( -d "$dir" && -w "$dir" && -x "$dir" ) ) ]]
}

# Use the filters beside this config.sh even when installing from another tree.
# Never retry a failed compiled step.
_deploy_herdr_file() {
  local src lib dest="$HERDR_APP_CONFIG_DIR/$2" shipped="$BERCAIL_SHARE_DIR/herdr-app/$2" probe
  local -a args=()
  install_src_dir src
  src+=/bercail
  lib="$(dirname "${BASH_SOURCE[0]}")"
  if [[ "$OSTYPE" == linux* && "$(detect_os)" == linux &&
        "$HERDR_APP_LAYOUT" == layouts/bercail.json && "$HERDR_APP_KEYS_SECTION" == layout:bercail ]] &&
    ! shopt -q nocasematch && _herdr_copy_path "$dest" && _herdr_copy_path "$shipped" &&
    probe="$(run_compiled install herdr probe -- "$src" "$lib" "$dest" "$shipped" </dev/null 2>/dev/null)" &&
    [[ "$probe" == install-herdr-v1 ]]; then
    [[ "$DRY_RUN" -ne 1 ]] || args+=(--dry-run)
    [[ "$FORCE" -ne 1 ]] || args+=(--force)
    run_compiled install herdr "$1" "${args[@]}" -- "$src" "$lib" "$dest" "$shipped" </dev/null
    return
  fi
  "_bootstrap_herdr_$1" "$dest" "$shipped" "$src" "$lib"
}

_herdr_app_layout_shape() {
  jq -Se -f "$(dirname "${BASH_SOURCE[0]}")/herdr-shape.jq" "$1" 2>/dev/null
}

_herdr_layout_object() {
  jq -se 'length == 1 and (.[0] | type == "object")' >/dev/null
}

# Fall back only when the live file lacks a layout object. A failed
# filter alone says nothing about the live file.
_herdr_bad_layout() {
  jq -ne 'try ([inputs][0] | type != "object") catch true' "$1" >/dev/null
}

_bootstrap_herdr_layout() {
  local dest="$1" shipped="$2" new filter ours live
  for filter in "$4/herdr-shape.jq" "$4/herdr-desks.jq"; do
    if [[ ! -s "$filter" || ! -r "$filter" ]]; then
      warn "could not read $filter; keeping $dest"
      return 1
    fi
  done
  new="$(mktemp)"
  if ! DRY_RUN=0 copy_file "$3/$HERDR_APP_LAYOUT" "$new" >/dev/null; then
    rm -f "$new"
    warn "could not read the shipped bercail layout"
    return 1
  fi
  if [[ "$FORCE" -ne 1 && -f "$dest" ]]; then
    if [[ -f "$shipped" ]] && cmp -s "$new" "$shipped"; then
      info "unchanged: $dest (layout changes made in the app stay)"
      rm -f "$new"
      return 0
    fi
    if [[ ! -f "$shipped" ]] && ! cmp -s "$new" "$dest"; then
      if ! ours="$(_herdr_app_layout_shape "$new")" || ! _herdr_layout_object <<<"$ours" ||
        ! live="$(_herdr_app_layout_shape "$dest")" || ! _herdr_layout_object <<<"$live"; then
        if [[ -r "$dest" ]] && ! _herdr_bad_layout "$dest"; then
          rm -f "$new"
          warn "could not compare bercail layouts; keeping $dest"
          return 1
        fi
        info "keeping existing $dest (bercail update --force replaces it)"
      elif [[ "$ours" == "$live" ]]; then
        # bercail's layout as the app left it: adopt it, keep the app's values.
        info "unchanged: $dest (layout changes made in the app stay)"
        [[ "$DRY_RUN" -eq 1 ]] || DRY_RUN=0 copy_file "$new" "$shipped" >/dev/null
      else
        info "keeping existing $dest (bercail update --force replaces it)"
      fi
      rm -f "$new"
      return 0
    fi
  fi
  local out="$new" merged
  merged="$(mktemp)"
  if [[ -f "$dest" ]]; then
    if jq -e --slurpfile live "$dest" -f "$4/herdr-desks.jq" "$new" >"$merged" 2>/dev/null &&
      _herdr_layout_object <"$merged"; then
      out="$merged"
      jq -e 'has("toast")' "$dest" >/dev/null 2>&1 \
        && info "kept your toast mod $(jq -c .toast "$dest") in $dest"
    elif ! _herdr_bad_layout "$dest"; then
      rm -f "$new" "$merged"
      warn "could not merge live desks; keeping $dest"
      return 1
    fi
  fi
  copy_file "$out" "$dest"
  [[ "$DRY_RUN" -eq 1 ]] || copy_file "$new" "$shipped" >/dev/null
  rm -f "$new" "$merged"
}

# After a reset, ignore the record. Otherwise use the first complete value,
# even when jq later finds a parse error. An empty record stops the merge.
_herdr_previous_keys() {
  local line='{}'
  if [[ -f "$1" && -f "$2" ]]; then
    IFS= read -r line < <(jq -c . "$2") || return 1
  fi
  printf '%s\n' "$line"
}

# Herdr reads keys.json as the whole keymap. Include its OS defaults under
# bercail's bindings.
_bootstrap_herdr_keys() {
  local keys="$1" shipped="$2" ours tmp base mac=false defaults=keys.json
  local previous
  if [[ "$(detect_os)" == macos ]]; then mac=true; defaults=keys.macos.json; fi
  previous="$(mktemp)"
  ours="$(mktemp)"
  tmp="$(mktemp)"
  base="$keys"
  if [[ ! -f "$keys" ]]; then
    base="$(mktemp)"
    printf '{}\n' >"$base"
  fi
  # Expect one object per input value, none for an empty or whitespace-only file.
  if ! jq -s '.[0] * .[1]' "$3/herdr-keys/$defaults" "$3/keys.json" >"$ours" \
    || ! _herdr_previous_keys "$keys" "$shipped" >"$previous" \
    || ! jq --arg layout "$HERDR_APP_KEYS_SECTION" --argjson mac "$mac" --slurpfile new "$ours" \
      --slurpfile old "$previous" -f "$4/herdr-keys.jq" <"$base" >"$tmp" \
    || ! jq -se --slurpfile merged "$tmp" 'length == ($merged | length) and all($merged[]; type == "object")' <"$base" >/dev/null; then
    warn "could not merge bercail's keys into $keys; copy its sections from bercail/keys.json and bercail/herdr-keys"
    rm -f "$ours" "$tmp" "$previous"
    [[ "$base" == "$keys" ]] || rm -f "$base"
    return 0
  fi
  rm -f "$previous"
  [[ "$base" == "$keys" ]] || rm -f "$base"
  if [[ -f "$keys" ]] && jq -e --slurpfile new "$tmp" '. == $new[0]' "$keys" >/dev/null 2>&1; then
    info "unchanged: $keys (bercail's keys)"
  else
    info "install: $keys (bercail's keys)"
    [[ "$DRY_RUN" -eq 1 ]] || cp "$tmp" "$keys"
  fi
  [[ "$DRY_RUN" -eq 1 ]] || DRY_RUN=0 copy_file "$ours" "$shipped" >/dev/null
  [[ "$DRY_RUN" -eq 1 ]] || _herdr_app_keys_conflicts "$keys" "$ours" | while IFS= read -r line; do warn "$line"; done
  rm -f "$ours" "$tmp"
}

# What keeps a bercail key from doing bercail's thing in the bercail layout, one per
# line: the person's own value in the section, a key missing from it, or a `terminal`
# key (that section wins whenever a terminal has the keyboard). $2: bercail's keys.json.
_herdr_app_keys_conflicts() {
  local keys="$1" ours="$2"
  [[ -f "$keys" && -f "$ours" ]] || return 0
  jq -r --arg s "$HERDR_APP_KEYS_SECTION" --slurpfile ours "$ours" '
    ($ours[0][$s] // {}) as $new | (.[$s] // {}) as $mine | (.terminal // {}) as $term
    | $new | to_entries[] | .key as $k | .value as $v
    | if ($term | has($k)) then "key \($k): the terminal section binds it to \($term[$k]) (bercail: \($v))"
      elif ($mine | has($k) | not) then "key \($k): not in \($s) (bercail: \($v))"
      elif $mine[$k] != $v then "key \($k): yours is \($mine[$k]) (bercail: \($v))"
      else empty end' "$keys" 2>/dev/null
}

# A client may have neither jq nor Node yet. Doctor imports this JSON, so
# accept only an array of plain, unescaped mod paths before splitting it.
_herdr_app_mod_files() {
  local LC_ALL=C list path='mods/[a-z][a-z0-9-]*(/[A-Za-z0-9_-][A-Za-z0-9_.-]*)+'
  local item="[[:space:]]*\"$path\"[[:space:]]*"
  local array="^[[:space:]]*\[$item(,$item)*\][[:space:]]*$"
  list="$(<"$(dirname "${BASH_SOURCE[0]}")/herdr-mods.json")" || return
  [[ "$list" =~ $array ]] || { warn "invalid Herdr mod file list"; return 1; }
  while [[ "$list" =~ $path ]]; do
    printf '%s\n' "${BASH_REMATCH[0]}"
    list="${list#*"${BASH_REMATCH[0]}"}"
  done
}

_compiled_herdr_mods() {
  local probe
  [[ "$OSTYPE" == linux* && "$(detect_os)" == linux ]] && ! shopt -q nocasematch &&
    probe="$(run_compiled install herdr-mods probe "$@" </dev/null 2>/dev/null)" &&
    [[ "$probe" == install-herdr-mods-v1 ]]
}

deploy_herdr_app_mods() {
  local list src rel compatible=1 mods="$HERDR_APP_CONFIG_DIR/mods"
  local -a files args=()
  list="$(_herdr_app_mod_files)" || return 1
  mapfile -t files <<<"$list"
  install_src_dir src
  src+=/bercail
  # Let mkdir name the blocking file even when the immediate parent is absent.
  [[ -d "$mods" || ( ! -e "$mods" && ! -L "$mods" ) ]] || compatible=0
  for rel in "${files[@]}"; do
    [[ -f "$src/$rel" && -r "$src/$rel" ]] && _herdr_copy_path "$HERDR_APP_CONFIG_DIR/$rel" || compatible=0
  done
  if [[ "$compatible" == 1 ]] && _compiled_herdr_mods --source="$src" -- "$HERDR_APP_CONFIG_DIR" "${files[@]}"; then
    [[ "$DRY_RUN" -ne 1 ]] || args+=(--dry-run)
    run_compiled install herdr-mods copy "${args[@]}" --source="$src" -- "$HERDR_APP_CONFIG_DIR" "${files[@]}" </dev/null
    return
  fi
  for rel in "${files[@]}"; do
    copy_file "$src/$rel" "$HERDR_APP_CONFIG_DIR/$rel"
  done
}

# The spaces mod asks hc for machines on load. Never let a check start or
# contact a core, even if the check changes directory or inherits a socket.
check_herdr_app_mods() (
  local nohc rel target
  if _compiled_herdr_mods -- "$HERDR_APP_CONFIG_DIR" "${HERDR_APP_MODS[@]}"; then
    run_compiled install herdr-mods check -- "$HERDR_APP_CONFIG_DIR" "${HERDR_APP_MODS[@]}" </dev/null
    return
  fi
  nohc="$(mktemp -d)" || { warn "skipped checking the Herdr mods: no folder for a private hc"; exit 0; }
  trap 'rm -rf -- "$nohc"' EXIT
  if [[ "$nohc" != /* || "$nohc" == *:* ]] || ! target="$(type -P false)" || [[ "$target" != /* ]] \
    || ! ln -s "$target" "$nohc/hc" || [[ ! -f "$nohc/hc" || ! -x "$nohc/hc" ]] \
    || [[ "$(PATH="$nohc:$PATH" command -v hc)" != "$nohc/hc" ]]; then
    warn "skipped checking the Herdr mods: no private hc to give them in $nohc"
    exit 0
  fi
  for rel in "${HERDR_APP_MODS[@]}"; do
    env -i PATH="$nohc:$PATH" HOME="$nohc" XDG_RUNTIME_DIR="$nohc" TMPDIR="$nohc" \
      herdr-app check "$HERDR_APP_CONFIG_DIR/mods/$rel" >/dev/null 2>&1 \
      || warn "herdr-app check failed for the $rel mod: this Herdr app may not load it; update Herdr, then run bercail update"
  done
)

deploy_herdr_app() {
  if ! command -v herdr-app >/dev/null 2>&1; then
    warn "Herdr app not found: install it from https://herdr.dev, then run: bercail update"
    return 0
  fi
  ensure_dir "$HERDR_APP_CONFIG_DIR"
  deploy_herdr_app_layout || true
  # Keep errexit active inside the bootstrap copier, including its mkdir.
  deploy_herdr_app_mods
  deploy_herdr_app_keys || true
  [[ "$DRY_RUN" -eq 1 ]] || check_herdr_app_mods
  info "Herdr app: switch to the bercail layout with Ctrl+Shift+L"
}

# Probe each step: deploy_lib can change the available CLI between them.
# Only bootstrap on a missing or incompatible CLI, never after a failed write.
_compiled_config() {
  local probe
  [[ "$OSTYPE" == linux* ]] && ! shopt -q nocasematch || return 1
  probe="$(run_compiled install config probe -- "$BERCAIL_CONFIG_DIR" "$@" </dev/null 2>/dev/null)" &&
    [[ "$probe" == install-config-v1 ]]
}

prompt_user_config() {
  local template
  local -a args=()
  # The compiled writer creates exclusively. Bash can also fill a dangling dotfile link.
  if [[ "$BERCAIL_USER_CONFIG" == "$BERCAIL_CONFIG_DIR/config.toml" &&
        ( ! -L "$BERCAIL_USER_CONFIG" || -e "$BERCAIL_USER_CONFIG" ) ]] && _compiled_config; then
    [[ "$DRY_RUN" -ne 1 ]] || args+=(--dry-run)
    template="$(default_user_config)" || return
    run_compiled install config default "${args[@]}" -- "$BERCAIL_CONFIG_DIR" <<<"$template"
    return
  fi
  if [[ -f "$BERCAIL_USER_CONFIG" ]]; then
    info "using existing config: $BERCAIL_USER_CONFIG (review: $(read_layout_review))"
    return 0
  fi
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] would write default $BERCAIL_USER_CONFIG"
    return 0
  fi
  ensure_dir "$BERCAIL_CONFIG_DIR"
  default_user_config >"$BERCAIL_USER_CONFIG"
  info "saved default config to $BERCAIL_USER_CONFIG"
}

deploy_tree() {
  local src="$1" dest="$2" skip="${3:-}" file sub
  [[ -d "$src" ]] || return 0
  # Only a whole tree includes the root directory, even when empty.
  [[ -n "$skip" ]] || ensure_dir "$dest"
  while IFS= read -r -d '' file; do
    sub="${file#"$src"/}"
    [[ "$sub" == "$skip" ]] && continue
    copy_file "$file" "$dest/$sub"
  done < <(find "$src" -type f -print0)
}

deploy_install_file() {
  local src
  install_src_dir src
  copy_file "$src/$1" "$2"
}

deploy_bercail_config() {
  local src
  local -a args=()
  install_src_dir src
  src+=/config/bercail
  if _compiled_config "$src"; then
    [[ "$DRY_RUN" -ne 1 ]] || args+=(--dry-run)
    run_compiled install config shipped "${args[@]}" -- "$BERCAIL_CONFIG_DIR" "$src" </dev/null
    return
  fi
  # An || here would disable errexit inside copy_file, including its mkdir.
  deploy_tree "$src" "$BERCAIL_CONFIG_DIR" config.toml
  # The webhook sink example went with the sinks; a user's notify.d stays.
  run rm -f "$BERCAIL_CONFIG_DIR/notify.sink.example"
}

deploy_lib() {
  local rc=0 id src
  [[ "$DRY_RUN" -eq 1 ]] || _lib_lock || return 1
  install_src_dir src
  id="$(tree_build_id "$src")"
  deploy_build_id
  deploy_compiled
  deploy_lib_folder "$id" || rc=$?
  exec 9>&-
  return "$rc"
}

# "1" unless lib/ is a folder an older install made (deploy_configs).
_lib_before_cli() {
  [[ -d "$BERCAIL_SHARE_DIR/lib" && ! -L "$BERCAIL_SHARE_DIR/lib" ]] || printf 1
}

# One deploy of lib/ at a time: another's could put its compiled bercail beside
# these libs, or remove a folder this one has just replaced. flock(2) on
# lib.lock through fd 9, so the lock goes when the deploy ends, however it ends:
# flock(1), or perl's flock where there is none (macOS). With neither, no lock.
_lib_lock() {
  command -v flock >/dev/null 2>&1 || command -v perl >/dev/null 2>&1 || return 0
  mkdir -p "$BERCAIL_SHARE_DIR" && exec 9>>"$BERCAIL_SHARE_DIR/lib.lock" || return 1
  _lib_flock -n && return 0
  info "waiting for another bercail update to finish $BERCAIL_SHARE_DIR/lib"
  _lib_flock || { exec 9>&-; return 1; }
}

# The lock on fd 9; -n fails at once when another holds it.
_lib_flock() {
  if command -v flock >/dev/null 2>&1; then
    flock "$@" -x 9
  else
    # shellcheck disable=SC2016 # perl's own variables
    perl -MFcntl=:flock -e 'open(my $f, ">&=", 9) or exit 2; exit(flock($f, LOCK_EX | ($ARGV[0] ? LOCK_NB : 0)) ? 0 : 1)' "${1:+1}"
  fi
}

# The installed lib/ is a link to a lib-XXXXXX folder beside it that no deploy
# changes: the libs, the tree's build-id, and hard links to the compiled bercail
# this deploy put in libexec/ (deploy_lib holds the lock, and a deploy renames
# over those files, never writes them in place). Its libexec/ is there even when
# empty, so a bercail on it never runs a later deploy's. A changed release goes
# into a new folder, and one rename points the link at it.
# A bercail resolves the link once as it starts (find_lib_dir in bin/bercail),
# so one that starts, or loads a lib or runs the compiled bercail late, during
# an update gets one release. ID: the tree's build-id when the deploy began; a
# tree that is another release by the time its libs are copied (another update
# or install downloaded over it) publishes nothing.
deploy_lib_folder() {
  local id="$1" share="$BERCAIL_SHARE_DIR" dest="$BERCAIL_SHARE_DIR/lib" src new old="" cur aside="" rel work reply
  install_src_dir src
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] would deploy $src/lib to $dest"
    return 0
  fi
  ensure_dir "$share"
  new="$(mktemp -d "$share/lib-XXXXXX")" || return 1
  # Probe after deploy_compiled: it can replace the command we run. Close 9
  # in the subshell itself, or it keeps a saved copy while the child runs.
  if [[ "$OSTYPE" == linux* ]] && ! shopt -q nocasematch &&
    reply="$(exec 9>&-; run_compiled install compiled lib-probe -- "$src" "$share" </dev/null 2>/dev/null)" &&
    [[ "$reply" == install-compiled-v1:lib ]]; then
    # Only this shell can make a candidate visible to find_lib_dir. If we
    # die the copier can finish, but only under lib-XXXXXX/ready/.
    work="$new"
    reply="$(exec 9>&-; run_compiled install compiled lib-copy -- "$src" "$share" "$id" "$work" </dev/null)" || reply=""
    if [[ "$reply" == install-compiled-v1:ready ]]; then
      if new="$(mktemp -d "$share/lib-XXXXXX")" && mv -T "$work/ready" "$new"; then
        rmdir "$work"
      else
        [[ -z "$new" ]] || rmdir "$new"
        new="$work"
        reply=""
      fi
    fi
  # The links into the skills tree go in as files: there is no skills
  # tree beside the installed lib/.
  elif ! (cp -R "$src/lib/." "$new/" && find "$new" -type l -delete \
    && for rel in git-backend.sh toml.sh; do cp "$src/skills/handoff/scripts/$rel" "$new/$rel" || exit 1; done \
    && find "$new" -name '*.sh' -exec chmod +x {} + \
    && tree_build_id "$src" >"$new/build-id" && mkdir -p "$new/libexec" && _lib_link_in "$share/libexec" "$new/libexec"); then
    reply=""
  elif [[ "$(cat "$new/build-id")" != "$id" ]]; then
    reply=install-compiled-v1:changed
  elif [[ -L "$dest" ]] && diff -r "$dest/" "$new" >/dev/null 2>&1; then
    reply=install-compiled-v1:same
  else
    reply=install-compiled-v1:ready
  fi
  if [[ "$reply" != install-compiled-v1:ready ]]; then
    rm -rf "$new"
    case "$reply" in
      install-compiled-v1:same) info "unchanged: $dest"; return 0 ;;
      install-compiled-v1:changed) warn "$src changed while this update copied it (another update or install ran); the installed lib/ is as it was: run bercail update again" ;;
      *) warn "could not copy $src/lib into $new; the installed lib/ is as it was" ;;
    esac
    return 1
  fi
  info "install: $dest -> ${new##*/}"
  if [[ -L "$dest" ]]; then
    old="$(readlink "$dest")" || old=""
    # The folder lib/ names now stays a day from here: stamped before the
    # rename, so a deploy that dies just after it has stamped it already.
    if [[ "$old" == lib-?????? && -d "$share/$old" ]] && ! touch -c "$share/$old"; then
      rm -rf "$new"
      warn "could not stamp $share/$old as replaced; the installed lib/ is as it was"
      return 1
    fi
  elif [[ -d "$dest" ]]; then
    # A folder from before this layout moves aside, into a lib-* folder: a
    # bercail that starts between this rename and the next finds no lib/, and
    # takes the newest folder (find_lib_dir).
    if ! aside="$(mktemp -d "$share/lib-XXXXXX")" || ! mv "$dest" "$aside/"; then
      [[ -z "$aside" ]] || rmdir "$aside"
      rm -rf "$new"
      warn "could not move the folder $dest aside; the installed lib/ is as it was"
      return 1
    fi
  fi
  # mv -T is GNU's, -h BSD's: either renames the link over the link, never into
  # the folder it names.
  if ! { ln -s "${new##*/}" "$new.link" && { mv -Tf "$new.link" "$dest" 2>/dev/null || mv -hf "$new.link" "$dest"; }; }; then
    rm -rf "$new" "$new.link"
    if [[ -n "$aside" ]] && ! { mv "$aside/lib" "$dest" && rmdir "$aside"; }; then
      warn "could not point $dest at its new folder, nor put the old one back: move $aside/lib to $dest"
      return 1
    fi
    warn "could not point $dest at its new folder; the installed lib/ is as it was"
    return 1
  fi
  # Any other folder of ours untouched for a day goes, but the one lib/ names.
  cur="$(readlink "$dest")" || return 0
  find "$share" -mindepth 1 -maxdepth 1 \( -name 'lib-??????' -o -name 'lib-??????.link' \) ! -name "$cur" \
    -mmin +1440 -exec rm -rf {} +
}

# FROM's files as hard links in the folder TO, or copies where a link cannot be
# made. Nothing at FROM, nothing in TO.
_lib_link_in() {
  local from="$1" to="$2" rel files
  [[ -d "$from" ]] || return 0
  files="$(cd "$from" && find . -type f)" || return 1
  while IFS= read -r rel; do
    [[ -n "$rel" ]] || continue
    rel="${rel#./}"
    mkdir -p "$(dirname "$to/$rel")" && { ln "$from/$rel" "$to/$rel" 2>/dev/null || cp -p "$from/$rel" "$to/$rel"; } || return 1
  done <<<"$files"
}

# The commit the tree just copied is, beside the installed lib/ that
# bercail_build_id reads. Every deploy writes it, unknown included, so none
# keeps an earlier one's.
deploy_build_id() {
  local tmp src reply
  tmp="$(mktemp)" || return 1
  install_src_dir src
  if [[ "$OSTYPE" == linux* && ( ! -f "$src/build-id" || -r "$src/build-id" ) ]] && ! shopt -q nocasematch &&
    reply="$(run_compiled install compiled build-id -- "$src" </dev/null 2>/dev/null 9>&-)" &&
    [[ "$reply" =~ ^install-compiled-v1:([0-9a-f]{40}|[0-9a-f]{64}|dirty|unknown)$ ]]; then
    printf '%s\n' "${reply#*:}" >"$tmp"
  else
    tree_build_id "$src" >"$tmp"
  fi
  copy_file "$tmp" "${BERCAIL_SHARE_DIR}/build-id" || { rm -f "$tmp"; return 1; }
  rm -f "$tmp"
}

# The compiled bercail run_compiled finds beside the installed lib/: a release's
# libexec/ as it is, else from a clone a bundle of src/ (vp pack, after npm ci).
# A tree with neither leaves none, never an older one.
deploy_compiled() {
  local src dest="${BERCAIL_SHARE_DIR}/libexec" out log node files rel plan lib built=0
  local -a rels=() args=()
  install_src_dir src
  lib="${BASH_SOURCE[0]%/*}"
  [[ "$lib" != "${BASH_SOURCE[0]}" ]] || lib=.
  [[ "$DRY_RUN" -ne 1 ]] || args+=(--dry-run)
  # Only planning can fall back. A failed build may have left a partial bundle.
  # Neither the installer nor any child it leaves running may keep lib.lock.
  if [[ "$OSTYPE" == linux* && -x /bin/bash ]] && ! shopt -q nocasematch &&
    plan="$(run_compiled install compiled plan "${args[@]}" -- "$src" "$lib" </dev/null 2>/dev/null 9>&-)" &&
    [[ "$plan" =~ ^install-compiled-v1:(release|missing|preview|stale:.*|bundle:.+)$ ]] &&
    [[ "$DRY_RUN" -ne 1 || "$plan" != install-compiled-v1:bundle:* ]]; then
    plan="${plan#*:}"
  elif [[ -d "$src/libexec" ]]; then
    plan=release
  elif [[ ! -f "$src/src/main.ts" || ! -x "$src/node_modules/.bin/vp" ]] || ! node="$(node --version 2>/dev/null)"; then
    plan=missing
  elif [[ "$DRY_RUN" -eq 1 ]]; then
    plan=preview
  elif ! log="$(bash "$lib/node_modules_fresh.sh" "$src" 2>&1 9>&-)"; then
    plan="stale:$log"
  else
    plan=bootstrap
  fi

  if [[ "$plan" == release ]]; then
    # Only what this release has: an earlier install's binary would run first.
    # A listing that fails is not an empty release: keep what runs now.
    # Not its bash for macOS: that one goes to BERCAIL_BASH_DIR (deploy_bash_runtime).
    if ! files="$(cd "$src/libexec" && find . -type f ! -path './bash/*')"; then
      warn "cannot list $src/libexec, so the compiled bercail was not updated; fix its permissions and install again"
      return 1
    fi
    [[ -z "$files" ]] || mapfile -t rels <<<"$files"
    rels=("${rels[@]#./}")
    prune_for_deploy "$dest" "${rels[@]}"
    for rel in "${rels[@]}"; do copy_file "$src/libexec/$rel" "$dest/$rel"; done
    return 0
  fi
  if [[ "$plan" == missing ]]; then
    run rm -rf "$dest"
    if [[ "$src" -ef "$BERCAIL_RELEASE_DIR" ]]; then
      # GitHub's source archive: what v0.15.0 to v0.21.0 update from, and a branch or sha in BERCAIL_REF.
      warn "$src has no compiled bercail, so bercail job, notify, shep task, shep runtime and doctor will not run: run bercail update again without BERCAIL_REF or BERCAIL_ARCHIVE_URL, which downloads the latest release's bercail.tar.gz with it"
    else
      warn "$src has no compiled bercail, and no node and npm ci to bundle one, so bercail job, notify, shep task, shep runtime and doctor will not run: npm ci in $src, then install again, or install a release with mise use -g packslip:github.com/simoncrypta/bercail"
    fi
    return 0
  fi
  if [[ "$plan" == preview ]]; then
    info "[dry-run] would bundle $src/src/main.ts into $dest/bercail.mjs"
    return 0
  fi
  if [[ "$plan" == stale:* ]]; then
    run rm -rf "$dest"
    warn "no compiled bercail installed from $src: ${plan#*:}"
    return 0
  fi
  # A plain installed lib/ can run the planner from the very libexec/ we
  # prune next. Use its checked Node version, but build in this shell.
  if [[ "$plan" == bundle:* && ( "$lib/libexec" -ef "$dest" ||
      ( ! -d "$lib/libexec" && "$lib/../libexec" -ef "$dest" ) ) ]]; then
    node="${plan#*:}"
    plan=bootstrap
  fi
  out="$(mktemp -d)"
  # A host release's binary from an earlier install would run before the bundle,
  # and a bundle of older code is worse than none.
  prune_for_deploy "$dest" bercail.mjs
  # vp can leave missing dependencies as external imports and still exit 0.
  if [[ "$plan" == bootstrap ]]; then
    if log="$(cd "$src" && node_modules/.bin/vp pack src/main.ts --no-config -f esm --platform node \
      --target "node${node#v}" -d "$out" 2>&1 9>&-)" &&
      log="$(node "$out/main.mjs" --version 2>&1 9>&-)"; then built=1; fi
  elif log="$(run_compiled install compiled bundle -- "$src" "$out" "${plan#*:}" </dev/null 2>&1 9>&-)"; then
    built=1
  fi
  if ((built)); then
    copy_file "$out/main.mjs" "$dest/bercail.mjs"
  else
    run rm -rf "$dest"
    warn "could not bundle $src/src/main.ts into a bercail that starts, so bercail job, notify, shep task, shep runtime and doctor will not run (npm ci in $src, then install again): $(grep -m1 '^Error' <<<"$log" || tail -n 3 <<<"$log")"
  fi
  rm -rf "$out"
}

# Validate a release's runtime before an update replaces the files that need it.
deploy_bash_runtime() {
  local src bash reply
  # shellcheck source=lib/bash-runtime.sh
  source "$(dirname "${BASH_SOURCE[0]}")/bash-runtime.sh"
  install_src_dir src
  if [[ "$OSTYPE" == linux* && -n "${src:-}" ]] && ! shopt -q nocasematch &&
    reply="$(run_compiled install compiled runtime </dev/null 2>/dev/null)" &&
    [[ "$reply" == install-compiled-v1:skip ]]; then
    return 0
  fi
  bash="$(bash_runtime_bundled "$src")" || return 0
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] would copy $bash to $BERCAIL_BASH_DIR"
    return 0
  fi
  bash_runtime_install "$src"
}

# check_client_clone fetched the upstream tag without creating a local one.
# Even an older installed CLI leaves it in FETCH_HEAD for the clone's CLI to
# display. Never use it to authorize a deploy.
client_update_tag() {
  local src dir upstream oid kind tag from
  install_src_dir src
  [[ -e "$src/.git" && "${BERCAIL_REF:-}" != HEAD ]] || return 0
  dir="$(git -C "$src" rev-parse --absolute-git-dir)" || return 0
  [[ -f "$dir/FETCH_HEAD" ]] || return 0
  read -r oid kind tag from <"$dir/FETCH_HEAD" || return 0
  [[ "$kind" == tag && "$tag" == \'?*\' ]] || return 0
  upstream="$(git -C "$src" ls-remote --get-url "$BERCAIL_UPSTREAM")" || return 0
  # Git drops user info, trailing slashes, then .git in FETCH_HEAD.
  if [[ "$upstream" =~ ^([^/]+://)?[^/@]+@(.+)$ ]]; then
    upstream="${BASH_REMATCH[1]}${BASH_REMATCH[2]}"
  fi
  while [[ "$upstream" == */ ]]; do upstream="${upstream%/}"; done
  [[ "$from" == "of ${upstream%.git}" ]] || return 0
  [[ "$(git -C "$src" rev-parse --verify --quiet --end-of-options "$oid^{commit}")" == "$(tree_build_id "$src")" ]] || return 0
  printf '%s' "${tag:1:-1}"
}

# Say what this install or update deploys from. A clone off master (or off a
# release tag) is a dev build: warn, since its version number still reads as the release.
describe_install_source() {
  local src branch sha tag
  install_src_dir src
  if ! git -C "$src" rev-parse --git-dir >/dev/null 2>&1; then
    info "source: $src (v${BERCAIL_VERSION})"
    return 0
  fi
  branch="$(git -C "$src" symbolic-ref --quiet --short HEAD 2>/dev/null || printf 'detached')"
  sha="$(git -C "$src" rev-parse --short HEAD 2>/dev/null)"
  tag="${1:-$(git -C "$src" describe --tags --exact-match HEAD 2>/dev/null || true)}"
  info "source: $src ($branch @ $sha${tag:+, $tag})"
  if [[ -z "$tag" && "$branch" != master && "$branch" != main ]]; then
    warn "installing from branch '$branch', not master or a release tag: this is a dev build of v${BERCAIL_VERSION} (git -C $src switch master to go back)"
  fi
}

record_install_source() {
  local src kind probe
  local -a args=()
  install_src_dir src kind
  [[ "$kind" == tree ]] || return 0
  # Keep shell-specific redirects here. Only the probe may fall back: a failed
  # write may already have truncated the record.
  if [[ "$OSTYPE" == linux* && -x /bin/bash && $- != *C* && -e /dev/stdout &&
        "$BERCAIL_SOURCE_PATH_FILE" == "$BERCAIL_SHARE_DIR/source-path" && ! -L "$BERCAIL_SOURCE_PATH_FILE" ]] &&
    ! shopt -q nocasematch &&
    probe="$(run_compiled install record probe -- "$src" "$BERCAIL_SHARE_DIR" </dev/null 2>/dev/null)" &&
    [[ "$probe" == install-record-v1 ]]; then
    [[ "$DRY_RUN" -ne 1 ]] || args+=(--dry-run)
    run_compiled install record write "${args[@]}" -- "$src" "$BERCAIL_SHARE_DIR" </dev/null
    return
  fi
  ensure_dir "$BERCAIL_SHARE_DIR"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] would record install source $src"
    return 0
  fi
  printf '%s\n' "$src" >"$BERCAIL_SOURCE_PATH_FILE"
  info "recorded install source: $src"
}

migrate_graphite_config() { _migrate_user_config graphite; }
migrate_bstack_switch() { _migrate_user_config bstack; }

# An older CLI may already know install config, but not the migrations.
_migrate_user_config() {
  local dest="$BERCAIL_USER_CONFIG" lead="${BSTACK_PI_DIR:-$BERCAIL_SHARE_DIR/pi}/lead.json" probe
  local -a args=()
  [[ -f "$dest" ]] || return 0
  # Keep grep's unreadable-file skip, awk's read error and Bash's write error.
  if [[ "$OSTYPE" == linux* && -r "$dest" && -w "$dest" ]] && ! shopt -q nocasematch &&
    probe="$(run_compiled install config-migrate probe -- "$dest" "$lead" </dev/null 2>/dev/null)" &&
    [[ "$probe" == install-config-migrate-v1 ]]; then
    [[ "$DRY_RUN" -ne 1 ]] || args+=(--dry-run)
    run_compiled install config-migrate "$1" "${args[@]}" -- "$dest" "$lead" </dev/null
    return
  fi
  if [[ "$1" == graphite ]]; then
    _bootstrap_graphite "$dest"
  else
    _bootstrap_bstack_switch "$dest" "$lead"
  fi
}

# Write through a link into the person's dotfiles, never rename over it.
_bootstrap_config_edit() {
  local dest="$1" tmp="$2" preview="$3" message="$4"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    message="[dry-run] $preview"
  else
    cat "$tmp" >"$dest" || return
  fi
  rm -f "$tmp"
  info "$message"
}

# An off install (including --no-bstack, which wrote no [bstack]) needs to
# know its next desk will run the guarded lead, not plain Pi.
_bootstrap_bstack_switch() {
  local dest="$1" lead="$2" tmp was
  tmp="$(mktemp)" || return
  was="$(awk -v out="$tmp" '
    /^[[:space:]]*\[/ {
      sec = $0; sub(/#.*/, "", sec); gsub(/[[:space:]]/, "", sec)
      if (sec == "[bstack]") print "section"
    }
    sec == "[bstack]" && /^[[:space:]]*enabled[[:space:]]*=/ {
      sub(/^[^=]*=[[:space:]]*/, ""); sub(/[[:space:]]*(#.*)?$/, "")
      print ($0 == "true" ? "on" : "off")
      next
    }
    sec == "[bstack]" && $0 == "# `bercail bstack off` turns bstack off." { next }
    sec == "[bstack]" && /^# Pi with your own logins\. `bercail bstack setup` shows what\047s missing;$/ { sub(/;$/, ".") }
    { print > out }' "$dest")" || return
  if grep -qx off <<<"$was" || [[ -z "$was" && ! -e "$lead" ]]; then
    warn "bstack has no switch from this release on. This update sets up its Pi profile, and the desk runs bstack's lead with bercail's guard, not plain pi (bercail bstack status)"
  fi
  if ! grep -qx -e on -e off <<<"$was"; then
    rm -f "$tmp"
    return 0
  fi
  _bootstrap_config_edit "$dest" "$tmp" "would remove enabled from [bstack] in $dest" \
    "removed enabled from [bstack] in $dest: nothing reads it"
}

# In kept worktrunk config $1, each line that is exactly $2 becomes $3; $4 says what changed.
_migrate_worktrunk_line() {
  local dest="$1" old="$2" new="$3" what="$4" tmp line
  grep -Fxq "$old" "$dest" || return 0
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] would migrate worktrunk $what in $dest"
    return 0
  fi
  tmp="$(mktemp)"
  while IFS= read -r line || [[ -n "$line" ]]; do
    if [[ "$line" == "$old" ]]; then printf '%s\n' "$new"; else printf '%s\n' "$line"; fi
  done <"$dest" >"$tmp"
  # Written through, not moved over: the file may be a link into someone's dotfiles.
  cat "$tmp" >"$dest"
  rm -f "$tmp"
  info "migrated worktrunk $what in $dest"
}

# A kept worktrunk config's post-remove closed the space by label only, which
# misses it once the checkout's branch changed. Pass the worktree path too.
migrate_worktrunk_close_by_path() {
  local dest="$WORKTRUNK_CONFIG_DIR/config.toml"
  [[ -f "$dest" ]] || return 0
  # shellcheck disable=SC2016 # the hook's own "$S", not ours
  _migrate_worktrunk_line "$dest" 'wt_herdr_layout_close "$S"' 'wt_herdr_layout_close "$S" "{{ worktree_path }}"' \
    "post-remove to close by worktree path"
}

# wt reads $1 as its user config with no parse error. wt 0.67 prints the error
# and still exits 0, so the message counts too.
_worktrunk_config_parses() {
  local err
  err="$(cd / && wt --config "$1" config show 2>&1 >/dev/null)" && ! grep -q 'failed to parse' <<<"$err"
}

# A kept config that runs bercail's hooks names spaces as
# _wt_generate_session_name does (a slash in the branch is a dash), and keeps
# the main checkout's beads store and .bercail evidence out of new worktrees.
# A config without bercail's hooks is the person's own and stays as it is.
migrate_worktrunk_names_and_copy() {
  local dest="$WORKTRUNK_CONFIG_DIR/config.toml" tmp
  local hint="add \".beads/*\" and \".bercail/*\" to [step.copy-ignored] exclude in $dest so new worktrees leave them out"
  [[ -f "$dest" ]] && grep -Fq 'herdr-layout.sh' "$dest" || return 0
  _migrate_worktrunk_line "$dest" 'S="{{ branch | capitalize }}_{{ repo | capitalize }}"' \
    'S="{{ branch | sanitize | capitalize }}_{{ repo | capitalize }}"' "space names to sanitize the branch"
  # A file that mentions copy-ignored beyond bercail's hook line may set it
  # already; one that does not still gets the table only if wt reads the
  # result, since a second table makes the file invalid and wt drops all of it.
  if grep -F 'copy-ignored' "$dest" | grep -Fvx 'copy-ignored = "wt step copy-ignored"' >/dev/null; then
    grep -Fq '".beads/*"' "$dest" && grep -Fq '".bercail/*"' "$dest" || info "bercail left $dest as it is; $hint"
    return 0
  fi
  tmp="$(mktemp)"
  { cat "$dest"; printf '\n# The beads store and .bercail evidence belong to the main checkout.\n[step.copy-ignored]\nexclude = [".beads/*", ".bercail/*"]\n'; } >"$tmp"
  if ! _worktrunk_config_parses "$dest" || ! _worktrunk_config_parses "$tmp"; then
    rm -f "$tmp"
    info "bercail could not check that wt reads $dest with a new table, so it left it as it is; $hint"
    return 0
  fi
  if [[ "$DRY_RUN" -eq 1 ]]; then
    rm -f "$tmp"
    info "[dry-run] would keep .beads/ and .bercail/ out of worktrunk's copy in $dest"
    return 0
  fi
  # Written through, not moved over: the file may be a link into someone's dotfiles.
  cat "$tmp" >"$dest"
  rm -f "$tmp"
  info "kept .beads/ and .bercail/ out of worktrunk's copy in $dest"
}

# wt 0.83 rejects an unguarded branch in post-remove after deleting the
# detached checkout. Guard only the stock Herdr hook, not custom commands.
migrate_worktrunk_detached_remove() {
  local dest="$WORKTRUNK_CONFIG_DIR/config.toml" body end tmp
  [[ -f "$dest" ]] || return 0
  # The subset reader can mistake escaped triple quotes for a closing delimiter.
  grep -Fq '\"""' "$dest" && return 0
  # shellcheck source=lib/toml.sh
  source "$(dirname "${BASH_SOURCE[0]}")/toml.sh"
  # shellcheck disable=SC2016 # the hook's own "$S" and $HOME, not ours
  body="$(printf '%s\n' 'S="{{ branch | sanitize | capitalize }}_{{ repo | capitalize }}"' \
    'source "$HOME/.config/worktrunk/herdr-layout.sh"' 'wt_herdr_layout_close "$S" "{{ worktree_path }}"')"
  # An opener the reader cannot parse could make string contents look like a table.
  # On a clean read, a multi-line string's record carries its closing line.
  end="$(toml_records "$dest" | jq -rs --arg body "$body"$'\n' '
    select(all(.[]; (has("error") or has("raw")) | not))
    | map(select(.section == ["post-remove"] and .key == "herdr"))
    | select(length == 1 and .[0].value == $body) | .[0].line')"
  [[ -n "$end" ]] || return 0
  [[ "$(sed -n "$((end - 4))p" "$dest")" == 'herdr = """' && "$(sed -n "${end}p" "$dest")" == '"""' ]] || return 0
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] would migrate worktrunk post-remove to skip detached checkouts in $dest"
    return 0
  fi
  tmp="$(mktemp)"
  awk -v first="$((end - 4))" -v last="$end" '
    NR == last { print "{% endif %}" }
    { print }
    NR == first { print "{% if branch %}" }' "$dest" >"$tmp"
  # Written through, not moved over: the file may be a link into someone's dotfiles.
  cat "$tmp" >"$dest"
  rm -f "$tmp"
  info "migrated worktrunk post-remove to skip detached checkouts in $dest"
}

# [graphite] "<repo>" = true|false chose Graphite until v1; [git] names the
# backend now. Move each entry there once. A repo [git] already names keeps
# that entry: [git] won when a repo was in both.
_bootstrap_graphite() {
  local dest="$1" tmp
  grep -Eq '^[[:space:]]*\[[[:space:]]*["\047]?graphite["\047]?[[:space:]]*\]' "$dest" || return 0
  tmp="$(mktemp)" || return
  awk '
    function section(line) {
      sub(/#.*/, "", line)
      gsub(/[[:space:]"\047]/, "", line)
      return line
    }
    # "<repo>" = true|false as a [git] line, else "". Sets key to the repo of
    # any entry.
    function as_git(line,   q, i, rest, v) {
      key = ""
      sub(/^[[:space:]]*/, "", line)
      q = substr(line, 1, 1)
      if (q != "\"" && q != "\047") return ""
      i = index(substr(line, 2), q)
      if (!i) return ""
      key = substr(line, 2, i - 1)
      rest = substr(line, i + 2)
      v = rest
      sub(/^[[:space:]]*=[[:space:]]*/, "", v)
      sub(/[[:space:]]*(#.*)?$/, "", v)
      if (v != "true" && v != "false") return ""
      sub(/=[[:space:]]*(true|false)/, (v == "true" ? "= \"gt\"" : "= \"gh\""), rest)
      return substr(line, 1, i + 1) rest
    }
    function flush_git(   i) {
      for (i = 1; i <= moved; i++) print entries[i]
      printf "%s", blanks
      blanks = ""
      moved = 0
    }
    NR == FNR {
      if ($0 ~ /^[[:space:]]*\[/) { sec = section($0); if (sec == "[git]") has_git = 1; next }
      line = as_git($0)
      if (sec == "[git]" && key != "") in_git[key] = 1
      if (sec != "[graphite]") next
      if (line != "") { repo[++found] = key; entry[found] = line }
      else if ($0 !~ /^[[:space:]]*(#.*)?$/) other = 1
      next
    }
    FNR == 1 {
      for (i = 1; i <= found; i++) if (!(repo[i] in in_git)) entries[++moved] = entry[i]
      sec = ""
    }
    /^[[:space:]]*\[/ {
      if (sec == "[git]") flush_git()
      sec = section($0)
      if (sec == "[graphite]") {
        if (!has_git) print "[git]"
        else if (other) print
        next
      }
    }
    sec == "[graphite]" && as_git($0) != "" {
      if (!has_git) print as_git($0)
      next
    }
    # Hold the blank lines that end [git], so the moved entries go above them.
    sec == "[git]" && has_git {
      if ($0 ~ /^[[:space:]]*$/) { blanks = blanks $0 "\n"; next }
      printf "%s", blanks
      blanks = ""
    }
    { print }
    END { if (sec == "[git]" && has_git) flush_git() }
  ' "$dest" "$dest" >"$tmp" || return
  if cmp -s "$tmp" "$dest"; then
    rm -f "$tmp"
    return 0
  fi
  _bootstrap_config_edit "$dest" "$tmp" "would move the [graphite] entries of $dest under [git]" \
    "moved the [graphite] entries of $dest under [git]"
}

# A checksum of the installed CLI when it is the one running, else nothing: a
# clone's bin/bercail and install.sh run the tree they deploy.
_running_install_sum() {
  [[ "$(script_dir)" -ef "${BERCAIL_SHARE_DIR}/lib" ]] || return 0
  { cat "$LOCAL_BIN/bercail" "${BERCAIL_SHARE_DIR}/lib"/*.sh 2>/dev/null || true; } | cksum
}

deploy_finalize_permissions() {
  deploy_install_file "config/pi/extensions/bercail-desk.ts" \
    "${BERCAIL_SHARE_DIR}/pi-extensions/bercail-desk.ts"
  remove_desk_restore
  run chmod +x "$LOCAL_BIN/bercail" "$LOCAL_BIN/bercail-desk-agent" \
    "$WORKTRUNK_CONFIG_DIR/herdr-layout.sh" \
    "$BERCAIL_SHELL_DIR/bercail.sh" \
    "$BERCAIL_SHELL_DIR/bercail.zsh" \
    "$BERCAIL_SHELL_DIR/bercail.inc.sh" 2>/dev/null || true
}

# A name hc machine ls shows, and nothing that would break the TOML string or the
# box/<id> prefix the mods put on that machine's ids.
valid_machine_name() {
  [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]]
}

# Set [herdr] backend in config.toml to $1, keeping every other line: the old
# backend line goes, the new one goes right under [herdr], or a new [herdr] ends the file.
set_herdr_backend() {
  local dest="$BERCAIL_USER_CONFIG" src=/dev/null tmp
  local error="could not write $dest; the Herdr backend did not change. Check write permissions and try again."
  [[ ! -f "$dest" ]] || src="$dest"
  tmp="$(mktemp)" || { warn "$error"; return 1; }
  if ! awk -v v="$1" '
    function section(line) {
      sub(/#.*/, "", line)
      gsub(/[[:space:]"\047]/, "", line)
      return line
    }
    /^[[:space:]]*\[/ {
      sec = section($0)
      print
      if (sec == "[herdr]" && !done) { print "backend = \"" v "\""; done = 1 }
      next
    }
    sec == "[herdr]" && /^[[:space:]]*backend[[:space:]]*=/ { next }
    { print }
    END { if (!done) { if (NR) print ""; print "[herdr]"; print "backend = \"" v "\"" } }
  ' "$src" >"$tmp"; then
    rm -f "$tmp"
    warn "$error"
    return 1
  fi
  # Hand-written TOML the scan does not follow (a [herdr] inside a multi-line
  # string) reads back otherwise: leave the file as it is.
  if [[ "$(toml_value "$tmp" herdr backend "" 2>/dev/null)" != "$1" ]]; then
    rm -f "$tmp"
    warn "could not set [herdr] backend in $dest; set backend = \"$1\" under [herdr] by hand"
    return 1
  fi
  if [[ -f "$dest" ]] && cmp -s "$tmp" "$dest"; then
    rm -f "$tmp"
    info "unchanged: $dest ([herdr] backend = \"$1\")"
    return 0
  fi
  if [[ "$DRY_RUN" -eq 1 ]]; then
    rm -f "$tmp"
    info "[dry-run] would set [herdr] backend = \"$1\" in $dest"
    return 0
  fi
  if ! replace_config_file "$tmp" "$dest"; then
    rm -f "$tmp"
    warn "$error"
    return 1
  fi
  rm -f "$tmp"
  info "set [herdr] backend = \"$1\" in $dest"
}

# The client install: the bercail CLI, so update and doctor run here, and the
# Herdr app's layout, mods and keys. None of the shell, worktrunk, skills, Pi,
# Shep, tuicr or Omarchy parts: they run on the backend. $1: the backend to set,
# or empty to keep the one config.toml names. $2: the release tag on update.
deploy_client() {
  local backend="${1:-}" lib_first
  # shellcheck source=lib/toml.sh
  source "$(dirname "${BASH_SOURCE[0]}")/toml.sh"
  describe_install_source "${2:-}"
  if [[ -n "$backend" ]]; then
    set_herdr_backend "$backend" || return 1
  else
    backend="$(toml_value "$BERCAIL_USER_CONFIG" herdr backend "" 2>/dev/null || true)"
    [[ -n "$backend" ]] || warn "no [herdr] backend in $BERCAIL_USER_CONFIG: the mods run bercail on this computer, which has none. Set it with: bercail install --client <machine>"
  fi
  ensure_dir "$BERCAIL_SHARE_DIR"
  # lib/ and the CLI in deploy_configs' order, for its reasons.
  lib_first="$(_lib_before_cli)"
  if [[ -n "$lib_first" ]]; then deploy_lib; fi
  if [[ "${BERCAIL_PACKAGED:-0}" == 1 ]]; then
    info "keeping bercail from mise/packslip on PATH; not copying $LOCAL_BIN/bercail"
  else
    deploy_install_file bin/bercail "$LOCAL_BIN/bercail"
    run chmod +x "$LOCAL_BIN/bercail"
  fi
  if [[ -z "$lib_first" ]]; then deploy_lib; fi
  deploy_herdr_app
  record_install_source
  if [[ "$DRY_RUN" -eq 1 ]]; then
    info "[dry-run] would record a client install in $BERCAIL_INSTALL_MODE_FILE"
  else
    printf 'client\n' >"$BERCAIL_INSTALL_MODE_FILE"
  fi
}

deploy_configs() {
  local -a files=(
    "config/shell/bercail.inc.sh|${BERCAIL_SHELL_DIR}/bercail.inc.sh"
    "config/bash/bercail.sh|${BERCAIL_SHELL_DIR}/bercail.sh"
    "config/zsh/bercail.zsh|${BERCAIL_SHELL_DIR}/bercail.zsh"
    "config/worktrunk/herdr-layout.sh|${WORKTRUNK_CONFIG_DIR}/herdr-layout.sh"
    "bin/bercail|${LOCAL_BIN}/bercail"
    "bin/bercail-desk-agent|${LOCAL_BIN}/bercail-desk-agent"
  )
  local entry rel dest running lib_first

  ensure_enclos
  describe_install_source
  prompt_user_config
  migrate_graphite_config
  migrate_bstack_switch

  ensure_dir "$BERCAIL_CONFIG_DIR"
  ensure_dir "$BERCAIL_SHELL_DIR"
  ensure_dir "$WORKTRUNK_CONFIG_DIR"
  ensure_dir "$BERCAIL_SHARE_DIR"

  running="$(_running_install_sum)"
  # lib/ before the CLI that resolves it once as it starts (find_lib_dir), so
  # that CLI never meets the folder an older install made; but on the update
  # that turns that folder into a link, the CLI first: its two renames leave a
  # moment with no lib/, which only this CLI gets past (it takes the newest).
  lib_first="$(_lib_before_cli)"
  if [[ -n "$lib_first" ]]; then deploy_lib; fi
  for entry in "${files[@]}"; do
    rel="${entry%%|*}"
    dest="${entry#*|}"
    if [[ "$rel" == bin/bercail && "${BERCAIL_PACKAGED:-0}" == 1 ]]; then
      info "keeping bercail from mise/packslip on PATH; not copying $dest"
      continue
    fi
    deploy_install_file "$rel" "$dest"
    # Executable now, not only in deploy_finalize_permissions: a later step
    # can fail and leave the CLI unusable otherwise.
    if [[ "$rel" == bin/* ]]; then
      run chmod +x "$dest"
    fi
  done

  if [[ -z "$lib_first" ]]; then deploy_lib; fi
  deploy_bercail_config
  # This update replaced the CLI that is running it: the new lib/config.sh
  # takes over as it loads (restart_update, at its top).
  if [[ "$(_running_install_sum)" != "$running" ]]; then
    # shellcheck source=/dev/null
    source "${BERCAIL_SHARE_DIR}/lib/config.sh"
  fi
  deploy_herdr_app
  deploy_skills
  deploy_bstack || true
  deploy_shep
  if [[ ! -f "$WORKTRUNK_CONFIG_DIR/config.toml" ]] || [[ "$FORCE" -eq 1 ]]; then
    deploy_install_file "config/worktrunk/config.toml" "$WORKTRUNK_CONFIG_DIR/config.toml"
  else
    info "keeping existing worktrunk config: $WORKTRUNK_CONFIG_DIR/config.toml"
    migrate_worktrunk_close_by_path
    migrate_worktrunk_names_and_copy
    migrate_worktrunk_detached_remove
  fi

  deploy_finalize_permissions
  record_install_source
  ensure_pi
  ensure_tuicr
  ensure_bgrep
  ensure_dolt
  ensure_statechart_tools || true
  sync_omarchy_default_agent
}
